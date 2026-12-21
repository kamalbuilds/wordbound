// Approval state machine, scan idempotency and partial-failure retry,
// driven through the REAL src/index.js resolvers and scheduled handler.
// Only the Forge SDK boundary is faked (test/fake-forge.js): Jira writes
// can be delayed or failed, KVS writes can be failed, the clock can jump.
// Invariant under test: one human decision = at most one Jira mutation and
// exactly one decision receipt, on any interleaving or retry, and the
// receipt chain still verifies with no gap or overwrite.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mem, site, index, callAs, jiraWrites } from './fake-forge.js';

const ALICE = 'alice', BOB = 'bob';
const ALREADY = /^proposal already (decided|executed|rejected|failed|expired)$/;
const DECISIONS = ['proposal-rejected', 'proposal-approved-executed', 'proposal-approved-failed', 'proposal-expired'];
const day = (offset) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);
const issue = (key, cat, name) => site.issues.set(key, { key, fields: { summary: key, status: { name, statusCategory: { key: cat } } } });

const receipts = () => [...mem._map.entries()].filter(([k]) => k.startsWith('receipt:')).map(([, v]) => v).sort((a, b) => a.seq - b.seq);
const decisionReceipts = (id) => receipts().filter((r) => r.proposalId === id && DECISIONS.includes(r.action));
const proposals = () => [...mem._map.entries()].filter(([k]) => k.startsWith('proposal:')).map(([, v]) => v);
const stored = (id) => mem._map.get(`proposal:${id}`);
async function chainOk() {
  const v = await callAs(ALICE, 'verifyReceipts');
  assert.equal(v.ok, true, JSON.stringify(v));
  receipts().forEach((r, i) => assert.equal(r.seq, i + 1, 'receipt seqs contiguous from 1'));
}
const settle = (p) => p.then((v) => v, (e) => ({ threw: e.message }));

function reset() {
  mem._map.clear();
  site.calls.length = 0; site.created.length = 0; site.comments.clear(); site.issues.clear();
  site.beforeWrite = null; site.afterWrite = null;
  issue('ENG-5', 'indeterminate', 'In Progress');
}

// Past-due commitment linked to ENG-5: DATE_BREACHED -> escalate -> plan
// comments on ENG-5 (a real Jira mutation per approval).
async function breached(title, extra = {}) {
  const r = await callAs(ALICE, 'createCommitment', { title, accountId: 'acme', accountName: 'Acme',
    kind: 'deliverable', dueDate: '2026-01-02', sourceType: 'sow', sourceRef: `SOW ${title}`,
    ownerAccountId: ALICE, linkedWorkKeys: 'ENG-5', ...extra });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  return r.commitment.id;
}
async function propose(commitmentId, rule = 'DATE_BREACHED') {
  const g = await callAs(ALICE, 'generateProposal', { commitmentId, driftId: `${commitmentId}:${rule}` });
  assert.equal(g.ok, true, JSON.stringify(g.errors));
  return g.proposal.id;
}
const approve = (proposalId, who = ALICE) => callAs(who, 'approveProposal', { proposalId });
const reject = (proposalId, who = ALICE) => callAs(who, 'rejectProposal', { proposalId, comment: 'no' });

test('a. double approve: one Jira mutation, one receipt', async (t) => {
  await t.test('sequential', async () => {
    reset();
    const id = await propose(await breached('seq'));
    const first = await approve(id);
    assert.equal(first.ok, true, JSON.stringify(first.errors));
    const second = await approve(id);
    assert.equal(second.ok, false);
    assert.match(second.errors[0], ALREADY);
    assert.equal(jiraWrites().length, 1);
    assert.equal(decisionReceipts(id).length, 1);
    await chainOk();
  });

  await t.test('interleaved, Jira write delayed so both calls are in flight', async () => {
    reset();
    const id = await propose(await breached('race'));
    site.beforeWrite = () => new Promise((r) => setTimeout(r, 25));
    const results = await Promise.all([approve(id), approve(id)]);
    assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results));
    const loser = results.find((r) => !r.ok);
    assert.match(loser.errors[0], ALREADY);
    assert.equal(jiraWrites().length, 1, 'exactly one Jira mutation');
    assert.equal(decisionReceipts(id).length, 1, 'exactly one decision receipt');
    assert.equal(stored(id).state, 'executed');
    await chainOk();
  });

  await t.test('interleaved approve by two humans', async () => {
    reset();
    const id = await propose(await breached('two-humans'));
    site.beforeWrite = () => new Promise((r) => setTimeout(r, 25));
    const results = await Promise.all([approve(id, ALICE), approve(id, BOB)]);
    assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results));
    assert.equal(jiraWrites().length, 1);
    assert.equal(decisionReceipts(id).length, 1);
    await chainOk();
  });
});

