// Suggested approver through the REAL src/index.js resolver with the fake
// Forge SDK: Teamwork Graph hit, empty graph -> Jira REST fallback (labelled),
// permission error -> UNKNOWN (never a guess), plus the pure ranking rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mem, site, twg, twgCalls, index, callAs } from './fake-forge.js';
import { rankApprover, readGraph } from '../src/core/approver.js';
import { approverLine } from '../src/frontend/receipt-detail.js';

process.env.WORDBOUND_TWG_QUERY_KEY = 'test-query-key';
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const user = (accountId, displayName) => ({ accountId, displayName });
const graphUser = (id, name) => ({ accountId: id, name });
const commentAuthor = (id, name) => ({ id: `ari:cloud:identity::user/${id}`, name });
const DANA = user('lead-1', 'Dana Lead'), RUBY = user('rest-only', 'Ruby Rest'), RAE = user('rep-1', 'Rae Reporter');

function reset({ assignee = RUBY, lead = DANA } = {}) {
  mem._map.clear();
  site.issues.clear(); site.calls.length = 0; site.projectLeads.clear(); site.searchStatus = null;
  twg.respond = null; twgCalls.length = 0;
  for (const n of [1, 2, 3]) {
    site.issues.set(`CLSD-${n}`, { id: String(10000 + n), key: `CLSD-${n}`, fields: {
      summary: 'x', status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
      project: { key: 'CLSD' }, assignee, reporter: RAE } });
  }
  if (lead) site.projectLeads.set('CLSD', lead);
}
async function commitment(linkedWorkKeys = 'CLSD-1;CLSD-2;CLSD-3', extra = {}) {
  const r = await callAs('alice', 'createCommitment', { title: 'Closed beta SSO', accountId: 'acme', accountName: 'Acme',
    kind: 'deliverable', dueDate: '2026-01-02', sourceType: 'sow', sourceRef: 'SOW-1 §1', linkedWorkKeys, ...extra });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  return r.commitment.id;
}
const suggest = async (id, who = 'alice') => (await callAs(who, 'suggestApprovers', { commitmentIds: [id] }))[id];
const column = (key, ...data) => ({ key, value: { __typename: 'CypherQueryResultListNode', nodes: data.map((d, i) => ({ id: `n${i}`, data: d })) } });
const cypherBody = (assignees, reporters, comments) => ({ data: { customQuery: { edges: [{ node: { columns: [
  column('assignees', ...assignees), column('reporters', ...reporters), column('comments', ...comments)] } }] } } });
const graphAnswer = () => reply(200, cypherBody([graphUser('lead-1', 'Dana Lead')], [graphUser('rep-1', 'Rae Reporter')],
  [{ createdAt: new Date().toISOString(), author: commentAuthor('carol', 'Carol C') }]));

