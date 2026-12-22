// Plain-sentence evidence, the work-scheduled-after-the-promise rule, live commitment
// removal, and the "edit a linked issue's due date, a comment citing the clause lands" path
// against the fake Jira site. Machine fields stay in receipt detail only.
// Needs: node --test --experimental-test-module-mocks (see package.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCommitments } from '../src/drift/engine.js';
import { createMemoryKv, createService } from '../src/core/service.js';
import { explainLine, approverLine } from '../src/frontend/receipt-detail.js';
import { mem, site, index, callAs } from './fake-forge.js';

const NOW = new Date('2026-01-10T12:00:00Z');
const base = {
  id: 'c1', accountId: 'acme', accountName: 'Acme', title: 'SSO by Q4', kind: 'deliverable', status: 'active',
  dueDate: '2026-01-15', ownerAccountId: 'u1', ownerActive: true, currency: 'USD', contractValue: 480000,
  source: { type: 'msa', ref: 'MSA 7.2' }, linkedWorkKeys: ['PLAT-12'],
};
const work = (over = {}) => new Map([['PLAT-12', { key: 'PLAT-12', statusCategory: 'in-progress', statusName: 'In Progress', ...over }]]);
const find = (events, rule) => events.find((e) => e.rule === rule);

test('WORK_DUE_AFTER_PROMISE: the sentence an approver reads, machine fields kept apart', () => {
  const ev = find(evaluateCommitments([base], work({ dueDate: '2026-01-22' }), NOW), 'WORK_DUE_AFTER_PROMISE');
  assert.equal(ev.explain, 'Promised 15 Jan in MSA 7.2. Linked work PLAT-12 is now due 22 Jan: 7 days late.');
  assert.equal(ev.severity, 'high');
  assert.ok(ev.evidence.some((e) => e.field === 'daysLate' && e.value === 7), 'machine evidence intact');
  assert.deepEqual(ev.valueAtRisk, { amount: 480000, currency: 'USD', basis: 'contractValue' });
  assert.match(ev.proposedAction.summary, /Move PLAT-12 back to 15 Jan/);
  assert.equal(explainLine(ev), ev.explain);
});

test('WORK_DUE_AFTER_PROMISE stays silent when it should', () => {
  const rule = (c, w) => find(evaluateCommitments([c], w, NOW), 'WORK_DUE_AFTER_PROMISE');
  assert.equal(rule(base, work({ dueDate: '2026-01-15' })), undefined, 'same day is on time');
  assert.equal(rule(base, work({ dueDate: '2026-01-12' })), undefined, 'earlier is fine');
  assert.equal(rule(base, work({})), undefined, 'no due date on the work');
  assert.equal(rule(base, work({ dueDate: '2026-01-22', statusCategory: 'done' })), undefined, 'finished work cannot slip');
  assert.equal(rule({ ...base, fulfilledAt: '2026-01-09' }, work({ dueDate: '2026-01-22' })), undefined, 'fulfilled promise');
  assert.equal(rule({ ...base, dueDate: '2026-01-05' }, work({ dueDate: '2026-01-22' })), undefined, 'already breached is DATE_BREACHED, not this');
});

