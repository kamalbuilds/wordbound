// Approver suggestion for a drift finding: who is connected to the linked work.
// Pure JS. index.js makes the Teamwork Graph and Jira REST calls; this file
// builds the graph query, reads its answer and ranks people. A suggestion is
// advice only: it never touches a proposal, its frozen payload or a receipt.
//
// Graph read API: api.asUser().requestTeamworkGraph(query, variables) runs a
// persisted Cypher query (registered once for this app, see GRAPH_CYPHER)
// through the Teamwork Graph GraphQL field customQuery. Apps are refused raw
// Cypher text at request time. A scope the admin has not granted is not an
// error: the rows are silently omitted, so an empty answer falls back to Jira
// REST and says so. No documented graph field names a project lead, so the
// lead always comes from Jira REST.

export const MAX_COMMITMENTS = 20;
export const MAX_KEYS = 3; // linked issues read per obligation
export const COMMENT_WINDOW_DAYS = 30;
export const GRAPH_OPERATION = 'wordbound_approverPeople';
export const GRAPH_QUERY = `query wordbound_approverPeople($queryKey: String!, $queryParams: CypherRequestParams) {
  customQuery(queryKey: $queryKey, queryParams: $queryParams, first: 25) {
    edges { node { columns { key value { __typename
      ... on CypherQueryResultListNode { nodes { id data { __typename
        ... on AtlassianUser { accountId name }
        ... on JiraWorkItemComment { createdAt author { id name } }
      } } }
    } } } }
  }
}`;
// Registered with paramsSchema [{ name: 'itemAri', type: 'ARI', required: true }].
export const GRAPH_CYPHER = `MATCH (item:JiraWorkItem {ari: $itemAri})
OPTIONAL MATCH (item)<-[:atlassian_user_assigned_jira_work_item]-(a:AtlassianUser)
OPTIONAL MATCH (item)<-[:atlassian_user_created_jira_work_item]-(r:AtlassianUser)
OPTIONAL MATCH (item)-[:jira_work_item_has_jira_work_item_comment]->(c:JiraWorkItemComment)
RETURN collect(distinct a) AS assignees, collect(distinct r) AS reporters, collect(distinct c) AS comments`;

export const issueAri = (cloudId, issueId) => `ari:cloud:jira:${cloudId}:issue/${issueId}`;

const DENIED = /forbidden|unauthori[sz]ed|permission|access.denied|not.(permitted|allowed)|NEEDS_AUTHENTICATION/i;
const WEIGHT = { 'project-lead': 4, assignee: 3, reporter: 1, contributor: 1 };
const unknown = (reason) => ({ status: 'UNKNOWN', source: null, approver: null, reason, note: null });

/**
 * One graph answer for one issue -> { people } | { denied } | { failed }.
 * HTTP 401/403, a thrown platform auth error or a GraphQL permission error is
 * denied. Any other failure is failed (the caller falls back to Jira REST).
 */
export function readGraph({ status = 200, body = null, error = null, now = Date.now() }) {
  if (error) {
    return error.status === 401 || error.status === 403 || DENIED.test(`${error.name} ${error.message}`)
      ? { denied: error.message || String(error.status) } : { failed: error.message || 'request failed' };
  }
  const errors = body?.errors || [];
  const edges = body?.data?.customQuery?.edges || [];
  const denied = errors.find((e) => DENIED.test(`${e?.message} ${JSON.stringify(e?.extensions || {})}`));
  if (status === 401 || status === 403 || denied) return { denied: denied?.message || `HTTP ${status}` };
  if (status >= 400 || (errors.length && !edges.length)) return { failed: errors[0]?.message || `HTTP ${status}` };
  const people = [];
  // The comment author is a plain User (id is the identity ARI); AtlassianUser nodes carry accountId.
  const add = (u, role) => {
    const accountId = u?.accountId || /user\/(.+)$/.exec(u?.id || '')?.[1];
    if (accountId) people.push({ accountId, name: u.name || null, role });
  };
  const cols = Object.fromEntries((edges[0]?.node?.columns || [])
    .map((c) => [c.key, (c.value?.nodes || []).map((n) => n.data).filter(Boolean)]));
  const since = now - COMMENT_WINDOW_DAYS * 86400000;
  for (const u of cols.assignees || []) add(u, 'assignee');
  for (const u of cols.reporters || []) add(u, 'reporter');
  for (const c of cols.comments || []) if (Date.parse(c.createdAt) >= since) add(c.author, 'contributor');
  return { people };
}

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const PHRASE = {
  'project-lead': (s) => `project lead of ${[...s].join(', ')}`,
  assignee: (s) => `assignee of ${plural(s.size, 'linked issue')}`,
  reporter: (s) => `reporter of ${plural(s.size, 'linked issue')}`,
  contributor: (s) => `commented on ${plural(s.size, 'linked issue')} in the last 30 days`,
};

