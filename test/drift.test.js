import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCommitments, receiptHash } from '../src/drift/engine.js';

const NOW = new Date('2026-12-17T00:00:00Z');
const base = {
  id: 'c1', accountId: 'acme', title: 'SSO by Q4', kind: 'deliverable', status: 'active',
  dueDate: '2026-12-31', ownerAccountId: 'u1', ownerActive: true,
  source: { type: 'sow', ref: 'SOW-2026-114 §3.2' }, linkedWorkKeys: ['KEPT-1'],
};
const work = (over = {}) => new Map([['KEPT-1', { key: 'KEPT-1', statusCategory: 'in-progress', ...over }]]);

test('healthy commitment produces no drift', () => {
  assert.deepEqual(evaluateCommitments([base], work(), NOW), []);
});

test('DATE_BREACHED when past due and unfulfilled', () => {
  const ev = evaluateCommitments([{ ...base, dueDate: '2026-12-10' }], work(), NOW);
  assert.equal(ev[0].rule, 'DATE_BREACHED');
  assert.equal(ev[0].severity, 'critical');
  assert.ok(ev[0].evidence.some((e) => e.field === 'daysOverdue' && e.value === 7));
});

test('DATE_AT_RISK when due soon and linked work blocked', () => {
  const ev = evaluateCommitments([{ ...base, dueDate: '2026-12-20' }], work({ statusCategory: 'blocked' }), NOW);
  assert.ok(ev.some((e) => e.rule === 'DATE_AT_RISK' && e.severity === 'high'));
});

test('SCOPE_MISSING when deliverable has no linked work', () => {
  const ev = evaluateCommitments([{ ...base, linkedWorkKeys: [] }], new Map(), NOW);
  assert.ok(ev.some((e) => e.rule === 'SCOPE_MISSING'));
});

test('OWNER_MISSING when owner deactivated', () => {
  const ev = evaluateCommitments([{ ...base, ownerActive: false }], work(), NOW);
  assert.ok(ev.some((e) => e.rule === 'OWNER_MISSING'));
});

test('SLA_FORECAST_BREACH from JSM remaining minutes', () => {
  const sla = { ...base, kind: 'sla', dueDate: null, sla: { metric: 'first-response', targetMinutes: 240, warnWithinMinutes: 60 } };
  const ev = evaluateCommitments([sla], work({ slaRemainingMinutes: 25 }), NOW);
  assert.ok(ev.some((e) => e.rule === 'SLA_FORECAST_BREACH' && e.severity === 'critical'));
});

test('NOTICE_WINDOW inside 30d with no decision', () => {
  const ev = evaluateCommitments([{ ...base, noticeByDate: '2027-01-05' }], work(), NOW);
  assert.ok(ev.some((e) => e.rule === 'NOTICE_WINDOW'));
});

test('STATUS_CONTRADICTION when linked work cancelled', () => {
  const ev = evaluateCommitments([base], work({ statusCategory: 'cancelled' }), NOW);
  assert.ok(ev.some((e) => e.rule === 'STATUS_CONTRADICTION'));
});

test('UNVERIFIED_SOURCE when no evidence ref', () => {
  const ev = evaluateCommitments([{ ...base, source: { type: 'manual' } }], work(), NOW);
  assert.ok(ev.some((e) => e.rule === 'UNVERIFIED_SOURCE' && e.severity === 'low'));
});

test('fulfilled/inactive commitments are skipped; judge-created data works', () => {
  const judgeMade = { ...base, id: 'judge-1', title: 'Judge promise', dueDate: '2026-12-01' };
  const ev = evaluateCommitments([{ ...base, status: 'fulfilled' }, judgeMade], work(), NOW);
  assert.ok(ev.every((e) => e.commitmentId === 'judge-1'));
  assert.ok(ev.some((e) => e.rule === 'DATE_BREACHED'));
});

test('events sorted critical-first and receipt hash chain is deterministic', () => {
  const ev = evaluateCommitments([{ ...base, dueDate: '2026-12-01', ownerAccountId: null }], work(), NOW);
  assert.equal(ev[0].severity, 'critical');
  const h1 = receiptHash('genesis', { a: 1 });
  assert.equal(h1, receiptHash('genesis', { a: 1 }));
  assert.notEqual(h1, receiptHash(h1, { a: 1 }));
});

