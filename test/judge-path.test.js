// Judge first-run path through the REAL src/index.js resolver: empty install
// -> Load demo dataset -> At-Risk Queue -> seeded proposal -> Approve -> Jira
// write -> receipt -> Purge, for simulated "today" values across the judging
// window. Date is mocked (node:test MockTimers); nothing else is.
// Needs: node --test --experimental-test-module-mocks (see package.json).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mem, site, callAs } from './fake-forge.js';

const JUDGE = 'judge-1';
const call = (fn, payload) => callAs(JUDGE, fn, payload);
const DAY = 864e5;

function judgingDates() {
  const out = ['2026-12-19'];
  for (let t = Date.parse('2026-12-23'); t <= Date.parse('2027-01-15'); t += DAY) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}
// UTC midnight, UTC noon, IST midnight (18:30Z), last ms of the UTC day.
const TIMES = ['T00:00:00.000Z', 'T12:00:00.000Z', 'T18:30:00.000Z', 'T23:59:59.999Z'];

function assertSaneLedger(l, nowMs) {
  const text = JSON.stringify(l);
  assert.ok(!/Invalid Date|NaN/.test(text), 'no Invalid Date / NaN anywhere in the ledger');
  for (const c of l.commitments) {
    for (const k of ['dueDate', 'noticeByDate']) if (c[k]) assert.ok(!Number.isNaN(Date.parse(c[k])), `${c.id}.${k}`);
  }
  for (const d of l.drift) {
    for (const e of d.evidence) {
      if (e.field === 'daysLeft') assert.ok(Number.isInteger(e.value) && e.value >= 0, `${d.id} daysLeft ${e.value}`);
      if (e.field === 'daysOverdue') assert.ok(Number.isInteger(e.value) && e.value >= 0, `${d.id} daysOverdue ${e.value}`);
    }
  }
  for (const p of l.proposals.filter((x) => x.state === 'pending')) {
    assert.ok(Date.parse(p.expiresAt) > nowMs, `pending ${p.id} already expired (${p.expiresAt})`);
  }
}

export const seedResults = [];

test('seed determinism: every simulated judging day yields visible drift + exactly one approvable proposal', async (t) => {
  for (const date of judgingDates()) {
    for (const time of TIMES) {
      const nowMs = Date.parse(date + time);
      mem._map.clear();
      site.calls.length = 0;
      mock.timers.enable({ apis: ['Date'], now: nowMs });
      try {
        const empty = await call('getLedger');
        assert.deepEqual([empty.commitments.length, empty.drift.length, empty.proposals.length, empty.receipts.length], [0, 0, 0, 0]);

        const loaded = await call('loadSeed');
        assert.equal(loaded.ok, true);
        assert.equal(loaded.loaded, 7);
        assert.ok(loaded.proposalId, 'seeded proposal id');

        let l = await call('getLedger');
        assertSaneLedger(l, nowMs);
        assert.equal(l.commitments.length, 7);
        assert.ok(l.commitments.every((c) => c.isDemo));
        const visible = l.drift.filter((d) => d.severity !== 'low');
        assert.ok(visible.length >= 1, 'at least one at-risk/breached card');
        let pending = l.proposals.filter((p) => p.state === 'pending');
        assert.deepEqual(pending.map((p) => p.id), [loaded.proposalId], 'exactly the seeded proposal is pending');
        assert.equal(pending[0].payload.driftId, 'demo-1:DATE_AT_RISK');
        assert.ok(l.drift.some((d) => d.id === pending[0].payload.driftId), 'seeded proposal drift is open in the queue');

        // Second Load, same instant and one hour later: no duplicates.
        for (const later of [0, 3600e3]) {
          mock.timers.setTime(nowMs + later);
          const again = await call('loadSeed');
          assert.equal(again.proposalId, loaded.proposalId, `second Load (+${later / 1000}s) reuses the open proposal`);
          l = await call('getLedger');
          assert.equal(l.commitments.length, 7);
          pending = l.proposals.filter((p) => p.state === 'pending');
          assert.equal(pending.length, 1, 'still exactly one pending proposal');
        }

        const r = await call('approveProposal', { proposalId: loaded.proposalId });
        assert.equal(r.ok, true, JSON.stringify(r.errors));
        assert.equal(r.receipt.action, 'proposal-approved-executed');
        assert.equal(r.receipt.resultRef, 'jira:DEMO-900');
        assert.equal((await call('verifyReceipts')).ok, true);

        const d1 = l.commitments.find((c) => c.id === 'demo-1');
        seedResults.push({
          now: date + time,
          drift: l.drift.length,
          atRisk: visible.length,
          rules: [...new Set(l.drift.map((d) => d.rule))].sort().join(','),
          demo1: `${d1.health} ${d1.dueDate}`,
          pending: 1,
          approve: r.receipt.resultRef,
        });
      } finally { mock.timers.reset(); }
    }
  }
  t.diagnostic(`simulated instants: ${seedResults.length}`);
  if (process.env.WB_SEED_TABLE) {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(process.env.WB_SEED_TABLE, JSON.stringify(seedResults, null, 1));
  }
});