test('b. terminal states are terminal', async (t) => {
  for (const [name, first, second, finalState] of [
    ['approve then reject', approve, reject, 'executed'],
    ['reject then approve', reject, approve, 'rejected'],
    ['reject then reject', reject, reject, 'rejected'],
  ]) {
    await t.test(name, async () => {
      reset();
      const id = await propose(await breached(name));
      assert.equal((await first(id)).ok, true);
      const writes = jiraWrites().length;
      const again = await second(id);
      assert.equal(again.ok, false);
      assert.match(again.errors[0], ALREADY);
      assert.equal(stored(id).state, finalState);
      assert.equal(jiraWrites().length, writes, 'no Jira mutation after a terminal state');
      assert.equal(decisionReceipts(id).length, 1);
      await chainOk();
    });
  }

  await t.test('reject lands while the approval Jira write is in flight', async () => {
    reset();
    const id = await propose(await breached('approve-vs-reject'));
    let rejecting;
    site.beforeWrite = async () => { rejecting = reject(id, BOB); await rejecting; };
    const approved = await approve(id);
    const rejected = await rejecting;
    assert.equal(approved.ok, true, JSON.stringify(approved));
    assert.equal(rejected.ok, false, JSON.stringify(rejected));
    assert.match(rejected.errors[0], ALREADY);
    assert.deepEqual(decisionReceipts(id).map((r) => r.action), ['proposal-approved-executed']);
    assert.equal(jiraWrites().length, 1);
    assert.equal(stored(id).state, 'executed');
    await chainOk();
  });
});

test('c. proposal generation and scan are idempotent', async (t) => {
  await t.test('generateProposal twice for the same drift: one proposal, one receipt', async () => {
    reset();
    const cid = await breached('gen-twice');
    const a = await propose(cid), b = await propose(cid);
    assert.equal(b, a);
    assert.equal(proposals().length, 1);
    assert.equal(receipts().filter((r) => r.action === 'proposal-created').length, 1);
    await chainOk();
  });

  await t.test('generateProposal twice, interleaved', async () => {
    reset();
    const cid = await breached('gen-race');
    const [a, b] = await Promise.all([propose(cid), propose(cid)]);
    assert.equal(b, a);
    assert.equal(proposals().length, 1);
    assert.equal(receipts().filter((r) => r.action === 'proposal-created').length, 1);
    await chainOk();
  });

  await t.test('after a decision, the same drift may be proposed again', async () => {
    reset();
    const cid = await breached('regen');
    const a = await propose(cid);
    assert.equal((await reject(a)).ok, true);
    const b = await propose(cid);
    assert.notEqual(b, a);
    assert.equal(stored(b).state, 'pending');
  });

  await t.test('hourly scan twice, then two overlapping scans', async () => {
    reset();
    await breached('scan-1'); await breached('scan-2', { linkedWorkKeys: '' });
    const snap = () => ({
      drift: [...mem._map.keys()].filter((k) => k.startsWith('drift:')).sort(),
      receipts: receipts().length, proposals: proposals().length,
    });
    const r1 = await index.driftScan();
    const s1 = snap();
    assert.ok(s1.drift.length >= 3, JSON.stringify(s1));
    assert.equal(r1.openDrift, s1.drift.length);
    const r2 = await index.driftScan();
    assert.deepEqual(snap(), s1);
    assert.equal(r2.openDrift, r1.openDrift);
    const both = await Promise.all([index.driftScan(), index.driftScan()]);
    assert.deepEqual(snap(), s1);
    assert.deepEqual(both.map((r) => r.openDrift), [r1.openDrift, r1.openDrift]);
    assert.equal(mem._map.get('meta:lastScan').openDrift, s1.drift.length);
    assert.equal((await callAs(ALICE, 'getLedger')).lastScan.openDrift, s1.drift.length);
  });
});