test('DATE_BREACHED: past due with every linked item done does not fire', () => {
  const c = { ...base, dueDate: '2026-12-10' };
  assert.ok(!evaluateCommitments([c], work({ statusCategory: 'done' }), NOW).some((e) => e.rule === 'DATE_BREACHED'));
  const two = { ...c, linkedWorkKeys: ['KEPT-1', 'KEPT-2'] };
  const mixed = new Map([['KEPT-1', { key: 'KEPT-1', statusCategory: 'done' }], ['KEPT-2', { key: 'KEPT-2', statusCategory: 'in-progress' }]]);
  assert.ok(evaluateCommitments([two], mixed, NOW).some((e) => e.rule === 'DATE_BREACHED'), 'one open item still fires');
  const unseen = new Map([['KEPT-1', { key: 'KEPT-1', statusCategory: 'done' }]]);
  assert.ok(evaluateCommitments([two], unseen, NOW).some((e) => e.rule === 'DATE_BREACHED'), 'unread linked item is not proof of done');
  assert.ok(evaluateCommitments([{ ...c, linkedWorkKeys: [] }], new Map(), NOW).some((e) => e.rule === 'DATE_BREACHED'), 'no linked work still fires');
  assert.ok(evaluateCommitments([c], work({ statusCategory: 'cancelled' }), NOW).some((e) => e.rule === 'DATE_BREACHED'), 'cancelled is not done');
});

test('clause evidence: OWNER_MISSING, SLA_FORECAST_BREACH, NOTICE_WINDOW cite sourceRef when the commitment has one', () => {
  const clause = (e) => e.evidence.filter((x) => x.field === 'sourceRef');
  const sla = { ...base, kind: 'sla', dueDate: null, ownerActive: false, noticeByDate: '2027-01-05',
    sla: { metric: 'first-response', targetMinutes: 240, warnWithinMinutes: 60 } };
  const ev = evaluateCommitments([sla], work({ slaRemainingMinutes: 25 }), NOW);
  for (const rule of ['OWNER_MISSING', 'SLA_FORECAST_BREACH', 'NOTICE_WINDOW']) {
    const card = ev.find((e) => e.rule === rule);
    assert.ok(card, rule);
    assert.deepEqual(clause(card), [{ source: 'sow', field: 'sourceRef', value: 'SOW-2026-114 §3.2' }], rule);
  }
  const noRef = evaluateCommitments([{ ...sla, source: { type: 'manual' } }], work({ slaRemainingMinutes: 25 }), NOW);
  for (const rule of ['OWNER_MISSING', 'SLA_FORECAST_BREACH', 'NOTICE_WINDOW']) {
    assert.deepEqual(clause(noRef.find((e) => e.rule === rule)), [], `${rule} invents no clause`);
  }
});

test('date boundaries: due today is at risk, not breached; notice-by today still warns', () => {
  const mid = new Date('2026-12-19T10:00:00Z');
  const blocked = work({ statusCategory: 'blocked' });
  const rulesOn = (c) => evaluateCommitments([c], blocked, mid);
  const today = rulesOn({ ...base, dueDate: '2026-12-19' });
  assert.ok(!today.some((e) => e.rule === 'DATE_BREACHED'), 'due today is not past its promised date');
  const risk = today.find((e) => e.rule === 'DATE_AT_RISK');
  assert.ok(risk, 'due today with blocked work is at risk');
  assert.equal(risk.evidence.find((e) => e.field === 'daysLeft').value, 0);
  const yday = rulesOn({ ...base, dueDate: '2026-12-18' }).find((e) => e.rule === 'DATE_BREACHED');
  assert.equal(yday?.evidence.find((e) => e.field === 'daysOverdue').value, 1, 'due yesterday is 1d overdue');
  assert.equal(rulesOn({ ...base, dueDate: '2026-12-22' }).find((e) => e.rule === 'DATE_AT_RISK')
    .evidence.find((e) => e.field === 'daysLeft').value, 2, 'floor of time left is unchanged');
  const done = evaluateCommitments([{ ...base, dueDate: '2026-12-18' }], work({ statusCategory: 'done' }), mid);
  assert.ok(!done.some((e) => e.rule.startsWith('DATE_')), 'past due and delivered raises neither date rule');
  const notice = rulesOn({ ...base, noticeByDate: '2026-12-19' }).find((e) => e.rule === 'NOTICE_WINDOW');
  assert.equal(notice?.evidence.find((e) => e.field === 'daysLeft').value, 0, 'last day to give notice still warns');
  assert.ok(!rulesOn({ ...base, noticeByDate: '2026-12-18' }).some((e) => e.rule === 'NOTICE_WINDOW'), 'passed notice date does not');
});