test('stale seed: loaded before submission, judged days later, re-Load gives a fresh approvable proposal', async () => {
  mem._map.clear();
  const loadAt = Date.parse('2026-12-22T12:00:00.000Z');
  mock.timers.enable({ apis: ['Date'], now: loadAt });
  try {
    const first = await call('loadSeed');
    for (const days of [4, 10, 24]) {
      mock.timers.setTime(loadAt + days * DAY);
      const re = await call('loadSeed');
      const l = await call('getLedger');
      assertSaneLedger(l, Date.now());
      const pending = l.proposals.filter((p) => p.state === 'pending');
      assert.equal(pending.length, 1, `+${days}d: exactly one pending proposal`);
      assert.equal(pending[0].id, re.proposalId);
      assert.notEqual(re.proposalId, first.proposalId, `+${days}d: re-Load must not hand back the expired seeded proposal`);
      const r = await call('approveProposal', { proposalId: re.proposalId });
      assert.equal(r.ok, true, `+${days}d approve: ${JSON.stringify(r.errors)}`);
    }
    const l = await call('getLedger');
    assert.ok(l.proposals.some((p) => p.id === first.proposalId && p.state === 'expired'), 'stale seeded proposal is recorded expired');
    assert.ok(l.receipts.some((r) => r.action === 'proposal-expired' && r.proposalId === first.proposalId), 'expiry receipted');
    assert.equal((await call('verifyReceipts')).ok, true);
  } finally { mock.timers.reset(); }
});

test('purge isolation: demo rows go, every judge-created row stays', async () => {
  mem._map.clear();
  // Judge data first, including a client that sends isDemo:true.
  const own = await call('createCommitment', {
    title: 'Judge promise', accountId: 'acme', accountName: 'Acme', kind: 'deliverable',
    dueDate: '2026-01-02', sourceType: 'sow', sourceRef: 'SOW-1 §2', ownerAccountId: JUDGE,
    linkedWorkKeys: 'ENG-7', noticeByDate: '',
  });
  assert.equal(own.ok, true, JSON.stringify(own.errors));
  const sneaky = await call('createCommitment', {
    title: 'Judge promise flagged demo', accountId: 'acme', kind: 'deliverable', dueDate: '2027-02-01',
    sourceType: 'sow', sourceRef: 'SOW-2', linkedWorkKeys: 'ENG-8', isDemo: true,
  });
  assert.equal(sneaky.ok, true);
  assert.equal(sneaky.commitment.isDemo, false, 'createCommitment never mints demo rows');
  const imp = await call('importCommitments', {
    text: JSON.stringify([{ title: 'Imported promise', accountId: 'beta', kind: 'deliverable', dueDate: '2027-03-01',
      sourceType: 'contract', sourceRef: 'MSA §1', linkedWorkKeys: ['ENG-9'], isDemo: true }]),
  });
  assert.equal(imp.created.length, 1, JSON.stringify(imp.errors));
  assert.equal(imp.created[0].isDemo, false, 'import never mints demo rows');

  const ownDrift = own.drift.find((d) => d.rule === 'DATE_BREACHED');
  const ownProp = await call('generateProposal', { commitmentId: own.commitment.id, driftId: ownDrift.id });
  assert.equal(ownProp.ok, true, JSON.stringify(ownProp.errors));

  const seeded = await call('loadSeed');
  assert.equal((await call('approveProposal', { proposalId: seeded.proposalId })).ok, true);
  const before = await call('getLedger');
  const judgeIds = before.commitments.filter((c) => !c.isDemo).map((c) => c.id).sort();
  assert.equal(judgeIds.length, 3);
  const judgeReceipts = before.receipts.filter((r) => judgeIds.includes(r.commitmentId)).map((r) => r.seq);

  const purged = await call('purgeSeed');
  assert.equal(purged.purged, 7);
  const after = await call('getLedger');
  assert.deepEqual(after.commitments.map((c) => c.id).sort(), judgeIds, 'only judge rows remain');
  assert.ok(after.commitments.every((c) => !c.isDemo));
  assert.ok(after.proposals.every((p) => !p.isDemo), 'demo proposals are purged with their commitments');
  assert.ok(after.drift.every((d) => judgeIds.includes(d.commitmentId)), 'no demo drift left');
  assert.ok(after.drift.some((d) => d.commitmentId === own.commitment.id), 'judge drift still live');
  assert.ok(after.proposals.some((p) => p.id === ownProp.proposal.id && p.state === 'pending'), 'judge proposal kept');
  assert.deepEqual(after.receipts.filter((r) => judgeIds.includes(r.commitmentId)).map((r) => r.seq), judgeReceipts, 'judge receipts kept');
  assert.equal(await mem.get('meta:demoWork'), undefined);
  assert.equal((await call('verifyReceipts')).ok, true);

  // Load again after purge: 7 demo rows back, one pending demo proposal, judge rows intact.
  const reload = await call('loadSeed');
  const l = await call('getLedger');
  assert.equal(l.commitments.filter((c) => c.isDemo).length, 7);
  assert.equal(l.commitments.filter((c) => !c.isDemo).length, 3);
  assert.deepEqual(l.proposals.filter((p) => p.state === 'pending' && p.isDemo).map((p) => p.id), [reload.proposalId]);
});

