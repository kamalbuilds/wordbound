import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryKv, createService, healthFor } from '../src/core/service.js';
import { sha256, hashObject } from '../src/core/hash.js';
import { parseCsv, parseImport, normalizeCommitment } from '../src/core/validate.js';
import { buildSeed } from '../src/core/seed.js';
import { demoKeys, demoWork, loadDemo } from './demo.js';
import { sanitizeForGraph, buildGraphObjects, batches, graphObjectErrors, syncObjects } from '../src/core/graph.js';
import { jqlForKeys, mapIssue, planExecution } from '../src/core/jira.js';
import { evaluateCommitments } from '../src/drift/engine.js';

const NOW = new Date('2026-12-17T00:00:00Z');
const makeService = (opts = {}) => createService({
  kv: createMemoryKv(), now: () => NOW, ...opts,
});
const judge = { accountId: 'judge-1', groupIds: [], roles: [] };

test('sha256 known vector + canonical hash is key-order independent', () => {
  assert.equal(sha256('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(hashObject({ a: 1, b: { c: 2, d: 3 } }), hashObject({ b: { d: 3, c: 2 }, a: 1 }));
});

test('judge-created commitment activates and drift fires immediately', async () => {
  const svc = makeService();
  const created = await svc.createCommitment({
    title: 'Judge promise', accountId: 'acme', kind: 'deliverable',
    dueDate: '2026-12-01', sourceType: 'sow', sourceRef: 'SOW-1 §1',
    ownerAccountId: 'judge-1', linkedWorkKeys: 'ENG-1',
  }, judge);
  assert.equal(created.ok, true);
  const scan = await svc.scan({ viewer: judge, workById: new Map([['ENG-1', { key: 'ENG-1', statusCategory: 'in-progress' }]]) });
  assert.equal(scan.commitments[0].health, 'breached');
  assert.ok(scan.drift.some((d) => d.rule === 'DATE_BREACHED'));
});

test('validation rejects bad dates/keys, missing title/account', async () => {
  const svc = makeService();
  const bad = await svc.createCommitment({ title: '', accountId: '', dueDate: 'nope', linkedWorkKeys: ['not a key'] }, judge);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length >= 3);
  const { errors } = normalizeCommitment({ title: 'x', accountId: 'a', dueDate: '2027-13-40' }, { id: 'x1' });
  assert.ok(errors?.some((e) => e.includes('dueDate')));
});

test('visibility wall: grouped commitments hidden from lists, detail, counts', async () => {
  const svc = makeService();
  await svc.createCommitment({ id: 'secret', title: 'Secret terms', accountId: 'acme',
    visibilityGroupIds: ['legal'], ownerAccountId: 'owner-1' }, judge);
  await svc.createCommitment({ id: 'open', title: 'Open terms', accountId: 'acme' }, judge);
  const outsider = { accountId: 'outsider', groupIds: ['sales'], roles: [] };
  const list = await svc.listCommitments(outsider);
  assert.deepEqual(list.map((c) => c.id), ['open']);
  assert.equal(await svc.getCommitment('secret', outsider), null);
  const insider = { accountId: 'counsel', groupIds: ['legal'], roles: [] };
  assert.equal((await svc.listCommitments(insider)).length, 2);
  const scan = await svc.scan({ viewer: outsider });
  assert.equal(scan.commitments.length, 1);
});

test('seed: relative dates fire expected rules, labelled demo, purge works', async () => {
  const svc = makeService();
  const loaded = await loadDemo(svc, judge, NOW);
  assert.equal(loaded.loaded, 7);
  assert.ok(loaded.proposalId, 'pending demo proposal created');
  const scan = await svc.scan({ viewer: judge, workById: demoWork(NOW) });
  const rules = new Set(scan.drift.map((d) => d.rule));
  for (const r of ['DATE_AT_RISK', 'DATE_BREACHED', 'OWNER_MISSING', 'NOTICE_WINDOW', 'UNVERIFIED_SOURCE']) {
    assert.ok(rules.has(r), `seed should fire ${r}`);
  }
  const byId = Object.fromEntries(scan.commitments.map((c) => [c.id, c]));
  assert.equal(byId['demo-5'].health, 'kept');
  assert.equal(byId['demo-6'].health, 'fulfilled');
  assert.ok(scan.commitments.every((c) => c.isDemo));
  const pending = await svc.listProposals(judge, 'pending');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].proposedBy, 'wordbound-agent');
  const purged = await svc.purgeSeed(judge);
  assert.equal(purged.purged, 7);
  assert.equal((await svc.listCommitments(judge)).length, 0);
});

test('seed dates are relative to load day (January judging safe)', () => {
  const day = new Date('2027-01-20T00:00:00Z');
  const jan = buildSeed(day, demoKeys, 'judge-1');
  const drift = evaluateCommitments(jan.commitments, demoWork(day), day);
  assert.ok(drift.some((d) => d.rule === 'DATE_BREACHED'));
  assert.ok(drift.some((d) => d.rule === 'DATE_AT_RISK'));
});

