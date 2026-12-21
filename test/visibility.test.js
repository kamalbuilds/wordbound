// Group-wall leak audit through the REAL src/index.js handlers.
// Alice is in group g-legal and owns a g-legal walled commitment with
// drift, an executed proposal, pending proposals and receipts. A public
// commitment is the control. Bob (in g-sales only) and an anonymous caller
// (no accountId) hit every read surface and try every write by guessed id.
// Nothing identifying the walled commitment may reach them: not its id,
// title, account, clause, excerpt, linked work, drift, proposals or
// receipts, and not through counts or a differing error message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mem, site, graphCalls, index, callAs } from './fake-forge.js';

const ALICE = 'alice', BOB = 'bob';
const OUTSIDERS = [['bob', BOB], ['anonymous', null]];
const rovoCtx = (who) => (who ? { accountId: who } : {});
const NOPE = 'c_nope404';
let WALL, PUB, secrets;

function noLeak(value, what) {
  const s = JSON.stringify(value ?? null).toLowerCase();
  for (const x of secrets) assert.ok(!s.includes(String(x).toLowerCase()), `${what} leaks "${x}": ${s.slice(0, 400)}`);
}
const walledState = () => [...mem._map.entries()]
  .filter(([k, v]) => k === `commitment:${WALL}` || (k.startsWith('proposal:') && v.commitmentId === WALL))
  .map(([k, v]) => [k, JSON.stringify(v)]).sort();

