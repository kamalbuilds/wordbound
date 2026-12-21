// Judge-site robustness for demo proposals beyond the seeded create:
// a demo comment proposal targets a DEMO-* issue a fresh site lacks, and a
// fallback project may have no Task issue type. Approve must land the write
// on something real and say exactly what it hit, or hand the proposal back
// (retryable) with nothing written and no receipt.
// Needs: node --test --experimental-test-module-mocks (see package.json).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mem, site, callAs, jiraWrites } from './fake-forge.js';

const JUDGE = 'judge-1';
const call = (fn, payload) => callAs(JUDGE, fn, payload);
const DECISIONS = ['proposal-rejected', 'proposal-approved-executed', 'proposal-approved-failed', 'proposal-expired'];
const receipts = () => [...mem._map.entries()].filter(([k]) => k.startsWith('receipt:')).map(([, v]) => v).sort((a, b) => a.seq - b.seq);
const decisionReceipts = (id) => receipts().filter((r) => r.proposalId === id && DECISIONS.includes(r.action));
const commentWrites = () => jiraWrites().filter((c) => /\/comment$/.test(c.url));
const T = (id, name, subtask = false) => ({ id, name, subtask });

function judgeSite(projects) {
  mem._map.clear();
  site.projects = new Set(projects);
  site.writable = null;
  site.calls.length = 0; site.created.length = 0; site.comments.clear(); site.issues.clear();
  site.issueTypes.clear(); site.noComment.clear();
  site.beforeWrite = null; site.afterWrite = null;
}
async function chainOk() { assert.equal((await call('verifyReceipts')).ok, true); }
// Seeded demo-8 links DEMO-302 (cancelled): STATUS_CONTRADICTION -> escalate -> comment plan.
async function demoCommentProposal() {
  const seeded = (await call('loadSeed')).proposalId;
  const g = await call('generateProposal', { commitmentId: 'demo-8', driftId: 'demo-8:STATUS_CONTRADICTION' });
  assert.equal(g.ok, true, JSON.stringify(g.errors));
  assert.equal(g.proposal.payload.actionType, 'escalate');
  return { seeded, proposalId: g.proposal.id };
}

test('a. comment target DEMO-302 missing: comments on the demo task created in this run, receipt names it', async () => {
  judgeSite(['OPS', 'ENG']);
  const { seeded, proposalId } = await demoCommentProposal();
  assert.equal((await call('approveProposal', { proposalId: seeded })).receipt.resultRef, 'jira:ENG-900');
  const r = await call('approveProposal', { proposalId });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.receipt.action, 'proposal-approved-executed');
  assert.equal(r.receipt.resultRef, 'jira:ENG-900:comment');
  assert.match(r.receipt.note, /^Commented on ENG-900\b/);
  assert.doesNotMatch(r.receipt.note, /Commented on DEMO-/);
  assert.equal(site.comments.get('ENG-900')?.length, 1);
  assert.equal(site.comments.has('DEMO-302'), false);
  await chainOk();
});

test('b. comment target present and commentable: used as is', async () => {
  judgeSite(['DEMO', 'ENG']);
  site.issues.set('DEMO-302', { key: 'DEMO-302', fields: { summary: 'x', status: { name: 'Cancelled', statusCategory: { key: 'done' } } } });
  const { seeded, proposalId } = await demoCommentProposal();
  await call('approveProposal', { proposalId: seeded });
  const r = await call('approveProposal', { proposalId });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.receipt.resultRef, 'jira:DEMO-302:comment');
  assert.equal(r.receipt.note, 'Commented on DEMO-302.');
  assert.equal(site.comments.get('DEMO-302')?.length, 1);
  assert.equal(site.comments.has('DEMO-900'), false);
});

test('c. no commentable target: retryable, nothing written, no receipt, approve works once one exists', async (t) => {
  await t.test('nothing created yet', async () => {
    judgeSite(['OPS', 'ENG']);
    const { proposalId } = await demoCommentProposal();
    const before = receipts().length;
    const r = await call('approveProposal', { proposalId });
    assert.equal(r.ok, false);
    assert.equal(r.retryable, true);
    assert.match(r.errors[0], /^No Jira issue to comment on/);
    assert.equal(commentWrites().length, 0);
    assert.equal(receipts().length, before);
    assert.equal(r.receipt, undefined);
    assert.equal((await call('getLedger')).proposals.find((p) => p.id === proposalId).state, 'pending');
    assert.equal(await mem.get(`decision:${proposalId}`), undefined);
  });
  await t.test('only a non-demo Wordbound issue exists: never used for a demo comment', async () => {
    judgeSite(['ENG']);
    site.issues.set('ENG-5', { key: 'ENG-5', fields: { summary: 'real customer work' } });
    const real = await call('createCommitment', { title: 'Real promise', accountId: 'acme', accountName: 'Acme',
      kind: 'deliverable', dueDate: '2027-06-01', sourceType: 'sow', sourceRef: 'SOW 1', ownerAccountId: JUDGE, linkedWorkKeys: 'ENG-5' });
    assert.equal(real.ok, true, JSON.stringify(real.errors));
    // A receipt row as an executed create for that real commitment would leave it.
    await mem.set('receipt:999', { seq: 999, action: 'proposal-approved-executed', commitmentId: real.commitment.id, resultRef: 'jira:ENG-5' });
    const { proposalId } = await demoCommentProposal();
    const r = await call('approveProposal', { proposalId });
    assert.deepEqual([r.ok, r.retryable], [false, true]);
    assert.equal(commentWrites().length, 0, 'real ENG-5 untouched');
  });
  await t.test('target and created task both exist but are not commentable', async () => {
    judgeSite(['DEMO', 'ENG']);
    site.issues.set('DEMO-302', { key: 'DEMO-302', fields: { summary: 'x' } });
    site.noComment = new Set(['DEMO-302', 'DEMO-900']);
    const { seeded, proposalId } = await demoCommentProposal();
    await call('approveProposal', { proposalId: seeded });
    const r = await call('approveProposal', { proposalId });
    assert.deepEqual([r.ok, r.retryable], [false, true]);
    assert.equal(commentWrites().length, 0);
    assert.equal(decisionReceipts(proposalId).length, 0);
    site.noComment.clear();
    const retry = await call('approveProposal', { proposalId });
    assert.equal(retry.ok, true, JSON.stringify(retry.errors));
    assert.equal(retry.receipt.resultRef, 'jira:DEMO-302:comment');
    await chainOk();
  });
});