test('approval flow: frozen payload, receipt chain, single decision', async () => {
  const executed = [];
  const svc = makeService({ jiraExecutor: async (payload) => {
    executed.push(payload);
    return { resultRef: 'jira:ENG-99', note: 'created' };
  } });
  await loadDemo(svc, judge, NOW);
  const [proposal] = await svc.listProposals(judge, 'pending');
  const result = await svc.decideProposal({ proposalId: proposal.id, approver: judge, decision: 'approve' });
  assert.equal(result.ok, true);
  assert.equal(result.proposal.state, 'executed');
  assert.equal(executed.length, 1);
  assert.equal(executed[0].clauseRef, 'SOW-2026-114 §3.2 (demo)');
  assert.ok(result.receipt.hash && result.receipt.prevHash);
  assert.equal(result.receipt.resultRef, 'jira:ENG-99');
  // Second decision on same proposal is refused (token single-use).
  const again = await svc.decideProposal({ proposalId: proposal.id, approver: judge, decision: 'approve' });
  assert.equal(again.ok, false);
  assert.equal(executed.length, 1);
  const chain = await svc.verifyReceiptChain();
  assert.equal(chain.ok, true);
  assert.ok(chain.receipts >= 3);
});

test('proposer cannot approve own proposal; rejection is receipted', async () => {
  const svc = makeService();
  await svc.createCommitment({ id: 'c1', title: 'T', accountId: 'acme', dueDate: '2026-12-01',
    sourceRef: 'MSA §1', ownerAccountId: 'o1' }, judge);
  const { proposal } = await svc.generateProposal({
    commitmentId: 'c1', summary: 'Escalate', proposedBy: 'judge-1', viewer: judge });
  const self = await svc.decideProposal({ proposalId: proposal.id, approver: judge, decision: 'approve' });
  assert.equal(self.ok, false);
  assert.match(self.errors[0], /proposer cannot approve/);
  const other = { accountId: 'approver-2', groupIds: [], roles: [] };
  const rejected = await svc.decideProposal({
    proposalId: proposal.id, approver: other, decision: 'reject', comment: 'not yet' });
  assert.equal(rejected.ok, true);
  assert.equal(rejected.proposal.state, 'rejected');
  assert.equal(rejected.receipt.action, 'proposal-rejected');
});

test('executor failure still receipts and marks proposal failed', async () => {
  const svc = makeService({ jiraExecutor: async () => { throw new Error('Jira HTTP 403'); } });
  await loadDemo(svc, judge, NOW);
  const [proposal] = await svc.listProposals(judge, 'pending');
  const result = await svc.decideProposal({ proposalId: proposal.id, approver: judge, decision: 'approve' });
  assert.equal(result.ok, false);
  assert.equal(result.proposal.state, 'failed');
  assert.equal(result.receipt.action, 'proposal-approved-failed');
  assert.match(result.receipt.note, /403/);
});

test('receipt chain tamper detection', async () => {
  const kv = createMemoryKv();
  const svc = createService({ kv, now: () => NOW });
  await loadDemo(svc, judge, NOW);
  assert.equal((await svc.verifyReceiptChain()).ok, true);
  const rows = await kv.queryPrefix('receipt:');
  const victim = rows[0];
  victim.value.detail = 'tampered';
  await kv.set(victim.key, victim.value);
  const check = await svc.verifyReceiptChain();
  assert.equal(check.ok, false);
  assert.equal(check.reason, 'hash mismatch');
});

test('import: CSV + JSON, per-row errors, dry run saves nothing', async () => {
  const svc = makeService();
  const csv = 'title,accountId,kind,dueDate,sourceType,sourceRef,linkedWorkKeys\n'
    + '"SSO, phase 2",acme,deliverable,2027-01-15,sow,SOW-9 §2,ENG-1;ENG-2\n'
    + ',acme,deliverable,2027-01-15,sow,SOW-9 §3,\n';
  const dry = await svc.importCommitments(csv, judge, { dryRun: true });
  assert.equal(dry.created.length, 1);
  assert.equal(dry.errors.length, 1);
  assert.equal((await svc.listCommitments(judge)).length, 0);
  const real = await svc.importCommitments(csv, judge);
  assert.equal(real.created.length, 1);
  assert.deepEqual(real.created[0].linkedWorkKeys, ['ENG-1', 'ENG-2']);
  const json = await svc.importCommitments(JSON.stringify([{ title: 'J', accountId: 'globex' }]), judge);
  assert.equal(json.created.length, 1);
  assert.equal(parseImport('{bad json').error.startsWith('invalid JSON'), true);
  assert.equal(parseCsv('a,b\n"1,2",3')[0].a, '1,2');
});

