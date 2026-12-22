// Real-time drift (avi:jira:updated:issue) and money at stake.
// Engine, validation and service.recheckIssue run on the in-memory kv; the
// last block drives the real src/index.js against the fake Jira site.
// Needs: node --test --experimental-test-module-mocks (see package.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCommitments, summarizeValueAtRisk } from '../src/drift/engine.js';
import { normalizeCommitment, parseImport } from '../src/core/validate.js';
import { createMemoryKv, createService } from '../src/core/service.js';
import { buildGraphObjects } from '../src/core/graph.js';
import { totalsLine, driftMoneyLine } from '../src/frontend/receipt-detail.js';
import { site, index, callAs } from './fake-forge.js';

const NOW = new Date('2026-12-17T12:00:00Z');
const base = {
  id: 'c1', accountId: 'acme', accountName: 'Acme', title: 'SSO by Q4', kind: 'deliverable', status: 'active',
  dueDate: '2026-12-10', ownerAccountId: 'u1', ownerActive: true, currency: 'USD', contractValue: 480000,
  source: { type: 'msa', ref: 'MSA 7.2' }, linkedWorkKeys: ['ENG-1'],
};
const work = (statusCategory) => new Map([['ENG-1', { key: 'ENG-1', statusCategory }]]);

test('engine: value at risk per finding from signed figures only', () => {
  const [breach] = evaluateCommitments([base], work('in-progress'), NOW);
  assert.equal(breach.rule, 'DATE_BREACHED');
  assert.deepEqual(breach.valueAtRisk, { amount: 480000, currency: 'USD', basis: 'contractValue' });
  const none = evaluateCommitments([{ ...base, contractValue: null }], work('in-progress'), NOW);
  assert.equal(none[0].valueAtRisk, null, 'no figure recorded => no money invented');
  const sla = { ...base, kind: 'sla', dueDate: null, contractValue: null, slaCreditPerBreach: 7500, currency: 'EUR',
    sla: { metric: 'first-response', targetMinutes: 240, warnWithinMinutes: 60 }, linkedWorkKeys: ['ENG-1', 'ENG-2'] };
  const w = new Map([['ENG-1', { key: 'ENG-1', statusCategory: 'in-progress', slaRemainingMinutes: 10 }],
    ['ENG-2', { key: 'ENG-2', statusCategory: 'in-progress', slaRemainingMinutes: 5 }]]);
  const f = evaluateCommitments([sla], w, NOW).find((e) => e.rule === 'SLA_FORECAST_BREACH');
  assert.deepEqual(f.valueAtRisk, { amount: 15000, currency: 'EUR', basis: 'slaCredit' }, 'credit x breaching requests');
});

test('engine: total counts a commitment once, adds SLA credit, never mixes currencies', () => {
  const sla = { id: 'c2', accountId: 'g', title: 'SLA', kind: 'sla', status: 'active', dueDate: '2026-12-01',
    contractValue: 100000, slaCreditPerBreach: 2000, currency: 'USD', ownerAccountId: 'u', ownerActive: true,
    sla: { metric: 'first-response', targetMinutes: 240, warnWithinMinutes: 60 },
    source: { type: 'msa', ref: 'MSA 9' }, linkedWorkKeys: ['ENG-1'] };
  const eur = { ...base, id: 'c3', currency: 'EUR', contractValue: 1000 };
  const gone = { ...base, id: 'c4', linkedWorkKeys: [], contractValue: 70000 }; // DATE_BREACHED + SCOPE_MISSING
  const w = new Map([['ENG-1', { key: 'ENG-1', statusCategory: 'in-progress', slaRemainingMinutes: 5 }]]);
  const ev = evaluateCommitments([sla, eur, gone], w, NOW);
  assert.ok(ev.filter((e) => e.commitmentId === 'c4' && e.valueAtRisk).length >= 2, 'two rules carry the same contract value');
  assert.deepEqual(summarizeValueAtRisk(ev), { USD: 100000 + 2000 + 70000, EUR: 1000 });
  assert.deepEqual(summarizeValueAtRisk([]), {});
});

test('validation + CSV import: money fields', () => {
  const ok = normalizeCommitment({ title: 't', accountId: 'a', contractValue: '250000', slaCreditPerBreach: 500, currency: 'eur' });
  assert.equal(ok.value.contractValue, 250000);
  assert.equal(ok.value.slaCreditPerBreach, 500);
  assert.equal(ok.value.currency, 'EUR');
  const blank = normalizeCommitment({ title: 't', accountId: 'a' }).value;
  assert.deepEqual([blank.contractValue, blank.slaCreditPerBreach, blank.currency], [null, null, 'USD']);
  for (const bad of [{ contractValue: '-5' }, { contractValue: 'lots' }, { slaCreditPerBreach: 'x' }, { currency: 'dollars' }]) {
    assert.ok(normalizeCommitment({ title: 't', accountId: 'a', ...bad }).errors?.length, JSON.stringify(bad));
  }
  const { rows } = parseImport('title,accountId,contractValue,slaCreditPerBreach,currency\nSSO,acme,"480000",7500,GBP');
  const row = normalizeCommitment(rows[0]).value;
  assert.deepEqual([row.contractValue, row.slaCreditPerBreach, row.currency], [480000, 7500, 'GBP']);
});

