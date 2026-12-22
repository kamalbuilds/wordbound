// Frontend <-> resolver data contract, driven through the REAL src/index.js
// resolver and Rovo/connector/scheduled handlers in DEMO_SCRIPT.md order.
// Only the Forge SDK boundary is faked: @forge/kvs is backed by the same
// createMemoryKv() the core tests use, @forge/api answers Jira REST calls
// like a site, @forge/teamwork-graph records setObjects. service.js, the
// drift engine and @forge/resolver run unmodified.
// Every assertion names a field global.jsx / panel.jsx actually renders.
// Needs: node --test --experimental-test-module-mocks (see package.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mem, site, graphCalls, index, callAs } from './fake-forge.js';
import { safeText } from '../src/frontend/receipt-detail.js';

const JUDGE = 'judge-1';
const call = (functionKey, payload) => callAs(JUDGE, functionKey, payload);
const filled = (v, what) => assert.ok(v !== undefined && v !== null && v !== '', `${what} is empty: ${JSON.stringify(v)}`);
const HEALTH = ['kept', 'at_risk', 'breached', 'unknown', 'fulfilled'];
const SEVERITY = ['critical', 'high', 'medium', 'low'];
const fmtDay = (iso) => `${Number(iso.slice(8))} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(iso.slice(5, 7)) - 1]}`;

// global.jsx renders these from every drift event (queue, detail modal, issue panel).
function assertDriftCard(d) {
  for (const k of ['id', 'rule', 'title', 'commitmentId', 'explain']) filled(d[k], `drift.${k}`);
  assert.doesNotMatch(d.explain, /[a-z]+\.[a-zA-Z]+=/, 'the card sentence carries no source.field=value debug text');
  assert.ok(SEVERITY.includes(d.severity), `drift.severity ${d.severity}`);
  filled(d.proposedAction?.summary, 'drift.proposedAction.summary');
  assert.ok(Array.isArray(d.evidence) && d.evidence.length, 'drift.evidence must be a non-empty array');
  for (const e of d.evidence) { filled(e.source, 'evidence.source'); filled(e.field, 'evidence.field'); assert.ok('value' in e, 'evidence.value'); }
}
// Ledger row + detail modal reads.
function assertLedgerRow(c) {
  for (const k of ['id', 'title', 'kind', 'status']) filled(c[k], `commitment.${k}`);
  assert.ok(HEALTH.includes(c.health), `commitment.health ${c.health}`);
  filled(c.accountName || c.accountId, 'commitment.accountName||accountId');
  assert.equal(typeof c.isDemo, 'boolean');
  assert.ok(Array.isArray(c.linkedWorkKeys), 'linkedWorkKeys array');
  assert.ok(Array.isArray(c.drift), 'commitment.drift array');
  assert.ok(c.dueDate || (c.sla?.metric && c.sla?.targetMinutes) || c.kind === 'staffing' || c.status !== 'active',
    `promised term renders for ${c.id}`);
  if (c.source?.ref) filled(c.source.type, 'source.type');
  c.drift.forEach(assertDriftCard);
}
function assertPendingProposal(p) {
  for (const k of ['id', 'title', 'proposedBy', 'expiresAt', 'rationale']) filled(p[k], `proposal.${k}`);
  assert.equal(p.state, 'pending');
  assert.ok(typeof p.payloadHash === 'string' && p.payloadHash.length >= 12, 'payloadHash.slice(0,12)');
  filled(p.payload?.actionType, 'payload.actionType');
  filled(p.payload?.summary, 'payload.summary');
  assert.ok(Array.isArray(p.payload.linkedWorkKeys), 'payload.linkedWorkKeys array');
  if (p.payload.clauseRef) filled(p.payload.sourceType, 'payload.sourceType');
}
function assertReceiptRow(r) {
  assert.equal(typeof r.seq, 'number');
  filled(r.action, 'receipt.action'); filled(r.at, 'receipt.at');
  assert.ok(typeof r.hash === 'string' && r.hash.length >= 12, 'receipt.hash.slice(0,12)');
  filled(r.detail || r.resultRef, 'receipt detail||resultRef');
}