test('d. stale proposal: approval revalidates, never applies over newer state', async (t) => {
  await t.test('linked Jira issue moved on: drift closed, approval refused', async () => {
    reset();
    issue('ENG-10', 'new', 'To Do');
    const r = await callAs(ALICE, 'createCommitment', { title: 'stalled', accountId: 'acme', accountName: 'Acme',
      kind: 'deliverable', dueDate: day(5), sourceType: 'sow', sourceRef: 'SOW stalled', ownerAccountId: ALICE,
      linkedWorkKeys: 'ENG-10' });
    const id = await propose(r.commitment.id, 'DATE_AT_RISK');
    assert.equal(stored(id).payload.actionType, 'create-task');
    issue('ENG-10', 'indeterminate', 'In Progress'); // team picked the work up
    const res = await approve(id);
    assert.equal(res.ok, false, `approved a recovery task for drift that closed: ${JSON.stringify(site.created.map((c) => c.key))}`);
    assert.match(res.errors[0], /no longer open/);
    assert.equal(jiraWrites().length, 0);
    assert.equal(stored(id).state, 'pending');
    assert.equal(decisionReceipts(id).length, 0);
  });

  await t.test('commitment edited (work linked) while drift still open: approval refused', async () => {
    reset();
    const r = await callAs(ALICE, 'createCommitment', { title: 'unlinked', accountId: 'acme', accountName: 'Acme',
      kind: 'other', dueDate: '2026-01-02', sourceType: 'sow', sourceRef: 'SOW unlinked', ownerAccountId: ALICE });
    const cid = r.commitment.id;
    const id = await propose(cid);
    assert.deepEqual(stored(id).payload.linkedWorkKeys, []); // approver sees: recorded in Wordbound only
    assert.equal((await callAs(ALICE, 'linkCommitment', { commitmentId: cid, issueKey: 'ENG-5' })).ok, true);
    const res = await approve(id);
    assert.equal(res.ok, false, `frozen payload had no Jira target; execution wrote: ${JSON.stringify(jiraWrites())}`);
    assert.match(res.errors[0], /changed since/);
    assert.equal(jiraWrites().length, 0);
    assert.equal(stored(id).state, 'pending');
  });
});