test('group wall: walled commitment never reaches an outsider or anonymous caller', async (t) => {
  mem._map.clear();
  graphCalls.length = 0;
  site.groups.set(ALICE, [{ groupId: 'g-legal', name: 'legal' }]);
  site.groups.set(BOB, [{ groupId: 'g-sales', name: 'sales' }]);
  for (const k of ['ENG-5', 'ENG-77']) {
    site.issues.set(k, { key: k, fields: { summary: 'x', status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } } });
  }

  // --- seed as Alice ------------------------------------------------------
  const pub = await callAs(ALICE, 'createCommitment', { title: 'Public promise', accountId: 'openco',
    accountName: 'OpenCo', kind: 'deliverable', dueDate: '2026-01-02', sourceType: 'sow',
    sourceRef: 'SOW-PUB §1', linkedWorkKeys: 'ENG-5' });
  const wall = await callAs(ALICE, 'createCommitment', { title: 'Zephyr indemnity cap', accountId: 'zephyrcorp',
    accountName: 'Zephyr Corp', kind: 'deliverable', dueDate: '2026-01-02', sourceType: 'contract',
    sourceRef: 'MSA-ZEPHYR §9.9', sourceExcerpt: 'Zephyr excerpt: liability capped at fees paid',
    ownerAccountId: ALICE, linkedWorkKeys: 'ENG-77', visibilityGroupIds: ['g-legal'] });
  assert.equal(pub.ok, true); assert.equal(wall.ok, true, JSON.stringify(wall.errors));
  PUB = pub.commitment.id; WALL = wall.commitment.id;

  const aLedger0 = await callAs(ALICE, 'getLedger');
  const card = (id) => aLedger0.drift.find((d) => d.commitmentId === id && d.rule === 'DATE_BREACHED');
  const g1 = await callAs(ALICE, 'generateProposal', { commitmentId: WALL, driftId: card(WALL).id });
  const g2 = await callAs(ALICE, 'generateProposal', { commitmentId: WALL, driftId: card(WALL).id });
  const g3 = await callAs(ALICE, 'generateProposal', { commitmentId: PUB, driftId: card(PUB).id });
  const rovo = await index.proposeCorrection({ commitmentId: WALL, summary: 'Escalate Zephyr cap' }, rovoCtx(ALICE));
  for (const g of [g1, g2, g3]) assert.equal(g.ok, true, JSON.stringify(g.errors));
  const approved = await callAs(ALICE, 'approveProposal', { proposalId: g1.proposal.id });
  assert.equal(approved.ok, true, JSON.stringify(approved.errors));
  await index.driftScan();
  const conn = await index.onConnectionChange({ body: { action: 'CREATED', connectionId: 'conn-v' } });
  assert.equal(conn.success, true, JSON.stringify(conn));

  const aLedger = await callAs(ALICE, 'getLedger');
  const wallProposalIds = [g1.proposal.id, g2.proposal.id, rovo.proposalId];
  const wallReceipts = aLedger.receipts.filter((r) => r.commitmentId === WALL);
  // Receipt hashes are not secrets: the next visible receipt's prevHash is
  // the hidden one's hash by design (one chain). Seq gaps are reported, not fixed.
  secrets = ['zephyr', WALL, 'ENG-77', ...wallProposalIds];

  await t.test('insider control: Alice sees the walled commitment on every surface', async () => {
    assert.ok(aLedger.commitments.some((c) => c.id === WALL));
    assert.ok(aLedger.drift.some((d) => d.commitmentId === WALL));
    assert.ok(wallProposalIds.every((id) => aLedger.proposals.some((p) => p.id === id)));
    assert.ok(wallReceipts.length >= 4, `walled receipts: ${wallReceipts.length}`);
    const d = await callAs(ALICE, 'getCommitmentDetail', { commitmentId: WALL });
    assert.match(d.commitment.source.excerpt, /Zephyr excerpt/);
    assert.equal((await index.getCommitment({ commitmentId: WALL }, rovoCtx(ALICE))).id, WALL);
    const v = await callAs(ALICE, 'verifyReceipts');
    assert.equal(v.ok, true); assert.equal(v.receipts, aLedger.receipts.length);
    assert.equal(aLedger.lastScan.openDrift, aLedger.drift.length);
  });

  const before = walledState();

  for (const [name, who] of OUTSIDERS) {
    await t.test(`${name}: ledger, proposals, receipts, lastScan, connector status`, async () => {
      const l = await callAs(who, 'getLedger');
      noLeak(l, 'getLedger');
      assert.deepEqual(l.commitments.map((c) => c.id), [PUB], 'public control visible, walled hidden');
      assert.ok(l.drift.length > 0 && l.drift.every((d) => d.commitmentId === PUB));
      assert.ok(l.proposals.length > 0 && l.proposals.every((p) => p.commitmentId === PUB));
      assert.ok(l.receipts.some((r) => r.commitmentId === PUB));
      assert.equal(l.lastScan.openDrift, l.drift.length, 'lastScan.openDrift counts only visible drift');
      assert.equal(l.connector.ingested ?? l.connector.objectCount, l.commitments.length,
        'connector count includes only what this viewer can see');
    });

    await t.test(`${name}: receipt-chain verification count`, async () => {
      const l = await callAs(who, 'getLedger');
      const v = await callAs(who, 'verifyReceipts');
      noLeak(v, 'verifyReceipts');
      assert.equal(v.ok, true);
      assert.equal(v.receipts, l.receipts.length, 'verified count equals visible receipts');
    });

    await t.test(`${name}: commitment detail by guessed id == unknown id`, async () => {
      const hit = await callAs(who, 'getCommitmentDetail', { commitmentId: WALL });
      assert.deepEqual(hit, await callAs(who, 'getCommitmentDetail', { commitmentId: NOPE }));
      noLeak(hit, 'getCommitmentDetail');
      const own = await callAs(who, 'getCommitmentDetail', { commitmentId: PUB });
      assert.equal(own.commitment.id, PUB); noLeak(own, 'public detail');
    });

    await t.test(`${name}: issue panel on the walled issue == unknown issue`, async () => {
      const hit = await callAs(who, 'getIssuePanel', { issueKey: 'ENG-77' });
      const miss = await callAs(who, 'getIssuePanel', { issueKey: 'ENG-404' });
      assert.deepEqual({ ...hit, issueKey: null }, { ...miss, issueKey: null });
      noLeak({ ...hit, issueKey: null }, 'getIssuePanel');
      const pubPanel = await callAs(who, 'getIssuePanel', { issueKey: 'ENG-5' });
      assert.deepEqual(pubPanel.rows.map((r) => r.commitment.id), [PUB]);
      noLeak(pubPanel, 'getIssuePanel public');
    });

    await t.test(`${name}: Rovo list-drift / get-commitment / propose-correction`, async () => {
      const ctx = rovoCtx(who);
      const all = await index.listDrift({}, ctx);
      assert.ok(all.drift.length > 0); noLeak(all, 'listDrift');
      assert.deepEqual((await index.listDrift({ customer: 'zephyr' }, ctx)).drift, []);
      const get = await index.getCommitment({ commitmentId: WALL }, ctx);
      assert.deepEqual(get, await index.getCommitment({ commitmentId: NOPE }, ctx));
      const prop = await index.proposeCorrection({ commitmentId: WALL, summary: 'x' }, ctx);
      assert.deepEqual(prop, await index.proposeCorrection({ commitmentId: NOPE, summary: 'x' }, ctx));
      noLeak([get, prop], 'Rovo get/propose');
    });

    await t.test(`${name}: approve/reject/generate/link by guessed id == unknown id, nothing changes`, async () => {
      for (const fn of ['approveProposal', 'rejectProposal']) {
        for (const id of wallProposalIds) {
          const hit = await callAs(who, fn, { proposalId: id });
          assert.equal(hit.ok, false);
          assert.deepEqual(hit, await callAs(who, fn, { proposalId: 'prop_nope404' }), `${fn} ${id}`);
        }
      }
      const gen = await callAs(who, 'generateProposal', { commitmentId: WALL, driftId: `${WALL}:DATE_BREACHED` });
      assert.deepEqual(gen, await callAs(who, 'generateProposal', { commitmentId: NOPE, driftId: `${NOPE}:DATE_BREACHED` }));
      const link = await callAs(who, 'linkCommitment', { commitmentId: WALL, issueKey: 'ENG-5' });
      assert.equal(link.ok, false);
      assert.deepEqual(link, await callAs(who, 'linkCommitment', { commitmentId: NOPE, issueKey: 'ENG-5' }));
      assert.deepEqual(walledState(), before, 'walled commitment and proposals unchanged');
    });
  }

  await t.test('Teamwork Graph: workspace-wide ingest carries nothing walled; validate path clean', async () => {
    const objects = graphCalls.flatMap((c) => c.objects);
    assert.ok(objects.some((o) => o.displayName === 'Public promise'), 'public control ingested');
    noLeak(objects, 'setObjects payload (ATLASSIAN_WORKSPACE permission)');
    noLeak(await index.validateConnection({ configProperties: {} }), 'validateConnection');
  });

  // Writes last: these add public rows.
  for (const [name, who] of OUTSIDERS) {
    await t.test(`${name}: create/import with a guessed id cannot confirm it exists`, async () => {
      const base = { title: 'Probe', accountId: 'probe' };
      for (const id of [WALL, NOPE]) {
        const r = await callAs(who, 'createCommitment', { ...base, id });
        assert.equal(r.ok, true, `create with id ${id}: ${JSON.stringify(r.errors)}`);
        assert.notEqual(r.commitment.id, id, 'client-chosen id is never honoured');
        const imp = await callAs(who, 'importCommitments', { text: JSON.stringify([{ ...base, id }]), dryRun: true });
        assert.deepEqual(imp.errors, [], `import with id ${id}`);
        assert.notEqual(imp.created[0].id, id);
      }
      assert.deepEqual(walledState(), before);
    });
  }
});
