// Teamwork Graph sync through the REAL src/index.js. The fake SDK rejects an
// object the way Atlassian does (success:true with rejected[]) when a required
// field such as url is missing, so a regression to url-less objects fails here.
// Needs: node --test --experimental-test-module-mocks (see package.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mem, site, graphCalls, graphDeletes, graphFake, index, callAs } from './fake-forge.js';

const USER = 'user-1';
const APP = 'https://wordbound-test.atlassian.net/jira/apps/11111111-app/22222222-env';
const sent = () => graphCalls.flatMap((c) => c.objects);
const reset = () => {
  mem._map.clear(); graphCalls.length = 0; graphDeletes.length = 0;
  graphFake.fail = null; graphFake.rejectId = null; site.baseUrl = 'https://wordbound-test.atlassian.net';
};
const mk = (title) => ({ title, accountId: 'acme', accountName: 'Acme', kind: 'deliverable', dueDate: '2027-03-01',
  sourceType: 'sow', sourceRef: 'SOW-1 §2', linkedWorkKeys: '' });

test('connection, create, demo load, purge and the manual button keep the graph in step', async (t) => {
  reset();
  const log = t.mock.method(console, 'log', () => {});
  assert.equal((await callAs(USER, 'loadSeed')).ok, true);
  assert.equal(graphCalls.length, 0, 'no connection yet: nothing to send');
  assert.deepEqual([(await callAs(USER, 'syncGraph')).ok, (await callAs(USER, 'syncGraph')).noConnection], [false, true]);

  const conn = await index.onConnectionChange({ body: { action: 'CREATED', connectionId: 'conn-s' } }, {});
  assert.equal(conn.success, true, JSON.stringify(conn));
  const first = sent();
  assert.ok(first.length >= 5);
  for (const o of first) {
    assert.match(o.url, new RegExp(`^${APP}/commitment/`), 'deep link to the app global page');
    assert.ok(o.description && o.createdAt && o.lastUpdatedAt && o['atlassian:document'].type.mimeType);
  }
  let status = (await callAs(USER, 'getLedger')).connector;
  assert.deepEqual([status.ingested, status.rejectedCount], [first.length, 0]);
  assert.ok(log.mock.calls.some((c) => String(c.arguments[0]).includes(`${first.length} accepted, 0 rejected`)), 'accepted count is logged');

  // create: one new object, upserted with a sequence number that grew
  const made = await callAs(USER, 'createCommitment', mk('Own promise'));
  assert.equal(made.ok, true, JSON.stringify(made.errors));
  const mine = graphCalls.at(-1).objects.find((o) => o.id === `wordbound-commitment-${made.commitment.id}`);
  assert.ok(mine, 'new commitment ingested without any connection event');
  assert.match(mine.url, new RegExp(`/commitment/${made.commitment.id}$`));

  // purge demo: their objects are deleted, the real one stays
  const demoIds = first.map((o) => o.id);
  assert.equal((await callAs(USER, 'purgeSeed')).ok, true);
  const removed = graphDeletes.at(-1);
  assert.equal(removed.objectType, 'atlassian:document');
  assert.deepEqual([...removed.externalIds].sort(), [...demoIds].sort());
  status = (await callAs(USER, 'getLedger')).connector;
  assert.equal(status.deleted, demoIds.length);

  // manual button
  const before = graphCalls.length;
  const manual = await callAs(USER, 'syncGraph');
  assert.deepEqual([manual.ok, manual.accepted, manual.rejected, manual.deleted], [true, 1, [], 0]);
  assert.equal(graphCalls.length, before + 1);

  // dry-run import and an unlicensed install do not sync
  const calls = graphCalls.length;
  await callAs(USER, 'importCommitments', { text: 'title,accountId\nX,acme', dryRun: true });
  const off = await index.resolver({ call: { functionKey: 'syncGraph', payload: {} }, context: { cloudId: 's', extension: {} } }, { principal: { accountId: USER }, license: { active: false } });
  assert.deepEqual([off.ok, off.unlicensed, graphCalls.length], [false, true, calls]);
});

test('rejected objects and SDK failures reach the caller, the status and forge logs', async (t) => {
  reset();
  const log = t.mock.method(console, 'log', () => {});
  const a = await callAs(USER, 'createCommitment', mk('Alpha'));
  const b = await callAs(USER, 'createCommitment', mk('Beta'));
  await index.onConnectionChange({ body: { action: 'CREATED', connectionId: 'conn-r' } }, {});
  graphFake.rejectId = `wordbound-commitment-${b.commitment.id}`;
  const r = await callAs(USER, 'syncGraph');
  assert.deepEqual([r.ok, r.accepted, r.rejected.length], [false, 1, 1]);
  assert.deepEqual(r.rejected[0], { id: graphFake.rejectId, reasons: ['forced: forced is required'] });
  assert.match(r.errors[0], /1 accepted, 1 rejected.*First rejection .*forced is required/);
  const status = (await callAs(USER, 'getLedger')).connector;
  assert.deepEqual([status.ingested, status.rejectedCount], [1, 1]);
  assert.ok(log.mock.calls.some((c) => String(c.arguments[0]).includes(`rejected ${graphFake.rejectId}: forced`)));

  graphFake.rejectId = null; graphFake.fail = 'HTTP 403 Forbidden';
  const f = await callAs(USER, 'syncGraph');
  assert.equal(f.ok, false);
  assert.match(f.errors[0], /HTTP 403 Forbidden/);
  assert.equal((await callAs(USER, 'getLedger')).connector.syncError, 'HTTP 403 Forbidden');
  const hook = await index.onConnectionChange({ body: { action: 'UPDATED', connectionId: 'conn-r' } }, {});
  assert.equal(hook.success, false);
  assert.equal(a.ok, true);
});

test('site url: stored from the resolver context, Jira serverInfo otherwise, and never guessed', async (t) => {
  reset();
  t.mock.method(console, 'log', () => {});
  await callAs(USER, 'createCommitment', mk('Gamma'));
  // No url from Jira and none stored: nothing is sent, nothing deleted.
  site.baseUrl = null;
  const none = await index.onConnectionChange({ body: { action: 'CREATED', connectionId: 'conn-u' } }, {});
  assert.equal(none.success, false);
  assert.match(none.message, /site URL unavailable/);
  assert.deepEqual([graphCalls.length, graphDeletes.length], [0, 0]);

  // The resolver context carries siteUrl: used (slash trimmed) and remembered.
  const viaCtx = await index.resolver({ call: { functionKey: 'syncGraph', payload: {} },
    context: { siteUrl: 'https://ctx-site.atlassian.net/', cloudId: 's', extension: {} } }, { principal: { accountId: USER } });
  assert.equal(viaCtx.ok, true, JSON.stringify(viaCtx));
  assert.ok(sent().every((o) => o.url.startsWith('https://ctx-site.atlassian.net/jira/apps/11111111-app/22222222-env/commitment/')));
  // Later, a connection event has no context and Jira is down: the stored value serves.
  const later = await index.onConnectionChange({ body: { action: 'UPDATED', connectionId: 'conn-u' } }, {});
  assert.equal(later.success, true, JSON.stringify(later));
  assert.ok(graphCalls.at(-1).objects.every((o) => o.url.startsWith('https://ctx-site.atlassian.net/')));
});