test('money never reaches the workspace-visible graph object', () => {
  const { objects } = buildGraphObjects([{ ...base, contractValue: 480123, slaCreditPerBreach: 7654, version: 1, createdAt: NOW.toISOString() }], { appUrl: 'https://x.atlassian.net/jira/apps/a/e' });
  const text = JSON.stringify(objects);
  assert.ok(objects.length === 1 && !text.includes('480123') && !text.includes('7654'));
});

test('UI helpers: totals per currency, card line', () => {
  assert.equal(totalsLine({ USD: 1712500 }), 'USD 1,712,500');
  assert.equal(totalsLine({ USD: 5, EUR: 1000 }), 'USD 5 + EUR 1,000');
  assert.equal(driftMoneyLine({ valueAtRisk: { amount: 7500, currency: 'USD', basis: 'slaCredit' } }), 'Value at risk: USD 7,500 (SLA credit)');
  assert.equal(driftMoneyLine({ valueAtRisk: null }), null);
});

// --- service.recheckIssue ---------------------------------------------------
function rig() {
  const kv = createMemoryKv();
  const svc = createService({ kv, now: () => NOW });
  const comments = [];
  let status = 'in-progress', fail = null;
  const loadWork = async () => (fail ? { workById: new Map(), error: fail }
    : { workById: new Map([['ENG-1', { key: 'ENG-1', statusCategory: status }]]), error: null });
  const postComment = async (key, text) => { comments.push({ key, text }); };
  const seed = async (c) => { const row = { ...base, ...c }; await kv.set('commitment:' + row.id, row); };
  return { kv, svc, comments, postComment, seed, set: (s) => { status = s; }, fail: (e) => { fail = e; },
    run: (o = {}) => svc.recheckIssue({ issueKey: 'ENG-1', loadWork, postComment, ...o }) };
}

test('recheck: unlinked issue is a cheap no-op', async () => {
  const r = rig(); await r.seed({});
  const out = await r.svc.recheckIssue({ issueKey: 'ENG-99', loadWork: () => { throw new Error('must not fetch'); }, postComment: r.postComment });
  assert.deepEqual(out, { checked: 0, commented: false });
});