test('At-Risk Generate after the 72h expiry gives a fresh proposal, not the expired one', async () => {
  mem._map.clear();
  const at = Date.parse('2026-12-23T09:00:00.000Z');
  mock.timers.enable({ apis: ['Date'], now: at });
  try {
    const own = await call('createCommitment', { title: 'Unscoped promise', accountId: 'acme', kind: 'deliverable',
      dueDate: '2027-06-01', sourceType: 'sow', sourceRef: 'SOW-9', ownerAccountId: JUDGE, linkedWorkKeys: '' });
    const card = own.drift.find((d) => d.rule === 'SCOPE_MISSING');
    const first = await call('generateProposal', { commitmentId: own.commitment.id, driftId: card.id });
    mock.timers.setTime(at + 4 * DAY);
    const second = await call('generateProposal', { commitmentId: own.commitment.id, driftId: card.id });
    assert.equal(second.ok, true);
    assert.notEqual(second.proposal.id, first.proposal.id, 'expired proposal must not be handed back as open');
    const l = await call('getLedger');
    assert.deepEqual(l.proposals.filter((p) => p.state === 'pending').map((p) => p.id), [second.proposal.id]);
    assert.equal((await call('approveProposal', { proposalId: second.proposal.id })).ok, true);
  } finally { mock.timers.reset(); }
});

test('error states: Jira search 403/404 and a viewer with no accountId', async () => {
  mem._map.clear();
  site.groups.set('alice', [{ groupId: 'g-legal', name: 'legal' }]);
  await callAs('alice', 'createCommitment', { title: 'Walled Secret Renewal', accountId: 'zeta', accountName: 'Zeta Secret Co',
    kind: 'deliverable', dueDate: '2027-02-01', sourceType: 'contract', sourceRef: 'MSA-Z §9', ownerAccountId: 'alice',
    linkedWorkKeys: 'ENG-77', visibilityGroupIds: ['g-legal'] });
  const own = await call('createCommitment', { title: 'Judge promise', accountId: 'acme', kind: 'deliverable',
    dueDate: '2027-05-01', sourceType: 'sow', sourceRef: 'SOW-1', ownerAccountId: JUDGE, linkedWorkKeys: 'ENG-7' });
  await call('loadSeed');
  for (const status of [403, 404]) {
    site.searchStatus = status;
    try {
      const l = await call('getLedger');
      assert.match(l.workFetchError, new RegExp(`HTTP ${status}`), 'banner text names the HTTP status');
      assert.doesNotMatch(JSON.stringify(l), /Walled Secret|Zeta|ENG-77/, 'no walled data on the error path');
      assert.equal(l.commitments.find((c) => c.id === own.commitment.id).health, 'unknown', 'UNKNOWN, not a guessed verdict');
      assert.equal(l.commitments.find((c) => c.id === 'demo-1').health, 'unknown', 'demo rows go unknown too, never a guessed verdict');
      const panel = await call('getIssuePanel', { issueKey: 'ENG-7' });
      assert.match(panel.workFetchError, new RegExp(`HTTP ${status}`));
      assert.equal(panel.rows.length, 1);
    } finally { site.searchStatus = null; }
  }
  // No principal: ledger and panel still render; decisions are refused with a plain message.
  const anon = await callAs(null, 'getLedger');
  assert.ok(Array.isArray(anon.commitments) && Array.isArray(anon.drift) && Array.isArray(anon.proposals) && Array.isArray(anon.receipts));
  assert.doesNotMatch(JSON.stringify(anon), /Walled Secret|Zeta|ENG-77/);
  const pending = anon.proposals.find((p) => p.state === 'pending');
  const r = await callAs(null, 'approveProposal', { proposalId: pending.id });
  assert.deepEqual([r.ok, r.errors], [false, ['approver identity required']]);
  const panel = await callAs(null, 'getIssuePanel', { issueKey: 'ENG-77' });
  assert.deepEqual(panel.rows, []);
  assert.doesNotMatch(JSON.stringify(panel), /Walled Secret|Zeta/);
});
