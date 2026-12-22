// Shared fake Forge SDK boundary for tests that drive the REAL src/index.js.
// @forge/kvs is backed by createMemoryKv(), @forge/api answers Jira REST
// like a site, @forge/teamwork-graph records setObjects. service.js, the
// drift engine and @forge/resolver run unmodified.
// Needs: node --test --experimental-test-module-mocks (see package.json).
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryKv } from '../src/core/service.js';

export const mem = createMemoryKv();
const kvs = {
  get: (k) => mem.get(k),
  // keyPolicy FAIL_IF_EXISTS is check-and-set with no await in between,
  // so it is atomic like the real KVS create-if-absent.
  set(k, v, o) {
    if (o?.keyPolicy === 'FAIL_IF_EXISTS' && mem._map.has(k)) return Promise.reject(new Error(`key ${k} already exists`));
    return mem.set(k, v);
  },
  delete: (k) => mem.delete(k),
  query() {
    let prefix = '', lim = 10, from = 0;
    const q = {
      where(field, cond) { assert.equal(field, 'key'); prefix = cond.beginsWith; return q; },
      limit(n) { lim = n; return q; },
      cursor(c) { from = Number(c); return q; },
      async getMany() {
        const all = (await mem.queryPrefix(prefix)).sort((a, b) => a.key.localeCompare(b.key));
        const next = from + lim;
        return { results: all.slice(from, next), nextCursor: next < all.length ? String(next) : undefined };
      },
    };
    return q;
  },
};
const WhereConditions = { beginsWith: (beginsWith) => ({ beginsWith }) };

// Fake Jira site. projects: keys that exist; issues: key -> REST issue;
// groups: accountId -> [{ groupId, name }] for /rest/api/3/user/groups.
// created/comments record writes; beforeWrite/afterWrite inject delay or
// faults around a Jira mutation (afterWrite runs once the write is committed).
// searchStatus: when set, /search/jql answers with that HTTP status (403, 404, 500).
// issueTypes: project key -> [{ id, name, subtask }] for createmeta (unset = [Task]).
// noComment: issue keys that exist but the caller may not comment on.
// An issue exists when it is in issues or was created; comments on others are 404.
// writable: project keys the caller may create issues in (null = every project),
// answered by /rest/api/3/project/search?action=create, ordered by key.
// attachments: id -> { issueKey, filename, text, size? } for GET issue?fields=attachment
// and GET attachment/content/{id}?redirect=false.
// projectLeads: project key -> { accountId, displayName } for /rest/api/3/project/{key}.
// baseUrl: answered by GET /rest/api/3/serverInfo (null = the call fails with 503).
export const site = { baseUrl: 'https://wordbound-test.atlassian.net', attachments: new Map(), projectLeads: new Map(), projects: new Set(['DEMO', 'ENG']), writable: null, issues: new Map(), calls: [], groups: new Map(), searchStatus: null,
  created: [], comments: new Map(), beforeWrite: null, afterWrite: null, issueTypes: new Map(), noComment: new Set() };