/**
 * people: [{ accountId, name, role, scope }] where scope is the issue key (or
 * project key for a lead). Each person scores once per role and scope; the
 * highest score wins, ties go to the lower account id so reruns agree.
 */
export function rankApprover(people) {
  const byPerson = new Map();
  for (const p of people) {
    if (!p.accountId) continue;
    const row = byPerson.get(p.accountId) || { accountId: p.accountId, name: null, roles: {} };
    row.name ||= p.name;
    (row.roles[p.role] ||= new Set()).add(p.scope);
    byPerson.set(p.accountId, row);
  }
  const scored = [...byPerson.values()].map((r) => ({
    ...r,
    score: Object.entries(r.roles).reduce((n, [role, s]) => n + WEIGHT[role] * s.size, 0),
  })).sort((a, b) => b.score - a.score || a.accountId.localeCompare(b.accountId));
  const top = scored[0];
  if (!top) return null;
  const reason = Object.keys(PHRASE).filter((role) => top.roles[role]).map((role) => PHRASE[role](top.roles[role])).join(', ');
  return { accountId: top.accountId, name: top.name, reason };
}

/**
 * keys: the obligation's linked issue keys (already capped).
 * issues: Map key -> { assignee, reporter, projectKey } read via Jira REST.
 * leads: Map projectKey -> { accountId, name } | null (Jira REST).
 * graph: Map key -> readGraph() result, empty when the graph was not queried.
 */
export function suggestApprover({ keys, issues, leads, graph }) {
  if (!keys.length) return unknown('No Jira work is linked to this obligation, so Wordbound cannot tell who delivers it.');
  const found = keys.filter((k) => issues.has(k));
  if (!found.length) return unknown('None of the linked Jira issues is visible to you on this site.');
  const answers = found.map((k) => [k, graph.get(k)]).filter(([, a]) => a);
  const denied = answers.find(([, a]) => a.denied);
  if (denied) {
    return unknown(`Teamwork Graph refused the read (${denied[1].denied}). Ask a site admin to grant the read:graph scopes to Wordbound; nothing is guessed meanwhile.`);
  }
  const lead = [...new Set(found.map((k) => issues.get(k).projectKey))]
    .flatMap((p) => (leads.get(p) ? [{ ...leads.get(p), role: 'project-lead', scope: p }] : []));
  const fromGraph = answers.flatMap(([k, a]) => (a.people || []).map((p) => ({ ...p, scope: k })));
  const failed = answers.find(([, a]) => a.failed);
  let source = 'teamwork-graph', people = [...fromGraph, ...lead], note = null;
  if (!fromGraph.length) {
    source = 'jira-rest';
    people = [...found.flatMap((k) => ['assignee', 'reporter']
      .filter((role) => issues.get(k)[role]).map((role) => ({ ...issues.get(k)[role], role, scope: k }))), ...lead];
    note = failed ? `Teamwork Graph unavailable (${failed[1].failed}); used Jira REST.`
      : answers.length ? 'Teamwork Graph returned no people for the linked issues (rows are omitted until an admin grants the read:graph scopes); used Jira REST.'
        : 'Teamwork Graph was not queried (no site context or no registered query); used Jira REST.';
  }
  const pick = rankApprover(people);
  return pick
    ? { status: 'SUGGESTED', source, approver: { accountId: pick.accountId, name: pick.name }, reason: pick.reason, note }
    : unknown('The linked issues have no assignee, reporter or project lead to suggest.');
}