test('graph guard: metadata only, excerpt/terms stripped, batches of 100', () => {
  const c = { id: 'c1', title: 'SSO live', accountId: 'acme', accountName: 'Acme',
    kind: 'deliverable', status: 'active', dueDate: '2027-01-15', linkedWorkKeys: ['ENG-1'],
    createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), version: 2,
    source: { type: 'sow', ref: 'SOW-9 §2', excerpt: 'SECRET price $50,000 credit terms', url: 'https://secret.example/x' } };
  const APP = 'https://wordbound-test.atlassian.net/jira/apps/app-1/env-1';
  const obj = sanitizeForGraph(c, { appUrl: APP });
  const text = JSON.stringify(obj);
  assert.ok(!text.includes('SECRET'));
  assert.ok(!text.includes('50,000'));
  assert.ok(!text.includes('secret.example'));
  assert.ok(text.includes('SOW-9 §2'));
  assert.equal(obj['atlassian:document'].type.category, 'DOCUMENT');
  assert.equal(obj.permissions[0].accessControls[0].principals[0].type, 'ATLASSIAN_WORKSPACE');
  const { objects, skipped } = buildGraphObjects([c, { ...c, id: 'c2', status: 'fulfilled' }], { appUrl: APP });
  assert.equal(objects.length, 1);
  assert.equal(skipped.length, 1);
  assert.deepEqual(batches(Array(250).fill(0)).map((b) => b.length), [100, 100, 50]);
});

test('graph schema: url and every required field present, a missing one is caught and skipped', () => {
  const c = { id: 'c1', title: 'SSO live', accountId: 'acme', kind: 'deliverable', status: 'active', dueDate: '2027-01-15',
    createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), version: 1 };
  const APP = 'https://wordbound-test.atlassian.net/jira/apps/app-1/env-1';
  const obj = sanitizeForGraph(c, { appUrl: APP });
  assert.deepEqual(graphObjectErrors(obj), []);
  assert.equal(obj.url, `${APP}/commitment/c1`);
  assert.equal(obj.updateSequenceNumber, NOW.getTime());
  assert.ok(obj.description.includes('Account: acme'));
  assert.equal(obj['atlassian:document'].type.mimeType, 'text/plain');
  for (const [mutate, field] of [
    [(o) => { delete o.url; }, 'url'], [(o) => { o.url = 'http://x.test/a'; }, 'url'],
    [(o) => { delete o.createdAt; }, 'createdAt'], [(o) => { o.displayName = ' '; }, 'displayName'],
    [(o) => { delete o['atlassian:document'].type.mimeType; }, 'type.mimeType'],
    [(o) => { o.permissions = []; }, 'permissions'], [(o) => { o.updateSequenceNumber = 0; }, 'updateSequenceNumber'],
  ]) {
    const bad = structuredClone(obj); mutate(bad);
    assert.ok(graphObjectErrors(bad).some((e) => e.includes(field)), `${field} not caught`);
  }
  // No site URL, no valid object: skipped with the reason, never sent.
  const { objects, skipped } = buildGraphObjects([c]);
  assert.equal(objects.length, 0);
  assert.match(skipped[0].reason, /^schema: url missing/);
});

test('syncObjects: counts come from accepted/rejected, not batch size; failures and stale deletes are reported', async () => {
  const logs = [];
  const sdk = {
    async setObjects({ objects }) {
      if (objects[0].id === 'boom') return { success: false, error: 'HTTP 403' };
      const ref = (o) => ({ entityType: 'atlassian:document', entityId: { id: o.id } });
      return { success: true, results: { accepted: objects.slice(1).map(ref),
        rejected: [{ key: ref(objects[0]), errors: [{ key: 'url', message: 'url is required' }] }] } };
    },
    async deleteObjectsByExternalId(req) { return req.externalIds.includes('bad') ? { success: false, error: 'nope' } : { success: true }; },
  };
  const ok = await syncObjects(sdk, { connectionId: 'k', objects: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], staleIds: ['old'], log: (m) => logs.push(m) });
  assert.deepEqual([ok.accepted, ok.deleted, ok.errors], [2, 1, []]);
  assert.deepEqual(ok.rejected, [{ id: 'a', reasons: ['url: url is required'] }]);
  assert.ok(logs.some((l) => l.includes('2 accepted, 1 rejected')) && logs.some((l) => l.includes('rejected a: url: url is required')));
  const failed = await syncObjects(sdk, { connectionId: 'k', objects: [{ id: 'boom' }], staleIds: ['bad'], log: () => {} });
  assert.deepEqual([failed.accepted, failed.deleted, failed.errors], [0, 0, ['HTTP 403', 'nope']]);
});

test('jira mapping: status categories, SLA shape, JQL validation', () => {
  assert.equal(mapIssue({ key: 'ENG-1', fields: { status: { name: 'Blocked', statusCategory: { key: 'indeterminate' } } } }).statusCategory, 'blocked');
  assert.equal(mapIssue({ key: 'ENG-1', fields: { status: { name: 'Cancelled', statusCategory: { key: 'done' } } } }).statusCategory, 'cancelled');
  assert.equal(mapIssue({ key: 'ENG-1', fields: { status: { name: 'To Do', statusCategory: { key: 'new' } } } }).statusCategory, 'not-started');
  const sla = mapIssue({ key: 'SUP-1', fields: { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
    customfield_1: { ongoingCycle: { remainingTime: { millis: 25 * 60000 } } } } });
  assert.equal(sla.slaRemainingMinutes, 25);
  assert.equal(jqlForKeys(['ENG-1', 'bad key', 'ENG-1']), 'key in ("ENG-1")');
  assert.equal(jqlForKeys(['nope']), null);
});

