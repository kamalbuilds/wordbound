// Seeded demo proposal on a judge site: the plan targets DEMO (from
// DEMO-101), which a fresh site usually lacks. Approve must create the task
// in DEMO when writable, else in the first writable project, and with no
// writable project at all it must hand the proposal back (retryable) with
// nothing written and no receipt claiming creation.
// Needs: node --test --experimental-test-module-mocks (see package.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mem, site, callAs, jiraWrites } from './fake-forge.js';

const JUDGE = 'judge-1';
const call = (fn, payload) => callAs(JUDGE, fn, payload);
const DECISIONS = ['proposal-rejected', 'proposal-approved-executed', 'proposal-approved-failed', 'proposal-expired'];
const receipts = () => [...mem._map.entries()].filter(([k]) => k.startsWith('receipt:')).map(([, v]) => v).sort((a, b) => a.seq - b.seq);
const decisionReceipts = (id) => receipts().filter((r) => r.proposalId === id && DECISIONS.includes(r.action));
const NO_WRITABLE = 'No writable Jira project found: Wordbound tried DEMO, then every project you can create issues in. '
  + 'Nothing was written to Jira and the proposal is still pending. Get Create Issues permission on a project '
  + '(or create a project with key DEMO), then approve again.';

function judgeSite(projects, writable = null) {
  mem._map.clear();
  site.projects = new Set(projects);
  site.writable = writable && new Set(writable);
  site.calls.length = 0; site.created.length = 0;
  site.beforeWrite = null; site.afterWrite = null;
}
async function chainOk() { assert.equal((await call('verifyReceipts')).ok, true); }

test('a. no DEMO project: task created in the first writable project, receipt names the real key', async (t) => {
  for (const [label, projects, writable] of [
    ['DEMO absent', ['OPS', 'ENG'], null],
    ['DEMO present but not writable', ['DEMO', 'OPS', 'ENG'], ['OPS', 'ENG']],
  ]) {
    await t.test(label, async () => {
      judgeSite(projects, writable);
      const { proposalId } = await call('loadSeed');
      const r = await call('approveProposal', { proposalId });
      assert.equal(r.ok, true, JSON.stringify(r.errors));
      assert.deepEqual(site.created.map((i) => i.fields.project.key), ['ENG'], 'first writable project by key');
      assert.equal(r.receipt.action, 'proposal-approved-executed');
      assert.equal(r.receipt.resultRef, 'jira:ENG-900');
      assert.match(r.receipt.note, /^Created ENG-900 in ENG\b/);
      assert.doesNotMatch(JSON.stringify(r.receipt), /DEMO-\d+/, 'receipt never claims a DEMO-* key');
      await chainOk();
    });
  }
});

test('b. DEMO present and writable: DEMO used', async () => {
  judgeSite(['APP', 'ENG', 'DEMO']); // APP sorts first, so only a DEMO preference picks DEMO
  const { proposalId } = await call('loadSeed');
  const r = await call('approveProposal', { proposalId });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(site.created.map((i) => i.fields.project.key), ['DEMO']);
  assert.equal(r.receipt.resultRef, 'jira:DEMO-900');
  assert.equal(r.receipt.note, 'Created DEMO-900 in DEMO as Task.');
});

test('c. no writable project: retryable, nothing written, no receipt, approve works once a project is writable', async () => {
  judgeSite(['OPS', 'ENG'], []);
  const { proposalId } = await call('loadSeed');
  const before = receipts().length;
  const r = await call('approveProposal', { proposalId });
  assert.equal(r.ok, false);
  assert.equal(r.retryable, true);
  assert.deepEqual(r.errors, [NO_WRITABLE]);
  assert.equal(jiraWrites().length, 0, 'no Jira mutation attempted');
  assert.equal(receipts().length, before, 'no receipt at all, so none claims creation');
  assert.equal(r.receipt, undefined);
  const l = await call('getLedger');
  assert.equal(l.proposals.find((p) => p.id === proposalId).state, 'pending', 'still in the Approval Inbox');
  assert.equal(await mem.get(`decision:${proposalId}`), undefined, 'decision claim released');

  site.writable = new Set(['OPS']);
  const retry = await call('approveProposal', { proposalId });
  assert.equal(retry.ok, true, JSON.stringify(retry.errors));
  assert.equal(retry.receipt.resultRef, 'jira:OPS-900');
  assert.deepEqual(decisionReceipts(proposalId).map((x) => x.action), ['proposal-approved-executed']);
  await chainOk();
});

test('d. double approve after fallback stays idempotent', async (t) => {
  await t.test('sequential', async () => {
    judgeSite(['ENG']);
    const { proposalId } = await call('loadSeed');
    assert.equal((await call('approveProposal', { proposalId })).ok, true);
    const second = await call('approveProposal', { proposalId });
    assert.deepEqual([second.ok, second.errors], [false, ['proposal already executed']]);
    assert.equal(site.created.length, 1);
    assert.equal(decisionReceipts(proposalId).length, 1);
  });
  await t.test('concurrent double click', async () => {
    judgeSite(['ENG']);
    const { proposalId } = await call('loadSeed');
    site.beforeWrite = () => new Promise((res) => setTimeout(res, 25));
    const both = await Promise.all([call('approveProposal', { proposalId }), call('approveProposal', { proposalId })]);
    assert.deepEqual(both.map((x) => x.ok).sort(), [false, true]);
    assert.equal(site.created.length, 1);
    assert.equal(decisionReceipts(proposalId).length, 1);
    await chainOk();
  });
  await t.test('Jira applies then the response drops: found by label, receipt names ENG', async () => {
    judgeSite(['ENG']);
    const { proposalId } = await call('loadSeed');
    site.afterWrite = () => { throw new Error('socket hang up'); };
    const r = await call('approveProposal', { proposalId });
    site.afterWrite = null;
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(site.created.length, 1);
    assert.equal(r.receipt.resultRef, 'jira:ENG-900');
    assert.equal(r.receipt.note, 'Created ENG-900 in ENG as Task (found on retry).');
    assert.equal((await call('approveProposal', { proposalId })).ok, false);
    assert.equal(site.created.length, 1, 'no duplicate issue');
  });
});