test('e. partial failure: retry converges to one apply, one receipt', async (t) => {
  let down = null;
  const realSet = mem.set;
  mem.set = async (k, v) => {
    if (down?.(k)) throw new Error(`KVS unavailable writing ${k}`);
    return realSet(k, v);
  };
  t.after(() => { mem.set = realSet; });

  await t.test('(i) Jira write succeeds, every KVS write after it fails, then retry', async () => {
    reset();
    mock.timers.enable({ apis: ['Date'], now: Date.now() });
    try {
      const id = await propose(await breached('kvs-down'));
      site.afterWrite = () => { down = () => true; };
      const first = await settle(approve(id));
      assert.ok(first.threw || first.ok === false, JSON.stringify(first));
      site.afterWrite = null; down = null;
      assert.equal(jiraWrites().length, 1);

      const early = await approve(id); // inside the decision lease: refused, nothing re-run
      assert.equal(early.ok, false);
      assert.match(early.errors[0], ALREADY);
      assert.equal(jiraWrites().length, 1, 'retry must not apply twice');

      mock.timers.tick(5 * 60 * 1000);
      const retry = await approve(id);
      assert.equal(retry.ok, true, JSON.stringify(retry));
      assert.equal(jiraWrites().length, 1, 'retry found the first apply instead of repeating it');
      assert.equal(retry.receipt.resultRef, 'jira:ENG-5:comment');
      assert.equal(stored(id).state, 'executed');
      assert.equal(decisionReceipts(id).length, 1);
      assert.equal((await approve(id)).ok, false);
      await chainOk();
    } finally { mock.timers.reset(); }
  });

  await t.test('(i) receipt written, receipt-head write fails: next receipt must not overwrite it', async () => {
    reset();
    mock.timers.enable({ apis: ['Date'], now: Date.now() });
    try {
      const id = await propose(await breached('meta-down'));
      let armed = false;
      site.afterWrite = () => { armed = true; };
      down = (k) => armed && k === 'meta:receipts' && !(armed = false);
      await settle(approve(id));
      site.afterWrite = null; down = null;
      const kept = receipts().find((r) => r.proposalId === id && r.action === 'proposal-approved-executed');
      assert.ok(kept, 'approval receipt was written');

      await propose(await breached('next-writer')); // appends after the stale head
      assert.deepEqual(receipts().find((r) => r.seq === kept.seq), kept, 'approval receipt overwritten by next append');

      mock.timers.tick(5 * 60 * 1000);
      await settle(approve(id)); // finishes the decision if it was left mid-way
      assert.equal(stored(id).state, 'executed');
      assert.equal(jiraWrites().length, 1);
      assert.equal(decisionReceipts(id).length, 1);
      await chainOk();
    } finally { mock.timers.reset(); }
  });

  await t.test('(ii) status written, Jira write fails, then retry', async () => {
    reset();
    const id = await propose(await breached('jira-500'));
    site.beforeWrite = async () => new Response('{}', { status: 500 });
    const first = await approve(id);
    site.beforeWrite = null;
    assert.equal(first.ok, false);
    assert.equal(stored(id).state, 'failed');
    assert.equal(jiraWrites().length, 1); // attempted, rejected by Jira, nothing applied
    assert.equal(site.comments.size, 0);
    const retry = await approve(id);
    assert.equal(retry.ok, false);
    assert.match(retry.errors[0], ALREADY);
    assert.equal(site.comments.size, 0);
    assert.deepEqual(decisionReceipts(id).map((r) => r.action), ['proposal-approved-failed']);
    await chainOk();
  });

  await t.test('(ii) Jira applies then the connection drops: receipt must not say failed', async () => {
    reset();
    const id = await propose(await breached('jira-reset'));
    site.afterWrite = () => { throw new Error('socket hang up'); };
    const res = await approve(id);
    site.afterWrite = null;
    assert.equal(site.comments.get('ENG-5')?.length, 1);
    assert.deepEqual(decisionReceipts(id).map((r) => r.action), ['proposal-approved-executed'],
      'Jira applied the comment, the receipt must say executed');
    assert.equal(res.ok, true);
    assert.equal(res.receipt.resultRef, 'jira:ENG-5:comment');
    await chainOk();
  });
});

test('f. receipt tamper: mutate, delete, reorder all fail verification', async (t) => {
  async function build() {
    reset();
    const id = await propose(await breached('tamper-a'));
    await approve(id);
    await propose(await breached('tamper-b'));
    assert.ok(receipts().length >= 5);
    await chainOk();
    return receipts();
  }
  const key = (seq) => `receipt:${String(seq).padStart(8, '0')}`;
  const bad = async (why) => {
    const v = await callAs(ALICE, 'verifyReceipts');
    assert.equal(v.ok, false, `${why} went undetected: ${JSON.stringify(v)}`);
  };
  await t.test('mutate a field', async () => {
    const rows = await build();
    mem._map.set(key(2), { ...rows[1], detail: 'tampered' });
    await bad('mutation');
  });
  await t.test('delete a middle receipt', async () => {
    await build();
    mem._map.delete(key(2));
    await bad('middle delete');
  });
  await t.test('delete the newest receipt', async () => {
    const rows = await build();
    mem._map.delete(key(rows.length));
    await bad('tail delete');
  });
  await t.test('reorder two receipts', async () => {
    const rows = await build();
    mem._map.set(key(2), { ...rows[2], seq: 2 });
    mem._map.set(key(3), { ...rows[1], seq: 3 });
    await bad('reorder');
  });
});