test('demo flow, DEMO_SCRIPT order, through the real resolver', async (t) => {
  mem._map.clear();
  site.created.length = 0;

  await t.test('empty install: getLedger shape before any data', async () => {
    const l = await call('getLedger');
    assert.deepEqual([l.commitments, l.drift, l.proposals, l.receipts].map(Array.isArray), [true, true, true, true]);
    assert.equal(l.lastScan, null);
    filled(l.connector?.note, 'connector.note');
  });

  let pendingId, demoIssues;
  await t.test('Import & Demo -> Load demo dataset', async () => {
    const r = await call('loadSeed');
    assert.equal(r.ok, true);
    assert.equal(r.loaded, 7); // `${r.loaded} commitments`
    assert.equal(r.createdIssues.length, 7, 'real Jira issues created for the linked work');
    demoIssues = r.issues;
    filled(r.proposalId, 'loadSeed.proposalId');
    pendingId = r.proposalId;
  });

  let ledger;
  await t.test('0:00 ledger: every row renders health, clause, term, work', async () => {
    ledger = await call('getLedger');
    assert.equal(ledger.commitments.length, 7);
    ledger.commitments.forEach(assertLedgerRow);
    assert.ok(ledger.commitments.every((c) => c.isDemo), 'demo rows badged');
    const health = new Set(ledger.commitments.map((c) => c.health));
    for (const h of ['breached', 'at_risk', 'fulfilled']) assert.ok(health.has(h), `ledger shows ${h}`);
    assert.equal(ledger.workFetchError, null);
  });

  await t.test('0:35 At-Risk Queue: past-date and no-linked-work cards cite clause + fact', async () => {
    assert.ok(ledger.drift.length > 0);
    ledger.drift.forEach(assertDriftCard);
    const rules = new Set(ledger.drift.map((d) => `${d.commitmentId}:${d.rule}`));
    assert.ok(rules.has('demo-3:DATE_BREACHED'), 'signed date passed');
    assert.ok(rules.has('demo-3:OWNER_MISSING'), 'no owner on a promise with a date');
    const breach = ledger.drift.find((d) => d.id === 'demo-3:DATE_BREACHED');
    assert.ok(breach.evidence.some((e) => e.field === 'sourceRef' && /MSA Initech/.test(e.value)), 'clause side');
    assert.ok(breach.evidence.some((e) => e.source === 'clock' && e.value > 0), 'observed fact side');
    assert.equal(breach.explain, `Promised ${fmtDay(breach.evidence.find((e) => e.field === 'dueDate').value)} in MSA Initech §5.4 (demo). That date passed 7 days ago and linked work ${demoIssues.qbr} is still To Do.`);
  });

  await t.test('detail modal (selected ledger row): demo-1 fields', async () => {
    const c = ledger.commitments.find((x) => x.id === 'demo-1');
    filled(c.source.excerpt, 'source.excerpt');
    filled(c.ownerAccountId, 'ownerAccountId');
    assert.ok(c.drift.length > 0);
    const viaResolver = await call('getCommitmentDetail', { commitmentId: 'demo-1' });
    assert.deepEqual(viaResolver.drift.map((d) => d.id), c.drift.map((d) => d.id),
      'getCommitmentDetail drift matches the ledger row (no hourly scan has run yet)');
  });

  await t.test('1:05 issue panel on the real SSO issue', async () => {
    const sso = demoIssues.sso;
    const p = await call('getIssuePanel', { issueKey: sso });
    assert.equal(p.issueKey, sso);
    assert.equal(p.rows.length, 1);
    const [{ commitment, health, drift }] = p.rows;
    assert.equal(commitment.id, 'demo-1');
    assert.ok(HEALTH.includes(health));
    assert.ok(drift.length > 0); drift.forEach(assertDriftCard);
    for (const k of ['title', 'accountName']) filled(commitment[k], `panel commitment.${k}`);
    assert.equal(p.allCommitments.length, 7);
    p.allCommitments.forEach((c) => { filled(c.id, 'allCommitments.id'); filled(c.title, 'allCommitments.title'); });
    // panel.jsx:36 and :90 show the key Jira passes in view.getContext(); getIssuePanel echoes it
    // without a format check. A demo key shows unchanged, spoof characters show escaped.
    assert.equal(safeText(p.issueKey), sso);
    const P = 'a‮b⁦c‏d · e∙f\u0007g\u0085h\r\ni';
    const ESC = 'a\\u202eb\\u2066c\\u200fd \\u00b7 e\\u2219f\\u0007g\\u0085h  i';
    const s = await call('getIssuePanel', { issueKey: P });
    assert.equal(s.issueKey, P);
    assert.equal(s.rows.length, 0);
    assert.equal(`No signed commitments linked to ${safeText(s.issueKey || 'this issue')}.`, `No signed commitments linked to ${ESC}.`);
    assert.equal(`Commitment ID to link to ${safeText(s.issueKey || '')}`, `Commitment ID to link to ${ESC}`);
    assert.equal(safeText(undefined || 'this issue'), 'this issue');
  });

  await t.test('At-Risk "Generate proposal" before any hourly scan carries the clicked card', async () => {
    const card = ledger.drift.find((d) => d.id === 'demo-3:DATE_BREACHED');
    const r = await call('generateProposal', { commitmentId: card.commitmentId, driftId: card.id });
    assert.equal(r.ok, true, `generateProposal failed: ${JSON.stringify(r.errors)}`);
    assert.equal(r.proposal.payload.driftId, card.id);
    assert.equal(r.proposal.payload.actionType, card.proposedAction.type);
    assert.equal(r.proposal.payload.summary, card.proposedAction.summary);
    assert.match(r.proposal.rationale, /DATE_BREACHED/);
    assert.deepEqual(r.proposal.evidence, card.evidence);
  });

  await t.test('1:45 Approval Inbox: seeded proposal renders, approve -> receipt', async () => {
    const l = await call('getLedger');
    const pending = l.proposals.filter((p) => p.state === 'pending');
    pending.forEach(assertPendingProposal);
    const seeded = pending.find((p) => p.id === pendingId);
    assert.ok(seeded, 'seeded proposal in inbox');
    assert.equal(seeded.proposedBy, 'wordbound-agent');
    const r = await call('approveProposal', { proposalId: pendingId });
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(typeof r.receipt.seq, 'number'); // `Receipt #${r.receipt.seq}`
    assert.equal(r.receipt.resultRef, 'jira:DEMO-900');
    assert.ok(site.calls.some((c) => c.method === 'POST' && c.url === '/rest/api/3/issue'));
  });

  await t.test('Audit Receipts: receipt appears, decided list, chain verifies', async () => {
    const l = await call('getLedger');
    l.receipts.forEach(assertReceiptRow);
    const exec = l.receipts.find((r) => r.action === 'proposal-approved-executed' && r.proposalId === pendingId);
    assert.ok(exec, 'approval receipt listed');
    // The Detail cell names the project and issue type the executor used,
    // next to what was approved and the Jira ref.
    const { receiptDetail } = await import('../src/frontend/receipt-detail.js');
    const cell = receiptDetail(exec);
    assert.match(cell, /^create-task: /, 'approved action still shown');
    assert.match(cell, /jira:DEMO-900/, 'result ref shown');
    assert.match(cell, /Created DEMO-900 in DEMO as Task\./, 'project and type shown');
    const src = readFileSync(new URL('../src/frontend/global.jsx', import.meta.url), 'utf8');
    assert.match(src, /key: 'd', content: receiptDetail\(r\)/, 'global.jsx receipts table renders receiptDetail');
    const decided = l.proposals.filter((p) => p.state !== 'pending');
    assert.ok(decided.length >= 1);
    decided.forEach((p) => { filled(p.state, 'state'); filled(p.title, 'title'); filled(p.payload?.summary, 'payload.summary'); });
    const v = await call('verifyReceipts');
    assert.equal(v.ok, true);
    assert.equal(v.receipts, l.receipts.length); // `${chainResult.receipts} receipts`
    assert.ok(v.headHash.length >= 16);
  });

  await t.test('Reject: receipt seq returned', async () => {
    const l = await call('getLedger');
    const p = l.proposals.find((x) => x.state === 'pending');
    const r = await call('rejectProposal', { proposalId: p.id });
    assert.equal(r.ok, true);
    assert.equal(typeof r.receipt.seq, 'number');
  });

  await t.test('2:15 create commitment (form field names) -> drift fires immediately', async () => {
    site.issues.set('ENG-7', { key: 'ENG-7', fields: { summary: 'x', status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } } });
    // Exactly the Textfield names CreateCommitmentForm registers; useForm sends strings.
    const r = await call('createCommitment', {
      title: 'Judge promise', accountId: 'acme', accountName: 'Acme', kind: 'deliverable',
      dueDate: '2026-01-02', sourceType: 'sow', sourceRef: 'SOW-1 §2', ownerAccountId: JUDGE,
      linkedWorkKeys: 'ENG-7; ENG-8', noticeByDate: '',
    });
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(r.health, 'breached'); // `Immediate drift check: ${result.health}`
    assert.ok(r.drift.some((d) => d.rule === 'DATE_BREACHED'));
    assert.deepEqual(r.commitment.linkedWorkKeys, ['ENG-7', 'ENG-8']);
    assert.equal(r.commitment.source.type, 'sow');
    assert.equal(r.commitment.source.ref, 'SOW-1 §2');
  });

  await t.test('import dry run + link from issue panel', async () => {
    const csv = 'title,accountId,kind,dueDate,sourceType,sourceRef,linkedWorkKeys\nCSV promise,beta,deliverable,2027-03-01,contract,MSA §1,ENG-9';
    const dry = await call('importCommitments', { text: csv, dryRun: true });
    assert.equal(dry.dryRun, true); assert.equal(dry.created.length, 1); assert.deepEqual(dry.errors, []);
    const link = await call('linkCommitment', { commitmentId: 'demo-5', issueKey: 'ENG-7' });
    assert.equal(link.ok, true);
    const p = await call('getIssuePanel', { issueKey: 'ENG-7' });
    assert.ok(p.rows.some((r) => r.commitment.id === 'demo-5'));
  });

  await t.test('purge demo: own commitment remains', async () => {
    const r = await call('purgeSeed');
    assert.equal(r.purged, 7);
    const l = await call('getLedger');
    assert.deepEqual(l.commitments.map((c) => c.title), ['Judge promise']);
  });
});