test('execution planning: create-task, comment, internal fallback', () => {
  const commitment = { title: 'SSO', linkedWorkKeys: ['ENG-1'], source: { type: 'sow', ref: 'SOW-9 §2' } };
  assert.equal(planExecution({ actionType: 'create-task', summary: 'Fix it' }, commitment).kind, 'create-issue');
  assert.equal(planExecution({ actionType: 'create-task', summary: 'Fix it' }, commitment).projectKey, 'ENG');
  assert.equal(planExecution({ actionType: 'escalate', summary: 'Escalate' }, commitment).kind, 'comment');
  const internal = planExecution({ actionType: 'escalate', summary: 'Escalate' },
    { title: 'X', linkedWorkKeys: [], source: {} });
  assert.equal(internal.kind, 'internal');
  assert.match(internal.note, /Wordbound only/);
});

test('system scan persists drift and cleans stale events', async () => {
  const kv = createMemoryKv();
  const svc = createService({ kv, now: () => NOW });
  await loadDemo(svc, judge, NOW);
  const scan = await svc.scan({ viewer: null, workById: demoWork(NOW) });
  assert.ok(scan.drift.length >= 5);
  assert.ok((await kv.queryPrefix('drift:')).length >= 5);
  await svc.purgeSeed(judge);
  const rescan = await svc.scan({ viewer: null });
  assert.equal(rescan.drift.length, 0);
  assert.equal((await kv.queryPrefix('drift:')).length, 0);
  assert.equal((await svc.lastScan()).openDrift, 0);
});

test('health derivation incl. unknown on fetch error', () => {
  const c = { status: 'active' };
  assert.equal(healthFor(c, []), 'kept');
  assert.equal(healthFor(c, [{ rule: 'DATE_BREACHED', severity: 'critical' }]), 'breached');
  assert.equal(healthFor(c, [{ rule: 'DATE_AT_RISK', severity: 'medium' }]), 'at_risk');
  assert.equal(healthFor(c, [{ rule: 'UNVERIFIED_SOURCE', severity: 'low' }]), 'unknown');
  assert.equal(healthFor(c, [], { workFetchError: true }), 'unknown');
  assert.equal(healthFor({ status: 'fulfilled' }, []), 'fulfilled');
});

test('unknown linked work never fabricates SCOPE_MISSING', async () => {
  const svc = makeService();
  await svc.createCommitment({ id: 'c9', title: 'T', accountId: 'acme', kind: 'deliverable',
    dueDate: '2027-03-01', sourceRef: 'MSA §1', ownerAccountId: 'o1', linkedWorkKeys: ['ENG-404'] }, judge);
  const scan = await svc.scan({ viewer: judge, workFetchError: 'Jira search failed: HTTP 500' });
  assert.ok(!scan.drift.some((d) => d.rule === 'SCOPE_MISSING'));
  assert.equal(scan.commitments[0].health, 'unknown');
});