const TASK = { id: '10001', name: 'Task', subtask: false };
const typesOf = (p) => site.issueTypes.get(p) || [TASK];
const exists = (k) => site.issues.has(k) || site.created.some((i) => i.key === k);
const DONE = { name: 'Done', statusCategory: { key: 'done' } };
// A created issue as Jira REST returns it: fields echo the create body, status starts To Do.
const rest = (i) => ({ key: i.key, fields: { ...i.fields, labels: i.labels, issuetype: { name: i.type }, status: i.status || { name: 'To Do', statusCategory: { key: 'new' } }, assignee: null } });
const lookup = (k) => site.created.find((i) => i.key === k) || (site.issues.has(k) ? { fields: site.issues.get(k).fields } : null);
export const jiraWrites = () => site.calls.filter((c) => c.method === 'POST' && c.url !== '/rest/api/3/search/jql');
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
async function requestJira(r, opts = {}) {
  const url = r.value, method = opts.method || 'GET';
  site.calls.push({ method, url });
  if (url === '/rest/api/3/serverInfo') return site.baseUrl ? json(200, { baseUrl: site.baseUrl }) : json(503, {});
  if (url.startsWith('/rest/api/3/user/groups')) {
    return json(200, site.groups.get(new URLSearchParams(url.split('?')[1]).get('accountId')) || []);
  }
  if (url === '/rest/api/3/search/jql') {
    if (site.searchStatus) return json(site.searchStatus, {});
    const wanted = /labels (?:=|in) (\(.*?\)|"[^"]+")/.exec(JSON.parse(opts.body).jql)?.[1];
    if (wanted) {
      const labels = [...wanted.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
      return json(200, { issues: site.created.filter((i) => i.labels.some((l) => labels.includes(l))).map(rest) });
    }
    const keys = [...JSON.parse(opts.body).jql.matchAll(/"([A-Z][A-Z0-9_]*-\d+)"/g)].map((m) => m[1]);
    return json(200, { issues: keys.filter(exists).map((k) => site.issues.get(k) || rest(site.created.find((i) => i.key === k))) });
  }
  if (url.startsWith('/rest/api/3/project/search')) {
    const q = new URLSearchParams(url.split('?')[1]);
    assert.equal(q.get('action'), 'create');
    const values = [...site.projects].filter((k) => (!site.writable || site.writable.has(k)) && (!q.get('keys') || q.get('keys') === k))
      .sort().slice(0, Number(q.get('maxResults') || 50)).map((key) => ({ key }));
    return json(200, { values, isLast: true });
  }
  if (url.startsWith('/rest/api/3/mypermissions')) {
    const q = new URLSearchParams(url.split('?')[1]);
    assert.equal(q.get('permissions'), 'ADD_COMMENTS');
    const k = q.get('issueKey');
    // ponytail: real Jira's status for an unknown issueKey is not verified offline; any non-2xx is treated alike.
    if (!exists(k)) return json(404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'] });
    return json(200, { permissions: { ADD_COMMENTS: { key: 'ADD_COMMENTS', havePermission: !site.noComment.has(k) } } });
  }
  const projectKey = /^\/rest\/api\/3\/project\/([A-Z0-9_]+)$/.exec(url)?.[1];
  if (projectKey) {
    const lead = site.projectLeads.get(projectKey);
    return lead ? json(200, { key: projectKey, lead }) : json(404, {});
  }
  const metaKey = /^\/rest\/api\/3\/issue\/createmeta\/([A-Z0-9_]+)\/issuetypes/.exec(url)?.[1];
  if (metaKey) {
    if (!site.projects.has(metaKey)) return json(404, {});
    return json(200, { issueTypes: typesOf(metaKey), maxResults: 50, startAt: 0, total: typesOf(metaKey).length });
  }
  const attachKey = /^\/rest\/api\/3\/issue\/([A-Z0-9_]+-\d+)\?fields=attachment$/.exec(url)?.[1];
  if (attachKey) {
    if (!exists(attachKey)) return json(404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'] });
    return json(200, { key: attachKey, fields: { attachment: [...site.attachments]
      .filter(([, a]) => a.issueKey === attachKey)
      .map(([id, a]) => ({ id, filename: a.filename, size: a.size ?? Buffer.byteLength(a.text) })) } });
  }
  const contentId = /^\/rest\/api\/3\/attachment\/content\/(\d+)\?redirect=false$/.exec(url)?.[1];
  if (contentId) {
    const a = site.attachments.get(contentId);
    return a ? new Response(a.text, { status: 200 }) : json(404, {});
  }
  const commentKey = /^\/rest\/api\/3\/issue\/([A-Z0-9_]+-\d+)\/comment(\?|$)/.exec(url)?.[1];
  if (commentKey && !exists(commentKey)) return json(404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'] });
  if (commentKey && method === 'GET') return json(200, { comments: site.comments.get(commentKey) || [] });
  const issueKey = /^\/rest\/api\/3\/issue\/([A-Z0-9_]+-\d+)\?/.exec(url)?.[1];
  if (issueKey && method === 'GET') {
    const made = site.created.find((i) => i.key === issueKey);
    return site.issues.has(issueKey) ? json(200, site.issues.get(issueKey)) : made ? json(200, rest(made)) : json(404, {});
  }
  const bare = /^\/rest\/api\/3\/issue\/([A-Z0-9_]+-\d+)$/.exec(url)?.[1];
  if (bare && method === 'PUT') {
    const t = lookup(bare);
    if (!t) return json(404, {});
    Object.assign(t.fields, JSON.parse(opts.body).fields);
    return new Response(null, { status: 204 });
  }
  const moveKey = /^\/rest\/api\/3\/issue\/([A-Z0-9_]+-\d+)\/transitions$/.exec(url)?.[1];
  if (moveKey && method === 'GET') return exists(moveKey) ? json(200, { transitions: [{ id: '31', to: DONE }] }) : json(404, {});
  if (method !== 'POST') return json(404, {});
  if (site.beforeWrite) { const r = await site.beforeWrite({ method, url }); if (r) return r; }
  let res = json(404, {});
  if (url === '/rest/api/3/issue') {
    const { fields } = JSON.parse(opts.body);
    const p = fields.project.key;
    // ponytail: Jira's exact 400 body for an unknown project is not verified offline; only the status matters here.
    if (!site.projects.has(p)) return json(400, { errors: { project: 'valid project is required' } });
    const type = typesOf(p).find((t) => t.id === fields.issuetype?.id || t.name === fields.issuetype?.name);
    if (!type) return json(400, { errors: { issuetype: 'Specify a valid issue type' } });
    // Demo-labelled issues get distinct keys; any other create keeps -900 (the approved recovery task).
    const key = (fields.labels || []).some((l) => l.startsWith('wordbound-demo-')) ? `${p}-${910 + site.created.length}` : `${p}-900`;
    site.created.push({ key, labels: fields.labels || [], fields, type: type.name });
    res = json(201, { key });
  } else if (moveKey) {
    const made = site.created.find((i) => i.key === moveKey);
    if (made) made.status = DONE;
    res = new Response(null, { status: 204 });
  } else if (commentKey) {
    if (site.noComment.has(commentKey)) return json(403, {});
    if (!site.comments.has(commentKey)) site.comments.set(commentKey, []);
    site.comments.get(commentKey).push({ id: String(site.comments.get(commentKey).length + 1), body: JSON.parse(opts.body).body });
    res = json(201, { id: '1' });
  }
  if (site.afterWrite) await site.afterWrite({ method, url });
  return res;
}
const route = (s, ...v) => ({ value: s.reduce((a, p, i) => a + p + (i < v.length ? encodeURIComponent(v[i]) : ''), '') });
// Teamwork Graph read: twg.respond(query, variables) returns a Response, or
// throws like the Forge proxy does. Default answers 200 with no rows, which is
// what the real API returns when no scope has been granted.
export const twgCalls = [];
export const twg = { respond: null };
const emptyGraph = () => json(200, { data: { customQuery: { edges: [] } } });
async function requestTeamworkGraph(query, variables, operationName) {
  twgCalls.push({ query, variables, operationName });
  return (twg.respond || emptyGraph)(query, variables);
}
const api = { asUser: () => ({ requestJira, requestTeamworkGraph }), asApp: () => ({ requestJira }) };
export const graphCalls = [], graphDeletes = [];
// Stands in for the real setObjects: success:true with accepted[] and rejected[],
// rejecting an object the way Atlassian does when a required field is missing
// (required list copied from the Teamwork Graph Document docs, not from src/).
// fail: when set, setObjects answers { success: false, error: fail }.
// rejectId: an object id Atlassian refuses for a reason the schema check cannot see.
export const graphFake = { fail: null, rejectId: null };
const blank = (v) => typeof v !== 'string' || !v.trim();
const missing = (o) => o.id === graphFake.rejectId ? ['forced'] : [
  ...['schemaVersion', 'id', 'displayName', 'url', 'createdAt', 'lastUpdatedAt'].filter((k) => blank(o[k])),
  ...(Number.isInteger(o.updateSequenceNumber) ? [] : ['updateSequenceNumber']),
  ...(o.permissions?.[0]?.accessControls?.[0]?.principals?.length ? [] : ['permissions']),
  ...(blank(o['atlassian:document']?.type?.category) ? ['atlassian:document.type.category'] : []),
  ...(blank(o['atlassian:document']?.type?.mimeType) ? ['atlassian:document.type.mimeType'] : []),
  ...(blank(o['atlassian:document']?.content?.text) ? ['atlassian:document.content.text'] : []),
];
const graph = {
  async setObjects(req) {
    graphCalls.push(req);
    if (graphFake.fail) return { success: false, error: graphFake.fail };
    const bad = req.objects.map((o) => [o, missing(o)]).filter(([, m]) => m.length);
    const ref = (o) => ({ entityType: 'atlassian:document', entityId: { id: o.id } });
    return { success: true, results: {
      accepted: req.objects.filter((o) => !bad.some(([b]) => b === o)).map(ref),
      rejected: bad.map(([o, m]) => ({ key: ref(o), errors: m.map((key) => ({ key, message: `${key} is required` })) })),
    } };
  },
  async deleteObjectsByExternalId(req) { graphDeletes.push(req); return { success: true }; },
};

mock.module('@forge/kvs', { namedExports: { kvs, WhereConditions } });
const ari = (appId, environmentId) => ({ appAri: { appId }, environmentAri: { environmentId } });
const getAppContext = () => ari('11111111-app', '22222222-env');
mock.module('@forge/api', { defaultExport: api, namedExports: { route, getAppContext } });
mock.module('@forge/teamwork-graph', { namedExports: { graph } });
export const index = await import('../src/index.js');

// Invoke a UI resolver as accountId (null = no principal, i.e. anonymous).
export const callAs = (accountId, functionKey, payload) => index.resolver(
  { call: { functionKey, payload }, context: { extension: {}, cloudId: 'site-1' } },
  accountId ? { principal: { accountId } } : {},
);
