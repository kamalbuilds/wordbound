// "Load demo dataset" creates the demo's linked work as real Jira issues on the
// judge's site: in DEMO when writable, else the first writable project. A re-load
// reuses them (idempotent). Approving the seeded proposal then creates one
// recovery task, exactly once, however the call is retried.
// Needs: node --test --experimental-test-module-mocks (see package.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mem, site, callAs, jiraWrites } from './fake-forge.js';
import { DEMO_WORK, demoLabel } from '../src/core/seed.js';

const JUDGE = 'judge-1';
const call = (fn, payload) => callAs(JUDGE, fn, payload);
const DECISIONS = ['proposal-rejected', 'proposal-approved-executed', 'proposal-approved-failed', 'proposal-expired'];
const receipts = () => [...mem._map.entries()].filter(([k]) => k.startsWith('receipt:')).map(([, v]) => v).sort((a, b) => a.seq - b.seq);
const decisionReceipts = (id) => receipts().filter((r) => r.proposalId === id && DECISIONS.includes(r.action));
const T = (id, name, subtask = false) => ({ id, name, subtask });
const isDemo = (i) => i.labels.some((l) => l.startsWith('wordbound-demo-'));
const demoIssues = () => site.created.filter(isDemo);
const recovery = () => site.created.filter((i) => !isDemo(i));
const NO_WRITABLE = 'No writable Jira project found: Wordbound tried DEMO, then every project you can create issues in. '
  + 'Nothing was written to Jira. Get Create Issues permission on a project '
  + '(or create a project with key DEMO), then try again.';

function judgeSite(projects, writable = null) {
  mem._map.clear();
  site.projects = new Set(projects);
  site.writable = writable && new Set(writable);
  site.calls.length = 0; site.created.length = 0; site.issues.clear(); site.comments.clear();
  site.issueTypes.clear(); site.noComment.clear();
  site.beforeWrite = null; site.afterWrite = null;
}
async function chainOk() { assert.equal((await call('verifyReceipts')).ok, true); }

test('a. no DEMO project: every demo issue is a real issue in the first writable project', async (t) => {
  for (const [label, projects, writable] of [
    ['DEMO absent', ['OPS', 'ENG'], null],
    ['DEMO present but not writable', ['DEMO', 'OPS', 'ENG'], ['OPS', 'ENG']],
  ]) {
    await t.test(label, async () => {
      judgeSite(projects, writable);
      const r = await call('loadSeed');
      assert.equal(r.ok, true, JSON.stringify(r.errors));
      assert.equal(demoIssues().length, DEMO_WORK.length);
      assert.ok(demoIssues().every((i) => i.fields.project.key === 'ENG'), 'first writable project by key');
      assert.deepEqual(r.createdIssues.sort(), demoIssues().map((i) => i.key).sort());
      assert.ok(r.createdIssues.every((k) => /^ENG-\d+$/.test(k)), 'real keys, never DEMO-*');
      assert.deepEqual(demoIssues().map((i) => i.labels[0]).sort(), DEMO_WORK.map((w) => demoLabel(w.slug)).sort());
    });
  }
});

test('b. DEMO present and writable: DEMO used', async () => {
  judgeSite(['APP', 'ENG', 'DEMO']); // APP sorts first, so only a DEMO preference picks DEMO
  const r = await call('loadSeed');
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.ok(demoIssues().every((i) => i.fields.project.key === 'DEMO'));
});

test('c. no writable project: retryable, nothing written, no commitments; loads once a project is writable', async () => {
  judgeSite(['OPS', 'ENG'], []);
  const r = await call('loadSeed');
  assert.deepEqual([r.ok, r.retryable, r.errors], [false, true, [NO_WRITABLE]]);
  assert.equal(jiraWrites().length, 0, 'no Jira mutation attempted');
  assert.equal((await call('getLedger')).commitments.length, 0);
  site.writable = new Set(['OPS']);
  const retry = await call('loadSeed');
  assert.equal(retry.ok, true, JSON.stringify(retry.errors));
  assert.ok(demoIssues().every((i) => i.fields.project.key === 'OPS'));
});

test('c2. no usable issue type: retryable naming it, nothing written', async () => {
  judgeSite(['ENG']);
  site.issueTypes.set('ENG', [T('1', 'Sub-task', true)]);
  const r = await call('loadSeed');
  assert.deepEqual([r.ok, r.retryable], [false, true]);
  assert.match(r.errors[0], /^No usable issue type in ENG/);
  assert.equal(jiraWrites().length, 0);
  site.issueTypes.set('ENG', [T('1', 'Sub-task', true), T('2', 'Task')]);
  assert.equal((await call('loadSeed')).ok, true);
});