test('receipt Detail never shows undefined, null, [object Object] or a blank cell', async () => {
  const { receiptDetail } = await import('../src/frontend/receipt-detail.js');
  const bad = (cell) => /undefined|null|\[object/.test(cell) || !cell.trim();
  const other = { accountId: 'approver-2', groupIds: [], roles: [] };
  for (const thrown of ['socket hang up', { code: 500 }]) {
    const svc = makeService({ jiraExecutor: async () => { throw thrown; } });
    await loadDemo(svc, judge, NOW);
    const [proposal] = await svc.listProposals(judge, 'pending');
    const r = await svc.decideProposal({ proposalId: proposal.id, approver: judge, decision: 'approve' });
    assert.equal(r.receipt.action, 'proposal-approved-failed');
    assert.ok(!bad(receiptDetail(r.receipt)), receiptDetail(r.receipt));
    assert.ok(!/undefined/.test(r.errors[0]), r.errors[0]);
  }
  for (const comment of [{ evil: 1 }, '   ', 42]) {
    const svc = makeService();
    await svc.createCommitment({ id: 'c1', title: 'T', accountId: 'acme', dueDate: '2026-12-01', sourceRef: 'MSA §1', ownerAccountId: 'o1' }, judge);
    const { proposal } = await svc.generateProposal({ commitmentId: 'c1', summary: 'Escalate', proposedBy: 'judge-1', viewer: judge });
    const r = await svc.decideProposal({ proposalId: proposal.id, approver: other, decision: 'reject', comment });
    assert.equal(r.receipt.detail, 'rejected without comment', JSON.stringify(comment));
  }
  for (const r of [{}, { detail: '  ', resultRef: null, note: undefined }, { detail: { x: 1 }, note: 'n' }]) {
    assert.ok(!bad(receiptDetail(r)), JSON.stringify(r));
  }
  assert.equal(receiptDetail({ detail: 'a', resultRef: 'jira:X-1', note: 'b' }), 'a · jira:X-1 · b');
});

test('typed bidi, control and separator characters cannot reorder or split the Detail cell or evidence line', async () => {
  const { receiptDetail, evidenceLine } = await import('../src/frontend/receipt-detail.js');
  const RLO = '\u202e';
  const hidden = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
  // A rejection comment and a note that try to fake extra fields and flip the line.
  const cell = receiptDetail({ detail: `ok ${RLO}evorppa${'\u2066'} · jira:FAKE-1`, resultRef: 'jira:X-1', note: 'n\u0007ote·x\r\ny\u0085z' });
  assert.ok(!hidden.test(cell), JSON.stringify(cell));
  assert.equal(cell.split(' · ').length, 3, cell);
  assert.equal(cell, 'ok \\u202eevorppa\\u2066 \\u00b7 jira:FAKE-1 · jira:X-1 · n\\u0007ote\\u00b7x  y\\u0085z');

  // A clause ref typed at import reaches the evidence line through the engine.
  const svc = makeService();
  const ref = `MSA §4${RLO}2.1 · jira.status="done"\u200f`;
  await svc.createCommitment({ id: 'c1', title: 'T', accountId: 'acme', kind: 'deliverable',
    dueDate: '2026-12-01', sourceRef: ref, ownerAccountId: 'o1', linkedWorkKeys: [] }, judge);
  const { drift } = await svc.scan({ viewer: judge });
  const d = drift.find((x) => x.evidence.some((e) => e.field === 'sourceRef'));
  const line = evidenceLine(d);
  assert.ok(!hidden.test(line), JSON.stringify(line));
  assert.equal(line.split(' · ').length, d.evidence.length, line);
  assert.ok(line.includes('"MSA §4\\u202e2.1 \\u00b7 jira.status=\\"done\\"\\u200f"'), line);
  // Stored record keeps exactly what was typed; only the display escapes it.
  const [stored] = (await svc.scan({ viewer: judge })).commitments;
  assert.equal(stored.source.ref, ref);
});

test('display escaping leaves every seed Detail and evidence line byte-identical', async () => {
  const { receiptDetail, evidenceLine } = await import('../src/frontend/receipt-detail.js');
  const svc = makeService();
  await loadDemo(svc, judge, NOW);
  const { drift, commitments } = await svc.scan({ viewer: judge, workById: demoWork(NOW) });
  assert.equal(drift.length, 5);
  for (const d of drift) {
    assert.equal(evidenceLine(d), d.evidence.map((e) => `${e.source}.${e.field}=${JSON.stringify(e.value)}`).join(' · '));
  }
  const { safeText } = await import('../src/frontend/receipt-detail.js');
  for (const c of commitments) if (c.source?.ref) assert.equal(safeText(c.source.ref), c.source.ref);
  const [proposal] = await svc.listProposals(judge, 'pending');
  await svc.decideProposal({ proposalId: proposal.id, approver: judge, decision: 'approve' });
  const receipts = await svc.listReceipts(judge);
  assert.ok(receipts.length >= 3);
  for (const r of receipts) {
    assert.equal(receiptDetail(r), [r.detail, r.resultRef, r.note].filter((v) => typeof v === 'string' && v.trim()).join(' · '));
  }
});

test('every evidence line and clause ref in the UI goes through the display escape', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (f) => readFileSync(new URL(`../src/frontend/${f}`, import.meta.url), 'utf8');
  for (const f of ['global.jsx', 'panel.jsx']) {
    const src = read(f);
    assert.ok(!/JSON\.stringify\(e\.value\)/.test(src), `${f} formats evidence inline`);
    assert.ok(!/\$\{[^}]*source\.ref\}|\$\{p\.payload\.clauseRef\}/.test(src), `${f} renders a raw clause ref`);
  }
  assert.equal((read('global.jsx').match(/explainLine\(d\)/g) || []).length, 2);
  assert.equal((read('panel.jsx').match(/explainLine\(d\)/g) || []).length, 1);
  assert.ok(!/evidenceLine/.test(read('global.jsx') + read('panel.jsx')), 'machine evidence stays out of the cards');
});

// Fields a user (or the Rovo agent) types that the UI shows: titles, account
// names and ids, owner, clause excerpt, SLA metric, proposal summaries and the
// rationale that quotes the clause ref.
const typedFields = ({ commitments, drift, proposals }) => [
  ...commitments.flatMap((c) => [c.title, c.accountName, c.accountId, c.ownerAccountId, c.source?.excerpt, c.sla?.metric]),
  ...drift.flatMap((d) => [d.title, d.proposedAction.summary]),
  ...proposals.flatMap((p) => [p.title, p.payload.summary, p.rationale]),
].filter((v) => v != null);