test('recheck: one comment citing the clause, deduped across repeated edits', async () => {
  const r = rig(); await r.seed({});
  const first = await r.run();
  assert.equal(first.commented, true);
  assert.equal(r.comments.length, 1);
  assert.match(r.comments[0].text, /MSA 7\.2/);
  assert.match(r.comments[0].text, /Promised 10 Dec in MSA 7\.2\. That date passed 7 days ago and linked work ENG-1 is still in progress\./);
  assert.doesNotMatch(r.comments[0].text, /DATE_BREACHED|=\{|jira\./, 'a sentence, not machine fields');
  assert.doesNotMatch(r.comments[0].text, /480|\$|USD/, 'commercial terms never go into a Jira comment');
  for (let i = 0; i < 3; i++) assert.equal((await r.run()).commented, false);
  assert.equal(r.comments.length, 1, 'repeated edits do not spam');
  const state = await r.kv.get('rt:ENG-1:c1');
  assert.match(state.hash, /^[0-9a-f]{64}$/);
  assert.ok(await r.kv.get('drift:c1:DATE_BREACHED'), 'drift refreshed in KVS');
});

test('recheck: only the NEW finding is announced; cleared then returned is announced again', async () => {
  const r = rig();
  await r.seed({ dueDate: '2026-12-20' }); // in window, not yet late
  r.set('in-progress');
  assert.equal((await r.run()).commented, false, 'healthy: silent');
  r.set('blocked');
  assert.equal((await r.run()).commented, true);
  assert.match(r.comments[0].text, /Promised 20 Dec in MSA 7\.2\. 2 days left and linked work ENG-1 is blocked\./);
  r.set('cancelled');
  assert.equal((await r.run()).commented, true);
  assert.equal(r.comments.length, 2);
  assert.match(r.comments[1].text, /Linked work ENG-1 is cancelled\./);
  assert.doesNotMatch(r.comments[1].text, /DATE_AT_RISK/, 'already-announced finding not repeated');
  r.set('in-progress');
  assert.equal((await r.run()).commented, false, 'recovery is silent');
  r.set('blocked');
  assert.equal((await r.run()).commented, true, 'recurrence is announced again');
  assert.equal(r.comments.length, 3);
});

test('recheck: missing work facts judge, store and post nothing', async () => {
  const r = rig(); await r.seed({});
  r.fail('Jira search failed: HTTP 500');
  const out = await r.run();
  assert.equal(out.commented, false);
  assert.match(out.workFetchError, /HTTP 500/);
  assert.equal(r.comments.length, 0);
  assert.equal(await r.kv.get('rt:ENG-1:c1'), undefined);
});

test('recheck: failed comment rolls dedupe back so the next edit retries', async () => {
  const r = rig(); await r.seed({});
  await assert.rejects(r.run({ postComment: async () => { throw new Error('comment HTTP 403'); } }), /403/);
  assert.equal(await r.kv.get('rt:ENG-1:c1'), undefined);
  assert.equal((await r.run()).commented, true);
  assert.equal(r.comments.length, 1);
});

test('recheck: group-walled commitment is checked but never announced on the issue', async () => {
  const r = rig(); await r.seed({ visibilityGroupIds: ['legal'] });
  const out = await r.run();
  assert.equal(out.commented, false);
  assert.equal(r.comments.length, 0);
  assert.ok(await r.kv.get('drift:c1:DATE_BREACHED'), 'drift still refreshed');
});

test('recheck: one comment covers every commitment the issue links to', async () => {
  const r = rig(); await r.seed({});
  await r.seed({ id: 'c2', title: 'Audit export', source: { type: 'sow', ref: 'SOW 3.1' } });
  const out = await r.run();
  assert.equal(r.comments.length, 1);
  assert.equal(out.findings.length, 2);
  assert.match(r.comments[0].text, /MSA 7\.2/);
  assert.match(r.comments[0].text, /SOW 3\.1/);
});

test('scan: valueAtRisk headline respects the viewer wall', async () => {
  const r = rig(); await r.seed({});
  await r.seed({ id: 'c9', accountId: 'secret', contractValue: 900000, visibilityGroupIds: ['legal'] });
  const sys = await r.svc.scan({ workById: work('in-progress'), persist: false });
  assert.deepEqual(sys.valueAtRisk, { USD: 1380000 });
  const outsider = await r.svc.scan({ viewer: { accountId: 'nobody', groupIds: [] }, workById: work('in-progress'), persist: false });
  assert.deepEqual(outsider.valueAtRisk, { USD: 480000 }, 'walled value never reaches an outsider');
});

// --- real index.js against the fake Jira site -------------------------------
test('index.issueUpdated: edit -> one Jira comment with the clause, repeats silent; seed shows a total', async (t) => {
  const iso = (days) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
  const put = (name) => site.issues.set('ENG-7', { key: 'ENG-7', fields: { summary: 'x', status: { name, statusCategory: { key: 'indeterminate' } } } });
  put('In Progress');
  const made = await callAs('judge-1', 'createCommitment', { title: 'Acme SSO', accountId: 'acme', accountName: 'Acme', kind: 'deliverable',
    dueDate: iso(2), sourceType: 'contract', sourceRef: 'MSA 7.2', ownerAccountId: 'judge-1', linkedWorkKeys: 'ENG-7',
    contractValue: '480000', slaCreditPerBreach: '', currency: 'USD' });
  assert.equal(made.ok, true, JSON.stringify(made.errors));
  const posts = () => (site.comments.get('ENG-7') || []);

  await t.test('healthy edit and self-generated event are silent', async () => {
    assert.equal((await index.issueUpdated({ issue: { key: 'ENG-7' } })).commented, false);
    put('Blocked');
    assert.deepEqual(await index.issueUpdated({ issue: { key: 'ENG-7' }, selfGenerated: true }), { skipped: 'no issue key or self-generated' });
    assert.equal(posts().length, 0);
  });
  await t.test('transition to Blocked comments once, citing the clause', async () => {
    const out = await index.issueUpdated({ issue: { key: 'ENG-7' } });
    assert.equal(out.commented, true);
    assert.equal(posts().length, 1);
    const text = JSON.stringify(posts()[0].body);
    assert.match(text, /MSA 7\.2/);
    assert.match(text, /Promised 24 Dec in MSA 7\.2\. 1 day left and linked work ENG-7 is Blocked\./);
    await index.issueUpdated({ issue: { key: 'ENG-7' } });
    await index.issueUpdated({ issue: { key: 'ENG-7' } });
    assert.equal(posts().length, 1, 'repeated edits stay silent');
  });
  await t.test('unlicensed install is read-only', async () => {
    assert.deepEqual(await index.issueUpdated({ issue: { key: 'ENG-7' } }, { license: { active: false } }), { skipped: 'unlicensed' });
  });
  await t.test('ledger headline: live value at risk from the new commitment', async () => {
    const l = await callAs('judge-1', 'getLedger');
    assert.equal(l.valueAtRisk.USD, 480000);
    const card = l.drift.find((d) => d.rule === 'DATE_AT_RISK');
    assert.deepEqual(card.valueAtRisk, { amount: 480000, currency: 'USD', basis: 'contractValue' });
  });
  await t.test('demo seed shows a labelled total', async () => {
    const before = (await callAs('judge-1', 'getLedger')).valueAtRisk.USD;
    await callAs('judge-1', 'loadSeed');
    const l = await callAs('judge-1', 'getLedger');
    // 480000 SSO + 310000 QBR + 640000 Northwind renewal notice
    assert.equal(l.valueAtRisk.USD - before, 1430000);
    const demo = l.commitments.filter((c) => c.isDemo && c.contractValue);
    assert.ok(demo.length >= 4 && demo.every((c) => c.isDemo));
  });
});