test('d. loading twice is idempotent: no new issues, same keys, judge edits survive', async () => {
  judgeSite(['ENG']);
  const first = await call('loadSeed');
  assert.equal(first.ok, true, JSON.stringify(first.errors));
  const sso = first.issues.sso;
  const issue = site.created.find((i) => i.key === sso);
  issue.fields.duedate = '2031-01-01'; // the judge moved the date
  const before = site.created.length;
  const ids = (await call('getLedger')).commitments.map((c) => c.id).sort();
  const second = await call('loadSeed');
  assert.equal(second.ok, true, JSON.stringify(second.errors));
  assert.deepEqual(second.createdIssues, []);
  assert.equal(site.created.length, before, 'no duplicate Jira issues');
  assert.deepEqual(second.issues, first.issues);
  assert.equal(issue.fields.duedate, '2031-01-01', 'the judge edit is not reset');
  assert.deepEqual((await call('getLedger')).commitments.map((c) => c.id).sort(), ids);
});

test('d2. an issue the judge deleted is recreated, the rest are reused', async () => {
  judgeSite(['ENG']);
  const first = await call('loadSeed');
  site.created.splice(site.created.findIndex((i) => i.key === first.issues.qbr), 1);
  const second = await call('loadSeed');
  assert.equal(second.ok, true, JSON.stringify(second.errors));
  assert.equal(second.createdIssues.length, 1);
  assert.equal(demoIssues().length, DEMO_WORK.length);
});

test('e. fallback project without Task: Story, else first non-subtask type', async (t) => {
  for (const [label, types, want] of [
    ['Story present', [T('1', 'Sub-task', true), T('2', 'Bug'), T('3', 'Story')], 'Story'],
    ['no Task or Story', [T('1', 'Sub-task', true), T('2', 'Bug'), T('3', 'Epic')], 'Bug'],
    ['Task present', [T('1', 'Story'), T('2', 'Task')], 'Task'],
  ]) {
    await t.test(label, async () => {
      judgeSite(['OPS', 'ENG']);
      site.issueTypes.set('ENG', types);
      assert.equal((await call('loadSeed')).ok, true);
      assert.ok(demoIssues().every((i) => i.type === want));
    });
  }
});

test('f. approving the seeded proposal creates one recovery task', async () => {
  judgeSite(['ENG']);
  const { proposalId } = await call('loadSeed');
  const r = await call('approveProposal', { proposalId });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.receipt.action, 'proposal-approved-executed');
  assert.equal(recovery().length, 1);
  assert.equal(r.receipt.resultRef, `jira:${recovery()[0].key}`);
  assert.doesNotMatch(JSON.stringify(r.receipt), /DEMO-\d+/, 'receipt never claims a fake DEMO-* key');
  await chainOk();
});

test('g. double approve stays idempotent', async (t) => {
  await t.test('sequential', async () => {
    judgeSite(['ENG']);
    const { proposalId } = await call('loadSeed');
    assert.equal((await call('approveProposal', { proposalId })).ok, true);
    const second = await call('approveProposal', { proposalId });
    assert.deepEqual([second.ok, second.errors], [false, ['proposal already executed']]);
    assert.equal(recovery().length, 1);
    assert.equal(decisionReceipts(proposalId).length, 1);
  });
  await t.test('concurrent double click', async () => {
    judgeSite(['ENG']);
    const { proposalId } = await call('loadSeed');
    site.beforeWrite = () => new Promise((res) => setTimeout(res, 25));
    const both = await Promise.all([call('approveProposal', { proposalId }), call('approveProposal', { proposalId })]);
    assert.deepEqual(both.map((x) => x.ok).sort(), [false, true]);
    assert.equal(recovery().length, 1);
    assert.equal(decisionReceipts(proposalId).length, 1);
    await chainOk();
  });
  await t.test('Jira applies then the response drops: found by label, no duplicate', async () => {
    judgeSite(['ENG']);
    const { proposalId } = await call('loadSeed');
    site.afterWrite = () => { throw new Error('socket hang up'); };
    const r = await call('approveProposal', { proposalId });
    site.afterWrite = null;
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(recovery().length, 1);
    assert.match(r.receipt.note, /\(found on retry\)/);
    assert.equal((await call('approveProposal', { proposalId })).ok, false);
    assert.equal(recovery().length, 1, 'no duplicate issue');
  });
});