test('typed spoof characters in titles, accounts, owner, excerpt, SLA metric, summaries and rationale render escaped', async () => {
  const { safeText } = await import('../src/frontend/receipt-detail.js');
  // RLO, isolate, RLM, middle dot, a bullet-operator lookalike, C0 bell, C1 NEL, CRLF.
  const P = 'a‮b⁦c‏d · e∙f\u0007g\u0085h\r\ni';
  const ESC = 'a\\u202eb\\u2066c\\u200fd \\u00b7 e\\u2219f\\u0007g\\u0085h  i';
  const hidden = /[\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩·∙]/;
  const svc = makeService();
  await svc.createCommitment({ id: 'c1', title: P, accountId: 'acme', accountName: P, kind: 'deliverable',
    dueDate: '2026-12-01', sourceRef: P, sourceExcerpt: P, ownerAccountId: P, linkedWorkKeys: [] }, judge);
  await svc.createCommitment({ id: 'c2', title: 'T2', accountId: P, kind: 'sla', slaMetric: P,
    sourceRef: 'MSA §1', ownerAccountId: 'o1' }, judge);
  const { drift, commitments } = await svc.scan({ viewer: judge });
  const d = drift.find((x) => x.commitmentId === 'c1' && x.rule === 'DATE_BREACHED');
  await svc.generateProposal({ commitmentId: 'c1', driftId: d.id, driftEvent: d, proposedBy: 'wordbound-engine', viewer: judge });
  await svc.generateProposal({ commitmentId: 'c2', summary: P, proposedBy: 'wordbound-agent', viewer: judge });
  const proposals = await svc.listProposals(judge);
  const [c1, c2] = ['c1', 'c2'].map((id) => commitments.find((c) => c.id === id));
  const [p1, p2] = ['c1', 'c2'].map((id) => proposals.find((p) => p.commitmentId === id));
  const fields = { title: c1.title, accountName: c1.accountName, accountId: c2.accountId, owner: c1.ownerAccountId,
    excerpt: c1.source.excerpt, slaMetric: c2.sla.metric, driftTitle: d.title, driftSummary: d.proposedAction.summary,
    proposalTitle: p1.title, engineSummary: p1.payload.summary, agentSummary: p2.payload.summary, rationale: p1.rationale };
  for (const [name, v] of Object.entries(fields)) {
    assert.ok(v.includes(P), `${name} stored as typed: ${JSON.stringify(v)}`);
    const shown = safeText(v);
    assert.ok(!hidden.test(shown), `${name}: ${JSON.stringify(shown)}`);
    assert.ok(shown.includes(ESC), `${name}: ${JSON.stringify(shown)}`);
  }
  assert.equal(typedFields({ commitments, drift, proposals }).length >= Object.keys(fields).length, true);
});

test('display escaping leaves every seed title, account, owner, excerpt, SLA metric, summary and rationale byte-identical', async () => {
  const { safeText } = await import('../src/frontend/receipt-detail.js');
  const svc = makeService();
  await loadDemo(svc, judge, NOW);
  const { drift, commitments } = await svc.scan({ viewer: judge, workById: demoWork(NOW) });
  assert.equal(drift.length, 5);
  const [pending] = await svc.listProposals(judge, 'pending');
  await svc.decideProposal({ proposalId: pending.id, approver: { accountId: 'approver-2', groupIds: [], roles: [] }, decision: 'reject', comment: 'no' });
  const proposals = await svc.listProposals(judge);
  const fields = typedFields({ commitments, drift, proposals });
  assert.equal(fields.length, 41);
  assert.ok(fields.some((v) => v.includes('§')) && fields.some((v) => v.includes(': ')));
  for (const v of fields) assert.equal(safeText(v), v);
});

test('every typed title, account, owner, excerpt, SLA metric, summary and rationale in the UI goes through the display escape', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (f) => readFileSync(new URL(`../src/frontend/${f}`, import.meta.url), 'utf8');
  const TYPED = /\.(title|accountName|accountId|ownerAccountId|excerpt|metric|summary|rationale)\b/;
  // Drop each safeText(...) call with balanced parens; what remains must not read a typed field.
  const unescaped = (src) => {
    let out = '', i = 0;
    for (let j; (j = src.indexOf('safeText(', i)) !== -1;) {
      out += src.slice(i, j);
      let depth = 0, k = j + 'safeText'.length;
      do { if (src[k] === '(') depth++; else if (src[k] === ')') depth--; k++; } while (depth && k < src.length);
      i = k;
    }
    return out + src.slice(i);
  };
  const allowed = ['selected.source?.excerpt ?']; // presence check, not rendered
  const counts = {};
  for (const f of ['global.jsx', 'panel.jsx']) {
    let rest = unescaped(read(f).replace(/^\s*\/\/.*$/gm, ''));
    for (const a of allowed) rest = rest.split(a).join('');
    const raw = rest.split('\n').filter((l) => TYPED.test(l));
    assert.deepEqual(raw, [], `${f} renders typed text raw`);
    counts[f] = (read(f).match(/safeText\(/g) || []).length;
  }
  assert.deepEqual(counts, { 'global.jsx': 27, 'panel.jsx': 10 });
});