test('graph hit: graph people win, source is labelled, reason names the evidence', async () => {
  reset();
  twg.respond = graphAnswer;
  const s = await suggest(await commitment());
  assert.equal(s.status, 'SUGGESTED');
  assert.equal(s.source, 'teamwork-graph');
  assert.deepEqual(s.approver, { accountId: 'lead-1', name: 'Dana Lead' });
  assert.equal(s.reason, 'project lead of CLSD, assignee of 3 linked issues');
  assert.equal(s.note, null);
  assert.equal(twgCalls.length, 3);
  assert.deepEqual(twgCalls.map((c) => c.variables.queryParams.itemAri).sort(),
    [1, 2, 3].map((n) => `ari:cloud:jira:site-1:issue/${10000 + n}`));
  assert.ok(twgCalls.every((c) => /^[a-z0-9]{3,}_[A-Za-z0-9]{4,}$/.test(c.operationName) && c.variables.queryKey === 'test-query-key'
    && /customQuery\(queryKey/.test(c.query) && !/cypherQuery\(/.test(c.query)), 'persisted customQuery, never raw Cypher');
});

test('graph empty: falls back to Jira REST and labels it', async () => {
  reset({ assignee: DANA });
  const s = await suggest(await commitment());
  assert.equal(twgCalls.length, 3, 'the graph was asked first');
  assert.equal(s.status, 'SUGGESTED');
  assert.equal(s.source, 'jira-rest');
  assert.equal(s.approver.accountId, 'lead-1');
  assert.equal(s.reason, 'project lead of CLSD, assignee of 3 linked issues');
  assert.match(s.note, /Teamwork Graph returned no people.*used Jira REST/);
});

test('graph answers 5xx or a schema error: Jira REST fallback names the failure', async () => {
  const restricted = { errors: [{ message: 'The cypherQuery field is restricted and not available to this client.' }], data: { customQuery: null } };
  for (const bad of [() => reply(500, {}), () => reply(200, { errors: [{ message: 'Cannot query field "customQuery"' }] }), () => reply(200, restricted)]) {
    reset({ assignee: DANA });
    twg.respond = bad;
    const s = await suggest(await commitment());
    assert.equal(s.source, 'jira-rest');
    assert.match(s.note, /Teamwork Graph unavailable/);
  }
});

test('graph permission error: UNKNOWN, no fallback guess', async () => {
  const denials = [
    () => reply(403, { errors: [{ message: 'forbidden' }] }),
    () => reply(200, { errors: [{ message: 'denied', extensions: { classification: 'FORBIDDEN' } }] }),
    () => { throw Object.assign(new Error('needs auth'), { name: 'NEEDS_AUTHENTICATION_ERR', status: 401 }); },
  ];
  for (const deny of denials) {
    reset({ assignee: DANA });
    twg.respond = deny;
    const s = await suggest(await commitment());
    assert.equal(s.status, 'UNKNOWN');
    assert.equal(s.approver, null);
    assert.equal(s.source, null);
    assert.match(s.reason, /Teamwork Graph refused the read/);
  }
});

test('Jira permission error: UNKNOWN', async () => {
  reset();
  const id = await commitment();
  site.searchStatus = 403;
  const s = await suggest(id);
  assert.equal(s.status, 'UNKNOWN');
  assert.match(s.reason, /permission denied/);
  assert.equal(twgCalls.length, 0);
});

test('no registered query: graph skipped, Jira REST used, said so', async () => {
  reset({ assignee: DANA });
  const id = await commitment();
  const key = process.env.WORDBOUND_TWG_QUERY_KEY;
  delete process.env.WORDBOUND_TWG_QUERY_KEY;
  try {
    const s = await suggest(id);
    assert.equal(s.source, 'jira-rest');
    assert.match(s.note, /not queried/);
    assert.equal(twgCalls.length, 0);
  } finally { process.env.WORDBOUND_TWG_QUERY_KEY = key; }
});

test('no site context: graph skipped, Jira REST used, said so', async () => {
  reset({ assignee: DANA });
  const id = await commitment();
  const out = await index.resolver({ call: { functionKey: 'suggestApprovers', payload: { commitmentIds: [id] } }, context: { extension: {} } },
    { principal: { accountId: 'alice' } });
  assert.equal(out[id].source, 'jira-rest');
  assert.match(out[id].note, /not queried/);
  assert.equal(twgCalls.length, 0);
});

test('hidden or missing commitment: same answer, no Jira or graph call', async () => {
  reset();
  const walled = await commitment('CLSD-1', { visibilityGroupIds: ['g-legal'] });
  site.groups.set('alice', [{ groupId: 'g-legal', name: 'legal' }]);
  assert.equal((await suggest(walled, 'alice')).status, 'SUGGESTED', 'control: a member of the wall gets a suggestion');
  site.calls.length = 0; twgCalls.length = 0;
  const hidden = await suggest(walled, 'bob');
  const missing = await suggest('c_nope404', 'bob');
  assert.deepEqual(hidden, missing);
  assert.equal(hidden.reason, 'not found or no access');
  assert.equal(site.calls.filter((c) => c.url.includes('search') || c.url.includes('project/')).length, 0);
  assert.equal(twgCalls.length, 0);
});

test('no linked work or unreadable issues: UNKNOWN with the reason', async () => {
  reset();
  assert.match((await suggest(await commitment(''))).reason, /No Jira work is linked/);
  assert.match((await suggest(await commitment('NOPE-9'))).reason, /None of the linked Jira issues is visible/);
});

test('ranking: project lead outweighs one reporter, assignee count adds up, ties are stable', () => {
  const p = (accountId, role, scope) => ({ accountId, name: accountId, role, scope });
  assert.equal(rankApprover([p('a', 'reporter', 'X-1'), p('b', 'project-lead', 'X')]).accountId, 'b');
  assert.equal(rankApprover([p('b', 'project-lead', 'X'), p('a', 'assignee', 'X-1'), p('a', 'assignee', 'X-2')]).accountId, 'a');
  assert.equal(rankApprover([p('z', 'assignee', 'X-1'), p('m', 'assignee', 'X-2')]).accountId, 'm');
  assert.equal(rankApprover([p('a', 'contributor', 'X-1'), p('a', 'contributor', 'X-1')]).reason, 'commented on 1 linked issue in the last 30 days');
  assert.equal(rankApprover([]), null);
});

test('readGraph: missing scope is empty rows, not an error', () => {
  assert.deepEqual(readGraph({ body: cypherBody([], [], []) }), { people: [] });
  const old = { createdAt: '2026-01-01T00:00:00Z', author: commentAuthor('old', 'Old') };
  const fresh = { createdAt: '2026-02-01T00:00:00Z', author: commentAuthor('new', 'New') };
  const body = cypherBody([], [], [old, fresh]);
  assert.deepEqual(readGraph({ body, now: Date.parse('2026-02-10T00:00:00Z') }).people.map((p) => p.accountId), ['new'], 'comments older than 30 days are dropped');
  assert.equal(readGraph({ status: 403 }).denied, 'HTTP 403');
});

test('approverLine: every state renders text, source always named', () => {
  assert.match(approverLine(undefined), /Looking up/);
  assert.match(approverLine({ status: 'UNKNOWN', reason: 'None visible' }), /No approver suggested yet.*None visible/);
  const line = approverLine({ status: 'SUGGESTED', source: 'jira-rest', approver: { accountId: 'x', name: 'Ruby Rest' }, reason: 'assignee of 2 linked issues', note: 'used Jira REST' });
  assert.match(line, /Ruby Rest.*assignee of 2 linked issues.*Jira REST/);
  assert.match(approverLine({ status: 'SUGGESTED', source: 'teamwork-graph', approver: { accountId: 'x', name: null }, reason: 'r' }), /x.*Teamwork Graph/);
});