test('approve when the site has no DEMO project: task lands in the first writable project', async () => {
  mem._map.clear();
  site.created.length = 0;
  site.projects.delete('DEMO');
  try {
    const { proposalId } = await call('loadSeed');
    const r = await call('approveProposal', { proposalId });
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(r.receipt.action, 'proposal-approved-executed');
    assert.equal(r.receipt.resultRef, 'jira:ENG-900');
  } finally { site.projects.add('DEMO'); }
});

test('Rovo actions (payload, context) and hourly scan', async () => {
  mem._map.clear();
  await call('loadSeed');
  const ctx = { accountId: JUDGE };
  const list = await index.listDrift({ customer: 'northwind' }, ctx);
  assert.ok(list.drift.length > 0);
  for (const d of list.drift) { filled(d.rule, 'rule'); filled(d.commitmentId, 'commitmentId'); assert.ok(d.evidence.length); }
  const one = await index.getCommitment({ commitmentId: 'demo-1' }, ctx);
  filled(one.title, 'title'); filled(one.account, 'account');
  assert.ok(one.drift.length > 0, 'get-commitment reports the same drift list-drift does, before any hourly scan');
  assert.equal(one.source.excerpt, undefined, 'excerpt stays in KVS');
  const prop = await index.proposeCorrection({ commitmentId: 'demo-1', summary: 'Escalate to owner' }, ctx);
  filled(prop.proposalId, 'proposalId'); assert.equal(prop.state, 'pending');
  const scan = await index.driftScan({ context: {} });
  assert.ok(scan.openDrift > 0);
  const l = await call('getLedger');
  filled(l.lastScan?.at, 'lastScan.at'); assert.equal(l.lastScan.openDrift, scan.openDrift);
});

test('graph:connector handlers return the SDK response shape', async () => {
  mem._map.clear();
  await call('loadSeed');
  const v = await index.validateConnection({ name: 'c', configProperties: {} });
  assert.equal(v.success, true);
  const changed = await index.onConnectionChange({ body: { action: 'CREATED', name: 'c', connectionId: 'conn-1', configProperties: {} } });
  assert.equal(changed.success, true, `OnConnectionChangeResponse.success missing: ${JSON.stringify(changed)}`);
  assert.equal(graphCalls.at(-1).connectionId, 'conn-1');
  assert.ok(graphCalls.at(-1).objects.length > 0);
  const l = await call('getLedger');
  assert.equal(l.connector.connectionId, 'conn-1');
  assert.ok(l.connector.ingested > 0);
  assert.equal(l.connector.ingested, graphCalls.at(-1).objects.length, 'every object sent was accepted');
  assert.equal(l.connector.rejectedCount, 0);
  assert.ok(graphCalls.at(-1).objects.every((o) => /^https:\/\/.+\/jira\/apps\/.+\/commitment\/.+/.test(o.url)));
  const del = await index.onConnectionChange({ body: { action: 'DELETED', connectionId: 'conn-1' } });
  assert.equal(del.success, true);
});