// Transient messages: validation and import errors that echo typed input,
// Forge/Jira failures, and the Jira ref named in the approval notice.
test('typed or Jira-supplied spoof characters in error, import, Jira, approval, decided-list and connector messages render escaped', async () => {
  const { safeText } = await import('../src/frontend/receipt-detail.js');
  const P = 'a‮b⁦c‏d · e∙f\u0007g\u0085h\r\ni';
  const ESC = 'a\\u202eb\\u2066c\\u200fd \\u00b7 e\\u2219f\\u0007g\\u0085h  i';
  const hidden = /[\u0000-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩·∙]/;
  let fail = true;
  const svc = makeService({ jiraExecutor: async () => {
    if (fail) { fail = false; throw Object.assign(new Error(`Jira create failed: ${P}`), { retryable: true }); }
    return { resultRef: `jira:${P}`, note: 'n' };
  } });
  const create = await svc.createCommitment({ title: 'T', accountId: 'acme', kind: 'deliverable', dueDate: P,
    sourceRef: 'MSA §1', ownerAccountId: 'o1' }, judge);
  const imp = await svc.importCommitments(JSON.stringify([{ title: 'T', accountId: 'acme', kind: 'deliverable', dueDate: P }]), judge, { dryRun: true });
  await svc.createCommitment({ id: 'c1', title: 'T', accountId: 'acme', kind: 'deliverable', dueDate: '2026-12-01',
    sourceRef: 'MSA §1', ownerAccountId: 'o1', linkedWorkKeys: [] }, judge);
  const link = await svc.linkCommitment('c1', P, judge);
  const scan = await svc.scan({ viewer: judge, workFetchError: `Jira search unavailable: ${P}` });
  const d = scan.drift.find((x) => x.commitmentId === 'c1');
  const proposal = await svc.generateProposal({ commitmentId: 'c1', driftId: d.id, driftEvent: d, proposedBy: 'wordbound-engine', viewer: judge });
  const approver = { accountId: 'approver-2', groupIds: [], roles: [] };
  const exec = await svc.decideProposal({ proposalId: proposal.proposal.id, approver, decision: 'approve' });
  const ok = await svc.decideProposal({ proposalId: proposal.proposal.id, approver, decision: 'approve' });
  const decided = (await svc.listProposals(judge)).find((p) => p.id === proposal.proposal.id);
  // Connector id: Atlassian supplies it in the graph:connector event; Wordbound does not check its format.
  await svc.prepareConnectorIngest(P, { appUrl: 'https://x.atlassian.net/jira/apps/a/e' });
  const conn = await svc.connectorStatus(judge);
  // [what the resolver returned, what the UI shows for it]
  const sites = {
    createError: [create.errors.join('; '), safeText(create.errors.join('; '))],
    importError: [imp.errors.join(' | '), safeText(imp.errors.join(' | '))],
    linkError: [link.errors.join('; '), safeText(link.errors.join('; '))],
    loadError: [new Error(P).message, safeText(new Error(P).message)],
    workFetchError: [scan.workFetchError, safeText(scan.workFetchError)],
    executionError: [exec.errors.join('; '), safeText(exec.errors.join('; '))],
    decidedRef: [decided.resultRef, safeText(decided.resultRef)],
    connectionId: [conn.connectionId, safeText(conn.connectionId)],
  };
  assert.equal(exec.retryable, true);
  for (const [name, [echoed, shown]] of Object.entries(sites)) {
    assert.ok(echoed.includes(P), `${name} echoes the value exactly: ${JSON.stringify(echoed)}`);
    assert.ok(!hidden.test(shown), `${name}: ${JSON.stringify(shown)}`);
    assert.ok(shown.includes(ESC), `${name}: ${JSON.stringify(shown)}`);
  }
  // Approval notice keeps the app's own separator and escapes only the Jira ref.
  assert.equal(ok.receipt.resultRef, `jira:${P}`);
  const notice = `Approved and executed. Receipt #${ok.receipt.seq} · ${safeText(ok.receipt.resultRef || '')}`;
  assert.equal(notice, `Approved and executed. Receipt #${ok.receipt.seq} · jira:${ESC}`);
  assert.equal(notice.split(' · ').length, 2);
  // "Recently decided" line: four fields, the Jira ref escaped like the notice.
  assert.equal(decided.state, 'executed');
  const line = `${decided.state.toUpperCase()} · ${safeText(decided.title)} · ${safeText(decided.payload.summary)} · ${safeText(decided.resultRef)}`;
  assert.equal(line.split(' · ').length, 4);
  assert.ok(line.endsWith(` · jira:${ESC}`));
  // Connector line: the app's own wording, the Atlassian id escaped.
  assert.equal(conn.connectionId, P);
  const connLine = `Connected (${safeText(conn.connectionId)}): ${conn.ingested ?? conn.objectCount ?? 0} obligation objects accepted, ${conn.rejectedCount ?? 0} rejected, metadata only.`;
  assert.equal(connLine, `Connected (${ESC}): 1 obligation objects accepted, 0 rejected, metadata only.`);
});