test('d. double approve of a fallback comment stays idempotent', async (t) => {
  async function ready() {
    judgeSite(['ENG']);
    const { seeded, proposalId } = await demoCommentProposal();
    await call('approveProposal', { proposalId: seeded });
    return proposalId;
  }
  await t.test('sequential', async () => {
    const proposalId = await ready();
    assert.equal((await call('approveProposal', { proposalId })).ok, true);
    const second = await call('approveProposal', { proposalId });
    assert.deepEqual([second.ok, second.errors], [false, ['proposal already executed']]);
    assert.equal(site.comments.get('ENG-900').length, 1);
    assert.equal(decisionReceipts(proposalId).length, 1);
  });
  await t.test('concurrent double click', async () => {
    const proposalId = await ready();
    site.beforeWrite = () => new Promise((res) => setTimeout(res, 25));
    const both = await Promise.all([call('approveProposal', { proposalId }), call('approveProposal', { proposalId })]);
    assert.deepEqual(both.map((x) => x.ok).sort(), [false, true]);
    assert.equal(site.comments.get('ENG-900').length, 1);
    assert.equal(decisionReceipts(proposalId).length, 1);
    await chainOk();
  });
  await t.test('Jira applies then the response drops: found on the fallback issue, no duplicate', async () => {
    const proposalId = await ready();
    site.afterWrite = () => { throw new Error('socket hang up'); };
    const r = await call('approveProposal', { proposalId });
    site.afterWrite = null;
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(r.receipt.resultRef, 'jira:ENG-900:comment');
    assert.match(r.receipt.note, /^Commented on ENG-900\b.*\(found on retry\)/);
    assert.equal(site.comments.get('ENG-900').length, 1);
  });
  await t.test('Jira applies, every KVS write after it fails, lease expires, retry: found on ENG-900, no duplicate', async () => {
    mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const realSet = mem.set;
    try {
      const proposalId = await ready();
      let down = false;
      mem.set = (k, v) => (down ? Promise.reject(new Error(`KVS unavailable writing ${k}`)) : realSet(k, v));
      site.afterWrite = () => { down = true; };
      await call('approveProposal', { proposalId }).catch(() => null);
      site.afterWrite = null; down = false;
      assert.equal(commentWrites().length, 1);
      mock.timers.tick(5 * 60 * 1000);
      const retry = await call('approveProposal', { proposalId });
      assert.equal(retry.ok, true, JSON.stringify(retry.errors));
      assert.equal(commentWrites().length, 1, 'resume found the first comment instead of repeating it');
      assert.equal(retry.receipt.resultRef, 'jira:ENG-900:comment');
      assert.match(retry.receipt.note, /^Commented on ENG-900 in place of DEMO-302\b.*\(found on retry\)/);
      assert.equal(decisionReceipts(proposalId).length, 1);
      await chainOk();
    } finally { mem.set = realSet; mock.timers.reset(); }
  });
});

test('e. fallback project without Task: Story, else first non-subtask type; receipt names the type', async (t) => {
  for (const [label, types, want] of [
    ['Story present', [T('1', 'Sub-task', true), T('2', 'Bug'), T('3', 'Story')], 'Story'],
    ['no Task or Story', [T('1', 'Sub-task', true), T('2', 'Bug'), T('3', 'Epic')], 'Bug'],
    ['Task present', [T('1', 'Story'), T('2', 'Task')], 'Task'],
  ]) {
    await t.test(label, async () => {
      judgeSite(['OPS', 'ENG']);
      site.issueTypes.set('ENG', types);
      const { proposalId } = await call('loadSeed');
      const r = await call('approveProposal', { proposalId });
      assert.equal(r.ok, true, JSON.stringify(r.errors));
      assert.equal(site.created[0].type, want);
      assert.equal(r.receipt.resultRef, 'jira:ENG-900');
      assert.equal(r.receipt.note, `Created ENG-900 in ENG as ${want}.`);
      await chainOk();
    });
  }
});

test('f. no usable issue type: retryable naming it, nothing written, no receipt', async () => {
  judgeSite(['ENG']);
  site.issueTypes.set('ENG', [T('1', 'Sub-task', true)]);
  const { proposalId } = await call('loadSeed');
  const before = receipts().length;
  const r = await call('approveProposal', { proposalId });
  assert.deepEqual([r.ok, r.retryable], [false, true]);
  assert.match(r.errors[0], /^No usable issue type in ENG/);
  assert.equal(jiraWrites().length, 0);
  assert.equal(receipts().length, before);
  assert.equal((await call('getLedger')).proposals.find((p) => p.id === proposalId).state, 'pending');
  site.issueTypes.set('ENG', [T('1', 'Sub-task', true), T('2', 'Task')]);
  const retry = await call('approveProposal', { proposalId });
  assert.equal(retry.ok, true, JSON.stringify(retry.errors));
  assert.equal(retry.receipt.note, 'Created ENG-900 in ENG as Task.');
});