test('every rule reads as a sentence: no source.field=value debug text on a card', () => {
  const ev = [
    ...evaluateCommitments([{ ...base, dueDate: '2026-01-03' }], work(), NOW),
    ...evaluateCommitments([{ ...base, dueDate: '2026-01-13' }], work({ statusCategory: 'blocked', statusName: 'Blocked' }), NOW),
    ...evaluateCommitments([{ ...base, linkedWorkKeys: [] }], new Map(), NOW),
    ...evaluateCommitments([{ ...base, ownerActive: false }], work(), NOW),
    ...evaluateCommitments([{ ...base, source: { type: 'manual', ref: null } }], work(), NOW),
    ...evaluateCommitments([{ ...base, dueDate: '2026-02-20', noticeByDate: '2026-01-20', noticeWindowDays: 30 }], work(), NOW),
    ...evaluateCommitments([base], work({ statusCategory: 'cancelled', statusName: 'Cancelled' }), NOW),
    ...evaluateCommitments([{ ...base, kind: 'sla', dueDate: null, sla: { metric: 'first-response', targetMinutes: 240, warnWithinMinutes: 60 } }],
      work({ slaRemainingMinutes: 25 }), NOW),
  ];
  const rules = new Set(ev.map((e) => e.rule));
  for (const r of ['DATE_BREACHED', 'DATE_AT_RISK', 'SCOPE_MISSING', 'OWNER_MISSING', 'UNVERIFIED_SOURCE', 'NOTICE_WINDOW', 'STATUS_CONTRADICTION', 'SLA_FORECAST_BREACH']) {
    assert.ok(rules.has(r), `fixture fires ${r}`);
  }
  for (const e of ev) {
    assert.ok(e.explain.length > 20, `${e.rule} has a sentence`);
    assert.doesNotMatch(e.explain, /[a-zA-Z]+\.[a-zA-Z]+=|daysOverdue|daysLeft|undefined|null|\[object/, `${e.rule}: ${e.explain}`);
  }
  assert.equal(find(ev, 'DATE_BREACHED').explain, 'Promised 3 Jan in MSA 7.2. That date passed 7 days ago and linked work PLAT-12 is still In Progress.');
});

test('a spoofed clause ref is escaped when the sentence is shown', () => {
  const ev = find(evaluateCommitments([{ ...base, dueDate: '2026-01-03', source: { type: 'msa', ref: 'MSA 4\u202e2.1' } }], work(), NOW), 'DATE_BREACHED');
  assert.ok(ev.explain.includes('\u202e'), 'stored sentence keeps what was typed');
  assert.ok(explainLine(ev).includes('\\u202e') && !explainLine(ev).includes('\u202e'));
});

test('approver line never says UNKNOWN on the demo path', () => {
  const line = approverLine({ status: 'UNKNOWN', reason: 'No Jira work is linked to this obligation.' });
  assert.match(line, /^No approver suggested yet\./);
  assert.doesNotMatch(line, /UNKNOWN/);
  assert.match(approverLine({ status: 'SUGGESTED', source: 'jira-rest', approver: { name: 'Ada' }, reason: 'assignee of PLAT-1' }), /Source: recent Jira assignees/);
});

test('removeCommitment drops the row, its drift, rt slots and proposals; receipts stay', async () => {
  const kv = createMemoryKv();
  const svc = createService({ kv, now: () => NOW });
  const viewer = { accountId: 'judge-1', groupIds: [], roles: [] };
  const made = await svc.createCommitment({ title: 'Mine', accountId: 'acme', kind: 'deliverable', dueDate: '2026-01-03',
    sourceType: 'msa', sourceRef: 'MSA 7.2', ownerAccountId: 'judge-1', linkedWorkKeys: 'PLAT-12' }, viewer);
  const other = await svc.createCommitment({ title: 'Other', accountId: 'acme', kind: 'deliverable', dueDate: '2026-02-03',
    sourceType: 'msa', sourceRef: 'MSA 7.3', ownerAccountId: 'judge-1' }, viewer);
  const id = made.commitment.id;
  const scan = await svc.scan({ viewer: null, workById: work() });
  assert.ok(scan.drift.some((d) => d.commitmentId === id));
  const driftEvent = scan.drift.find((d) => d.commitmentId === id && d.rule === 'DATE_BREACHED');
  const prop = await svc.generateProposal({ commitmentId: id, driftId: driftEvent.id, driftEvent, proposedBy: 'wordbound-engine', viewer });
  assert.equal(prop.ok, true, JSON.stringify(prop.errors));
  await kv.set(`rt:PLAT-12:${id}`, { hash: 'x' });
  const receiptsBefore = (await kv.queryPrefix('receipt:')).length;

  assert.deepEqual(await svc.removeCommitment(id, { accountId: 'stranger', groupIds: [], roles: [] }).then((r) => r.ok), true, 'ungrouped rows are visible to every member');
  assert.equal((await svc.listCommitments(viewer)).some((c) => c.id === id), false);
  assert.equal((await svc.listCommitments(viewer)).some((c) => c.id === other.commitment.id), true, 'the other row stays');
  assert.equal((await kv.queryPrefix(`drift:${id}`)).length, 0);
  assert.equal(await kv.get(`rt:PLAT-12:${id}`), undefined);
  assert.equal((await kv.queryPrefix('proposal:')).filter((p) => p.value.commitmentId === id).length, 0, 'its proposals go with it');
  assert.equal((await kv.queryPrefix('receipt:')).length, receiptsBefore + 1, 'receipts are never deleted; one removal receipt added');
  assert.equal((await svc.verifyReceiptChain()).ok, true);
  assert.deepEqual((await svc.removeCommitment('missing-id', viewer)).ok, false);
});

test('removeCommitment honours the visibility wall', async () => {
  const svc = createService({ kv: createMemoryKv(), now: () => NOW });
  const owner = { accountId: 'o', groupIds: ['legal'], roles: [] };
  const c = await svc.createCommitment({ title: 'Walled', accountId: 'acme', visibilityGroupIds: ['legal'], ownerAccountId: 'o' }, owner);
  const outsider = { accountId: 'x', groupIds: ['sales'], roles: [] };
  const r = await svc.removeCommitment(c.commitment.id, outsider);
  assert.equal(r.ok, false);
  assert.equal((await svc.listCommitments(owner)).length, 1, 'still there');
});

test('header count: lastScan.openDrift agrees with the live queue after a Jira edit the hourly scan has not seen', async () => {
  mem._map.clear(); site.created.length = 0; site.calls.length = 0;
  const call = (fn, p) => callAs('judge-1', fn, p);
  const loaded = await call('loadSeed');
  assert.equal(loaded.ok, true, JSON.stringify(loaded.errors));
  await index.driftScan({ context: {} });
  const fresh = await call('getLedger');
  assert.equal(fresh.lastScan.openDrift, fresh.drift.length);
  // A judge pushes the SSO issue past the promise in Jira: the live queue gains a finding, the stored hourly scan has not run.
  site.created.find((i) => i.key === loaded.issues.sso).fields.duedate = '2027-03-01';
  const after = await call('getLedger');
  assert.ok(after.drift.length > fresh.drift.length, 'live queue saw the edit');
  assert.equal(after.lastScan.openDrift, after.drift.length, 'header equals queue');
});

test('edit a linked issue due date past the promise: the clause-citing comment lands, once', async () => {
  mem._map.clear(); site.created.length = 0; site.comments.clear(); site.calls.length = 0;
  const call = (fn, p) => callAs('judge-1', fn, p);
  const loaded = await call('loadSeed');
  assert.equal(loaded.ok, true, JSON.stringify(loaded.errors));
  const sso = loaded.issues.sso;
  const issue = site.created.find((i) => i.key === sso);
  assert.equal(issue.fields.duedate, new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10), 'created with the promised date');
  assert.equal((site.comments.get(sso) || []).length, 0);

  issue.fields.duedate = new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10); // judge edits it in Jira
  assert.equal((await index.issueUpdated({ issue: { key: sso } })).commented, true);
  const posts = site.comments.get(sso);
  assert.equal(posts.length, 1);
  const text = JSON.stringify(posts[0].body);
  assert.match(text, /SSO \(SAML\) live for Northwind/);
  assert.match(text, /Promised \d+ \w{3} in SOW-2026-114 §3\.2 \(demo\)\. Linked work [A-Z]+-\d+ is now due \d+ \w{3}( \d{4})?: 7 days late\./);
  assert.doesNotMatch(text, /WORK_DUE_AFTER_PROMISE|480000|=\{/);
  await index.issueUpdated({ issue: { key: sso } });
  assert.equal(site.comments.get(sso).length, 1, 'a second edit with the same finding stays silent');
  const l = await call('getLedger');
  assert.ok(l.drift.some((d) => d.rule === 'WORK_DUE_AFTER_PROMISE' && d.explain.includes(sso)), 'the queue shows it too');
});