test('display escaping leaves every seed and demo message byte-identical', async () => {
  const { safeText } = await import('../src/frontend/receipt-detail.js');
  const svc = makeService();
  await loadDemo(svc, judge, NOW);
  const [pending] = await svc.listProposals(judge, 'pending');
  const self = await svc.decideProposal({ proposalId: pending.id, approver: { accountId: pending.proposedBy, groupIds: [], roles: [] }, decision: 'approve' });
  const ok = await svc.decideProposal({ proposalId: pending.id, approver: judge, decision: 'approve' });
  const again = await svc.decideProposal({ proposalId: pending.id, approver: judge, decision: 'approve' });
  const bad = await svc.createCommitment({ title: '', accountId: '', dueDate: 'nope', linkedWorkKeys: ['not a key'] }, judge);
  const imp = await svc.importCommitments('title,accountId\n,acme', judge, { dryRun: true });
  const msgs = [
    `Approved and executed. Receipt #${ok.receipt.seq} · ${ok.receipt.resultRef || ''}`,
    ...[self, again, bad].map((r) => r.errors.join('; ')),
    imp.errors.join(' | '),
    'Jira search failed: HTTP 503', 'Jira search unavailable: fetch failed',
  ];
  assert.equal(ok.ok, true);
  assert.ok(msgs.slice(1, 4).every((m) => m.length > 0) && imp.errors.length > 0);
  assert.equal(safeText(ok.receipt.resultRef), ok.receipt.resultRef);
  for (const m of msgs.slice(1)) assert.equal(safeText(m), m);
  const decided = (await svc.listProposals(judge)).filter((p) => p.state !== 'pending');
  assert.equal(decided.length, 1);
  assert.equal(decided[0].resultRef, ok.receipt.resultRef);
  for (const p of decided) assert.equal(safeText(p.resultRef), p.resultRef);
  assert.equal((await svc.connectorStatus(judge)).connectionId, null);
  for (const id of ['conn-1', '7f3c2a10-4b6e-4d2a-9c1f-2e8b5d0a6f13', 'ari:cloud:ecosystem::connection/7f3c2a10-4b6e-4d2a-9c1f-2e8b5d0a6f13']) {
    await svc.prepareConnectorIngest(id, { appUrl: 'https://x.atlassian.net/jira/apps/a/e' });
    assert.equal(safeText((await svc.connectorStatus(judge)).connectionId), id);
  }
  const { commitments } = buildSeed(NOW, demoKeys, 'judge-1');
  const keys = [...commitments.flatMap((c) => c.linkedWorkKeys), ...[...demoWork(NOW).keys()]];
  assert.equal(keys.length, 14);
  for (const k of [...keys, 'this issue', '']) assert.equal(safeText(k), k);
});

test('every transient message in the UI goes through the display escape', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
  const unescaped = (src) => {
    let out = '', i = 0;
    for (let j; (j = src.indexOf('safeText(', i)) !== -1;) {
      out += src.slice(i, j);
      let depth = 0, k = j + 'safeText'.length;
      do { if (src[k] === '(') depth++; else if (src[k] === ')') depth--; k++; } while (depth && k < src.length);
      i = k;
    }
    return out + src.slice(i);
  };
  // Rendered message reads: an error state, a notice that is not an app success
  // template, a Jira fetch error, import errors, any Jira ref (approval notice, decided list),
  // the Atlassian connector id, the Jira issue key shown in the panel (props, destructures and payload keys excluded).
  const MSG = /(?<!=)\{\s*issueKey\b(?!\s*[:,])|\{\s*error\s*\}|\{\s*notice\.text\s*\}|:\s*notice\.text\s*\}|\{\s*data\.workFetchError\s*\}|\$\{\s*result\.errors|\$\{\s*[\w.?]*resultRef|\{\s*[\w.?]*resultRef\s*\}|\$\{\s*[\w.?]*connectionId|\{\s*[\w.?]*connectionId\s*\}/;
  for (const f of ['frontend/global.jsx', 'frontend/panel.jsx']) {
    const raw = unescaped(read(f).replace(/^\s*\/\/.*$/gm, '')).split('\n').filter((l) => MSG.test(l));
    assert.deepEqual(raw, [], `${f} renders a message raw`);
  }
  // Message sites left raw are app templates: the chain-break reason is always a literal.
  const reasons = read('core/service.js').match(/reason: [^,}]*[^,}\s]/g);
  assert.equal(reasons.length, 4);
  for (const r of reasons) assert.match(r, /^reason: '[^'`$\\]+'$/);
  assert.match(read('frontend/global.jsx'), /notice\.appearance === 'success' \? notice\.text : safeText\(notice\.text\)/);
  assert.deepEqual({ g: (read('frontend/global.jsx').match(/safeText\(/g) || []).length, p: (read('frontend/panel.jsx').match(/safeText\(/g) || []).length }, { g: 27, p: 10 });
});
