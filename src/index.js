// Wordbound Forge backend: NOT deployed (placeholder app id in manifest).
// Handlers referenced by manifest.yml (index.<fn>). All domain logic lives
// in src/core/service.js (unit-tested offline); this file only adapts
// Forge surfaces: UI resolvers, Rovo action/MCP tools, graph:connector,
// scheduledTrigger, Jira REST, and Teamwork Graph setObjects.
//
// Invariants:
// - Drift verdicts are deterministic (src/drift/engine.js). No LLM decides.
// - No handler changes Jira work except the approval executor, reached only via
//   decideProposal after human approval of a frozen, hash-bound payload. The
//   one other write is issueUpdated's deduped drift comment: it announces a
//   deterministic finding on the issue and changes nothing else.
// - No external egress: Jira REST + Forge KVS + Teamwork Graph only
//   (Runs on Atlassian eligible). Connector ingest is metadata-only.
import ResolverModule from '@forge/resolver';
import api, { route, getAppContext } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import { createService } from './core/service.js';
import { adf, jqlForKeys, mapIssue, planExecution, validIssueKeys } from './core/jira.js';
import { syncObjects } from './core/graph.js';
import { CONTRACT_FILE, MAX_CONTRACT_CHARS } from './core/contract.js';
import { SAMPLE_ACCOUNT, SAMPLE_CONTRACT, SAMPLE_LABEL } from './core/sample-contract.js';
import { DEMO_WORK, buildSeed, demoDueDate, demoLabel } from './core/seed.js';
import { GRAPH_OPERATION, GRAPH_QUERY, MAX_COMMITMENTS, MAX_KEYS, issueAri, readGraph, suggestApprover } from './core/approver.js';

// --- KVS adapter -----------------------------------------------------------
// Verified vs Atlassian KVS query docs 18 Dec 2026: getMany() returns 10
// by default, max 100 per page, with nextCursor for subsequent pages.
// Page through the cursor so commitments/proposals/receipts past the
// first 10 are never silently dropped.
const kv = {
  async get(key) { return kvs.get(key); },
  async set(key, value) { return kvs.set(key, value); },
  async delete(key) { return kvs.delete(key); },
  // Atomic create-if-absent (@forge/kvs keyPolicy FAIL_IF_EXISTS). The
  // conflict error code is not pinned offline, so a throw counts as "taken"
  // only when the key is then readable; anything else is a real failure.
  async claim(key, value) {
    try {
      await kvs.set(key, value, { keyPolicy: 'FAIL_IF_EXISTS' });
      return true;
    } catch (e) {
      if ((await kvs.get(key)) !== undefined) return false;
      throw e;
    }
  },
  async queryPrefix(prefix) {
    const out = [];
    let cursor;
    do {
      let query = kvs.query()
        .where('key', WhereConditions.beginsWith(prefix))
        .limit(100);
      if (cursor) query = query.cursor(cursor);
      const { results, nextCursor } = await query.getMany();
      for (const r of results) out.push({ key: r.key, value: r.value });
      cursor = nextCursor;
    } while (cursor);
    return out;
  },
};

// --- Jira REST -------------------------------------------------------------
async function fetchWork(commitments, { asApp = false } = {}) {
  const keys = validIssueKeys(commitments.flatMap((c) => c.linkedWorkKeys || []));
  const jql = jqlForKeys(keys);
  if (!jql) return { workById: new Map(), error: null };
  const client = asApp ? api.asApp() : api.asUser();
  const fields = ['summary', 'status', 'assignee', 'duedate'];
  try {
    // Current Jira Cloud search endpoint; legacy /search as fallback.
    let response = await client.requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ jql, fields, maxResults: 100 }),
    });
    if (response.status === 404 || response.status === 410) {
      response = await client.requestJira(
        route`/rest/api/3/search?jql=${jql}&fields=${fields.join(',')}&maxResults=100`,
        { headers: { Accept: 'application/json' } },
      );
    }
    if (!response.ok) {
      return { workById: new Map(), error: `Jira search failed: HTTP ${response.status}` };
    }
    const data = await response.json();
    const issues = data.issues || [];
    return { workById: new Map(issues.map((i) => [i.key, mapIssue(i)])), error: null };
  } catch (e) {
    // Honest degradation: unknown work facts, health 'unknown', no verdicts
    // fabricated from missing data.
    return { workById: new Map(), error: `Jira search unavailable: ${e.message}` };
  }
}

// Facts for a real-time recheck. The search index can trail the edit that fired
// the trigger, so the edited issue itself is read directly (current), the rest
// of the linked work comes from the usual search.
async function loadWorkForIssue(issueKey, commitments) {
  const { workById, error } = await fetchWork(commitments, { asApp: true });
  if (error) return { workById, error };
  try {
    const response = await api.asApp().requestJira(
      route`/rest/api/3/issue/${issueKey}?fields=summary,status,assignee,duedate`,
      { headers: { Accept: 'application/json' } });
    if (!response.ok) return { workById, error: `Jira issue read failed: HTTP ${response.status}` };
    workById.set(issueKey, mapIssue(await response.json()));
    return { workById, error: null };
  } catch (e) {
    return { workById, error: `Jira issue read unavailable: ${e.message}` };
  }
}

async function commentOnIssue(issueKey, text) {
  const response = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ body: adf(text) }),
  });
  if (!response.ok) throw new Error(`comment HTTP ${response.status}`);
}

// Every Jira write carries `wordbound-<proposalId>` (a label on created
// issues, a line in comments), so an earlier apply can be found again.
async function findApplied(plan, marker) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (plan.kind === 'create-issue') {
    const response = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST', headers,
      body: JSON.stringify({ jql: `labels = "${marker}"`, fields: ['issuetype'], maxResults: 1 }),
    });
    if (!response.ok) throw new Error(`idempotency lookup HTTP ${response.status}`);
    const hit = ((await response.json()).issues || [])[0];
    const type = hit?.fields?.issuetype?.name;
    return hit && { resultRef: `jira:${hit.key}`, note: `Created ${hit.key} in ${hit.key.split('-')[0]}${type ? ` as ${type}` : ''} (found on retry).` };
  }
  const response = await api.asUser().requestJira(
    route`/rest/api/3/issue/${plan.issueKey}/comment?orderBy=-created&maxResults=100`, { headers });
  if (!response.ok) throw new Error(`idempotency lookup HTTP ${response.status}`);
  const hit = ((await response.json()).comments || []).find((c) => JSON.stringify(c.body).includes(marker));
  return hit && { resultRef: `jira:${plan.issueKey}:comment`, note: `${commentNote(plan)} (found on retry).` };
}

export const NO_WRITABLE_PROJECT = 'No writable Jira project found: Wordbound tried DEMO, then every project you can create issues in. '
  + 'Nothing was written to Jira. Get Create Issues permission on a project '
  + '(or create a project with key DEMO), then try again.';
const retryable = (message) => Object.assign(new Error(message), { retryable: true });

// Where the demo's Jira issues are created: the DEMO project when the loader
// can create issues there, else the first project (by key) they can. None, or
// the lookup fails => retryable, since nothing has been written yet.
async function demoProject() {
  for (const search of [
    route`/rest/api/3/project/search?action=create&keys=DEMO&maxResults=1`,
    route`/rest/api/3/project/search?action=create&orderBy=key&maxResults=1`,
  ]) {
    const response = await api.asUser().requestJira(search, { headers: { Accept: 'application/json' } });
    if (!response.ok) {
      throw retryable(`Could not list Jira projects you can create issues in (HTTP ${response.status}). Nothing was written to Jira; try again.`);
    }
    const key = ((await response.json()).values || [])[0]?.key;
    if (key) return key;
  }
  throw retryable(NO_WRITABLE_PROJECT);
}

const commentNote = (plan) => `Commented on ${plan.issueKey}`;

// Task, then Story, then the first non-subtask type the approver can create
// in the project; Jira has no universal default type.
async function issueType(projectKey) {
  const response = await api.asUser().requestJira(
    route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes?maxResults=200`, { headers: { Accept: 'application/json' } });
  if (!response.ok) {
    throw retryable(`Could not list issue types in ${projectKey} (HTTP ${response.status}). Nothing was written to Jira; try again.`);
  }
  const data = await response.json();
  const types = (data.issueTypes || data.values || []).filter((t) => !t.subtask);
  const type = types.find((t) => t.name === 'Task') || types.find((t) => t.name === 'Story') || types[0];
  if (!type) {
    throw retryable(`No usable issue type in ${projectKey}: you can create only sub-tasks there, or none. Nothing was written to Jira; add a standard issue type such as Task to ${projectKey}, then try again.`);
  }
  return type;
}

// Approval executor: runs as the approving user, exact frozen payload only.
// resume: a previous run may have applied before losing its KVS writes, so
// look first. A write that throws is also looked up before it counts as
// failed, so a dropped response never yields a "failed" receipt for an apply.
async function jiraExecutor(payload, commitment, approver, { idempotencyKey, resume = false } = {}) {
  const plan = planExecution(payload, commitment);
  if (plan.kind === 'internal') {
    return { resultRef: `wordbound:internal:${payload.commitmentId}`, note: plan.note };
  }
  const marker = /^[a-z]+_[a-z0-9]+$/.test(idempotencyKey || '') ? `wordbound-${idempotencyKey}` : null;
  if (marker && resume) {
    const prior = await findApplied(plan, marker);
    if (prior) return prior;
  }
  const type = plan.kind === 'create-issue' && await issueType(plan.projectKey);
  const body = adf(marker ? `${plan.body}\nRef: ${marker}` : plan.body);
  try {
    if (plan.kind === 'create-issue') {
      const response = await api.asUser().requestJira(route`/rest/api/3/issue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          fields: {
            project: { key: plan.projectKey },
            summary: plan.summary,
            issuetype: { id: type.id },
            description: body,
            ...(marker ? { labels: [marker] } : {}),
          },
        }),
      });
      if (!response.ok) throw new Error(`create issue HTTP ${response.status}`);
      const created = await response.json();
      return { resultRef: `jira:${created.key}`, note: `Created ${created.key} in ${plan.projectKey} as ${type.name}.` };
    }
    const response = await api.asUser().requestJira(
      route`/rest/api/3/issue/${plan.issueKey}/comment`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ body }),
      },
    );
    if (!response.ok) throw new Error(`comment HTTP ${response.status}`);
    return { resultRef: `jira:${plan.issueKey}:comment`, note: `${commentNote(plan)}.` };
  } catch (e) {
    // The lookup's own failure must not mask the write error.
    const prior = marker && await findApplied(plan, marker).catch(() => null);
    if (prior) return prior;
    throw e;
  }
}

const service = createService({ kv, jiraExecutor });

// The demo's linked work, as real Jira issues on this site. An issue left by
// an earlier load (found by its wordbound-demo-<slug> label) is reused with
// whatever the judge has done to it; only missing ones are created.
const JSON_HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json' };
async function ensureDemoIssues(now) {
  const labels = DEMO_WORK.map((w) => demoLabel(w.slug));
  const search = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ jql: `labels in (${labels.map((l) => `"${l}"`).join(', ')}) ORDER BY created ASC`, fields: ['labels'], maxResults: 100 }),
  });
  if (!search.ok) throw retryable(`Could not look up earlier demo issues (HTTP ${search.status}). Nothing was written to Jira; try again.`);
  const keys = {};
  for (const issue of (await search.json()).issues || []) {
    for (const w of DEMO_WORK) {
      if (!keys[w.slug] && (issue.fields?.labels || []).includes(demoLabel(w.slug))) keys[w.slug] = issue.key;
    }
  }
  const missing = DEMO_WORK.filter((w) => !keys[w.slug]);
  if (!missing.length) return { keys, created: [] };
  const projectKey = await demoProject();
  const type = await issueType(projectKey);
  for (const w of missing) {
    const fields = {
      project: { key: projectKey }, summary: w.summary, issuetype: { id: type.id }, labels: [demoLabel(w.slug)],
      description: adf('Linked work for a Wordbound demo obligation. Edit its due date or status and Wordbound re-checks the signed promise it backs.'),
    };
    const due = demoDueDate(now, w.slug);
    let response = await api.asUser().requestJira(route`/rest/api/3/issue`, {
      method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ fields: { ...fields, duedate: due } }) });
    // Some create screens carry no Due date field: create, then set it.
    const lateDue = !response.ok && response.status === 400;
    if (lateDue) {
      response = await api.asUser().requestJira(route`/rest/api/3/issue`, {
        method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ fields }) });
    }
    if (!response.ok) throw new Error(`Creating demo issue "${w.summary}" failed: HTTP ${response.status}. Issues created before it stay and are reused on the next load.`);
    keys[w.slug] = (await response.json()).key;
    if (lateDue) {
      await api.asUser().requestJira(route`/rest/api/3/issue/${keys[w.slug]}`, {
        method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ fields: { duedate: due } }) });
    }
    if (w.done) await transitionToDone(keys[w.slug]);
  }
  return { keys, created: missing.map((w) => keys[w.slug]) };
}

// Best effort: a workflow with no path to a Done status leaves the issue open.
async function transitionToDone(key) {
  const list = await api.asUser().requestJira(route`/rest/api/3/issue/${key}/transitions`, { headers: { Accept: 'application/json' } });
  if (!list.ok) return;
  const to = ((await list.json()).transitions || []).find((t) => t.to?.statusCategory?.key === 'done');
  if (to) {
    await api.asUser().requestJira(route`/rest/api/3/issue/${key}/transitions`, {
      method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ transition: { id: to.id } }) });
  }
}

// Current facts of the demo issues, read by key (the search index can trail a create).
async function readIssues(keys) {
  const workById = new Map();
  await Promise.all(keys.map(async (key) => {
    const response = await api.asUser().requestJira(
      route`/rest/api/3/issue/${key}?fields=summary,status,assignee,duedate`, { headers: { Accept: 'application/json' } });
    if (response.ok) workById.set(key, mapIssue(await response.json()));
  }));
  return workById;
}

async function fetchGroupIds(accountId) {
  // Jira REST group membership (read:jira-user scope already declared).
  // Returns both groupId and name so commitment visibility walls match
  // whichever identifier was recorded. Degrades to [] on any failure:
  // group-walled commitments then stay hidden, never wrongly exposed.
  try {
    const response = await api.asUser().requestJira(
      route`/rest/api/3/user/groups?accountId=${accountId}`,
      { headers: { Accept: 'application/json' } },
    );
    if (!response.ok) return [];
    const groups = await response.json();
    if (!Array.isArray(groups)) return [];
    return groups.flatMap((g) => [g.groupId, g.name].filter(Boolean));
  } catch {
    return [];
  }
}

async function viewerFromContext(context) {
  const accountId = context?.accountId
    || (typeof context?.principal === 'string' ? context.principal : context?.principal?.accountId)
    || null;
  // No accountId (anonymous portal user, Rovo call without a principal) is
  // an outsider with no groups, never the system viewer (null sees all).
  if (!accountId) return { accountId: null, groupIds: [], roles: [], isAdmin: false };
  const supplied = context.groupIds || [];
  return {
    accountId,
    groupIds: supplied.length ? supplied : await fetchGroupIds(accountId),
    roles: context.roles || [],
    isAdmin: context.isAdmin === true,
  };
}

// Live verdicts for this viewer. Stored drift:* rows exist only after the
// hourly system scan, so every UI/agent read uses this instead.
async function liveScan(viewer) {
  const commitments = await service.listCommitments(viewer);
  const { workById, error } = await fetchWork(commitments);
  return service.scan({ viewer, workById, workFetchError: error, persist: false });
}

async function commitmentDetail(id, viewer) {
  const detail = await service.getCommitment(id, viewer);
  if (!detail) return null;
  const { drift } = await liveScan(viewer);
  return { ...detail, drift: drift.filter((d) => d.commitmentId === id) };
}

async function ledgerFor(viewer) {
  const scan = await liveScan(viewer);
  const [proposals, receipts, connector, lastScan] = await Promise.all([
    service.listProposals(viewer), service.listReceipts(viewer),
    service.connectorStatus(viewer), service.lastScan(viewer),
  ]);
  // The stored scan counts rows from an earlier hour; every number shown beside the queue is the live one.
  return { ...scan, proposals, receipts, connector, lastScan: lastScan && { ...lastScan, openDrift: scan.drift.length } };
}

// --- UI resolvers ----------------------------------------------------------
// Forge bundles "type": "module" sources as strict ESM, where the default
// import of this CJS package is module.exports, not the class.
const Resolver = ResolverModule.default ?? ResolverModule;
const resolver = new Resolver();

// --- Licensing (Marketplace build) -----------------------------------------
// Forge sets context.license only for a paid app in production (or a dev
// install made with --license); the unlisted judge app never has one and
// runs in full. A license that is present but not active means read-only:
// every write is refused before it reaches KVS or Jira.
export const UNLICENSED = 'Wordbound is read-only on this site because its license is not active. '
  + 'A site admin can subscribe to Wordbound in Atlassian Administration, then try again.';
const unlicensed = (context) => context?.license != null && context.license.active !== true;
const WRITES = new Set(['createCommitment', 'linkCommitment', 'importCommitments', 'loadSeed', 'purgeSeed', 'removeCommitment',
  'generateProposal', 'approveProposal', 'rejectProposal',
  'extractContract', 'confirmContractDraft', 'discardContractDraft', 'syncGraph']);
// Writes that can change what the connector shows: re-sync after they succeed.
const GRAPH_SYNCED = new Set(['createCommitment', 'linkCommitment', 'importCommitments', 'loadSeed', 'purgeSeed', 'removeCommitment',
  'confirmContractDraft', 'approveProposal']);
const defineResolver = resolver.define.bind(resolver);
resolver.define = (name, fn) => defineResolver(name, !WRITES.has(name) ? fn : async (req) => {
  if (unlicensed(req.context) && !(name === 'importCommitments' && req.payload?.dryRun === true)) {
    return { ok: false, unlicensed: true, errors: [UNLICENSED] };
  }
  const result = await fn(req);
  if (GRAPH_SYNCED.has(name) && result?.ok !== false && req.payload?.dryRun !== true) {
    await syncGraphQuietly(req.context, name);
  }
  return result;
});

resolver.define('getLedger', async ({ context }) => ledgerFor(await viewerFromContext(context)));

resolver.define('getCommitmentDetail', async ({ payload, context }) => {
  const detail = await commitmentDetail(payload?.commitmentId, await viewerFromContext(context));
  return detail || { error: 'not found or no access' };
});

resolver.define('createCommitment', async ({ payload, context }) => {
  const viewer = await viewerFromContext(context);
  // Server-minted id: a client-chosen id that collides with a walled
  // commitment would answer "already exists" and confirm it.
  const { id: _ignored, ...input } = payload || {};
  const result = await service.createCommitment(input, viewer);
  if (!result.ok) return result;
  // Activation runs the rules immediately (judge-created data proof).
  const ledger = await ledgerFor(viewer);
  const mine = ledger.commitments.find((c) => c.id === result.commitment.id);
  return { ...result, health: mine?.health, drift: mine?.drift || [] };
});

resolver.define('linkCommitment', async ({ payload, context }) =>
  service.linkCommitment(payload?.commitmentId, payload?.issueKey, await viewerFromContext(context)));

resolver.define('importCommitments', async ({ payload, context }) =>
  service.importCommitments(payload?.text || '', await viewerFromContext(context),
    { dryRun: payload?.dryRun === true, serverIds: true }));

// --- Contract import: Jira attachment or pasted text -> DRAFT commitments ---------
// Runs as the viewer, so Jira's own permissions decide which attachments are
// readable. read:jira-work already covers both calls (GET issue, GET attachment
// content). Only .txt/.md under MAX_CONTRACT_CHARS are read; nothing leaves Jira.
async function issueAttachments(issueKey) {
  const response = await api.asUser().requestJira(
    route`/rest/api/3/issue/${issueKey}?fields=attachment`, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Could not read attachments on ${issueKey} (HTTP ${response.status}).`);
  return ((await response.json()).fields?.attachment || [])
    .filter((a) => CONTRACT_FILE.test(a.filename || ''))
    .map((a) => ({ id: String(a.id), filename: a.filename, size: a.size || 0 }));
}

async function readContractAttachment(issueKey, attachmentId) {
  // The id must belong to this issue and be a .txt/.md of a readable size.
  const file = (await issueAttachments(issueKey)).find((a) => a.id === String(attachmentId));
  if (!file) throw new Error(`No .txt or .md attachment ${attachmentId} on ${issueKey}.`);
  if (file.size > MAX_CONTRACT_CHARS * 4) throw new Error(`${file.filename} is ${file.size} bytes; the limit is ${MAX_CONTRACT_CHARS} characters.`);
  // redirect=false: Jira streams the bytes itself instead of redirecting to the media host.
  const response = await api.asUser().requestJira(
    route`/rest/api/3/attachment/content/${file.id}?redirect=false`);
  if (!response.ok) throw new Error(`Could not read ${file.filename} (HTTP ${response.status}).`);
  const text = await response.text();
  if (text.includes('\u0000')) throw new Error(`${file.filename} is not a text file.`);
  return { text, label: file.filename };
}

const issueKeyOf = (payload) => validIssueKeys([payload?.issueKey || ''])[0] || null;

resolver.define('listContractAttachments', async ({ payload }) => {
  const issueKey = issueKeyOf(payload);
  if (!issueKey) return { ok: false, errors: ['an issue key is required'] };
  try { return { ok: true, attachments: await issueAttachments(issueKey) }; }
  catch (e) { return { ok: false, errors: [e.message] }; }
});

resolver.define('extractContract', async ({ payload, context }) => {
  const viewer = await viewerFromContext(context);
  const issueKey = issueKeyOf(payload);
  if (payload?.sample === true) {
    return service.extractContractDrafts({ text: SAMPLE_CONTRACT, label: SAMPLE_LABEL, accountId: SAMPLE_ACCOUNT.id,
      accountName: SAMPLE_ACCOUNT.name, issueKey, sample: true }, viewer);
  }
  let { text, label } = payload || {};
  if (payload?.attachmentId) {
    if (!issueKey) return { ok: false, errors: ['an issue key is required to read an attachment'] };
    try { ({ text, label } = await readContractAttachment(issueKey, payload.attachmentId)); }
    catch (e) { return { ok: false, errors: [e.message] }; }
  }
  return service.extractContractDrafts({ text, label, accountId: payload?.accountId,
    accountName: payload?.accountName, issueKey }, viewer);
});

resolver.define('listContractDrafts', async ({ payload, context }) =>
  ({ ok: true, drafts: await service.listContractDrafts(await viewerFromContext(context), { issueKey: issueKeyOf(payload) }) }));

resolver.define('confirmContractDraft', async ({ payload, context }) => {
  const viewer = await viewerFromContext(context);
  const result = await service.confirmContractDraft({ draftId: payload?.draftId, dueDate: payload?.dueDate }, viewer);
  if (!result.ok) return result;
  // Activation runs the rules immediately, as for a hand-made commitment.
  const mine = (await ledgerFor(viewer)).commitments.find((c) => c.id === result.commitment.id);
  return { ...result, health: mine?.health, drift: mine?.drift || [] };
});

resolver.define('discardContractDraft', async ({ payload, context }) =>
  service.discardContractDraft({ draftId: payload?.draftId }, await viewerFromContext(context)));

resolver.define('loadSeed', async ({ context }) => {
  const viewer = await viewerFromContext(context);
  const now = new Date();
  try {
    const { keys, created } = await ensureDemoIssues(now);
    const seed = buildSeed(now, keys, viewer.accountId);
    const result = await service.loadSeed(viewer, seed, await readIssues(Object.values(keys)));
    return { ...result, issues: keys, createdIssues: created };
  } catch (e) {
    return { ok: false, errors: [e.message], ...(e.retryable ? { retryable: true } : {}) };
  }
});
resolver.define('removeCommitment', async ({ payload, context }) =>
  service.removeCommitment(payload?.commitmentId, await viewerFromContext(context)));
resolver.define('purgeSeed', async ({ context }) => service.purgeSeed(await viewerFromContext(context)));

resolver.define('syncGraph', async ({ context }) => {
  const viewer = await viewerFromContext(context);
  const r = await syncGraph({ context, reason: 'manual' });
  // Skipped rows name walled commitments; show only what this viewer may see.
  return { ...r, skipped: r.noConnection ? [] : (await service.connectorStatus(viewer)).skipped, errors: r.ok ? [] : [r.message] };
});

resolver.define('generateProposal', async ({ payload, context }) => {
  const viewer = await viewerFromContext(context);
  // The clicked card's live verdict, not a stored row (none exist before
  // the first hourly scan), so the frozen payload matches what was shown.
  const driftEvent = (await liveScan(viewer)).drift
    .find((d) => d.id === payload?.driftId && d.commitmentId === payload?.commitmentId);
  if (!driftEvent) return { ok: false, errors: ['This drift is no longer open. Reload the At-Risk Queue.'] };
  // Proposer is the deterministic engine, not the clicking human, so the
  // same human may approve (proposer != approver still enforced).
  return service.generateProposal({
    commitmentId: driftEvent.commitmentId, driftId: driftEvent.id, driftEvent,
    proposedBy: 'wordbound-engine', viewer,
  });
});

resolver.define('approveProposal', async ({ payload, context }) => {
  const approver = await viewerFromContext(context);
  // Revalidate against the live verdict: a proposal whose drift has closed
  // since it was frozen is refused, not applied over newer Jira state.
  const openDriftIds = approver.accountId ? (await liveScan(approver)).drift.map((d) => d.id) : null;
  return service.decideProposal({
    proposalId: payload?.proposalId, approver, openDriftIds,
    decision: 'approve', comment: payload?.comment || '',
  });
});

resolver.define('rejectProposal', async ({ payload, context }) =>
  service.decideProposal({
    proposalId: payload?.proposalId, approver: await viewerFromContext(context),
    decision: 'reject', comment: payload?.comment || '',
  }));

// --- Suggested approver (Teamwork Graph read, Jira REST fallback) ------------
// Runs as the viewing user: Jira REST and the graph both filter rows by that
// user's permissions, so a person or issue they cannot see is never suggested.
const person = (u) => (u?.accountId ? { accountId: u.accountId, name: u.displayName || null } : null);

async function fetchIssueFacts(keys) {
  const jql = jqlForKeys(keys);
  const response = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jql, fields: ['assignee', 'reporter', 'project'], maxResults: 100 }),
  });
  if (!response.ok) {
    return { error: `Jira issue lookup failed: HTTP ${response.status}${response.status === 403 || response.status === 401 ? ' (permission denied)' : ''}` };
  }
  const issues = new Map(((await response.json()).issues || []).map((i) => [i.key, {
    id: i.id, projectKey: i.fields?.project?.key || i.key.split('-')[0],
    assignee: person(i.fields?.assignee), reporter: person(i.fields?.reporter),
  }]));
  return { issues };
}

async function fetchProjectLead(projectKey) {
  try {
    const response = await api.asUser().requestJira(route`/rest/api/3/project/${projectKey}`, { headers: { Accept: 'application/json' } });
    return response.ok ? person((await response.json()).lead) : null;
  } catch { return null; }
}

// The persisted query's key is registered per app (see GRAPH_CYPHER) and set as
// the app variable WORDBOUND_TWG_QUERY_KEY; without it the graph is not asked.
async function fetchGraphPeople(cloudId, issue, queryKey) {
  try {
    const response = await api.asUser().requestTeamworkGraph(
      GRAPH_QUERY, { queryKey, queryParams: { itemAri: issueAri(cloudId, issue.id) } }, GRAPH_OPERATION);
    return readGraph({ status: response.status, body: await response.json().catch(() => null) });
  } catch (error) {
    return readGraph({ error });
  }
}

async function approverSuggestions(commitmentIds, viewer, cloudId) {
  const visible = new Map((await service.listCommitments(viewer)).map((c) => [c.id, c]));
  const ids = [...new Set(commitmentIds)].slice(0, MAX_COMMITMENTS);
  const keysOf = (id) => validIssueKeys(visible.get(id)?.linkedWorkKeys || []).slice(0, MAX_KEYS);
  const allKeys = [...new Set(ids.flatMap(keysOf))];
  const { issues = new Map(), error } = allKeys.length ? await fetchIssueFacts(allKeys) : {};
  const projects = [...new Set([...issues.values()].map((i) => i.projectKey))];
  const leads = new Map(await Promise.all(projects.map(async (p) => [p, await fetchProjectLead(p)])));
  const queryKey = process.env.WORDBOUND_TWG_QUERY_KEY;
  const graph = new Map(cloudId && queryKey ? await Promise.all([...issues].map(async ([k, i]) => [k, await fetchGraphPeople(cloudId, i, queryKey)])) : []);
  return Object.fromEntries(ids.map((id) => [id, !visible.has(id)
    ? { status: 'UNKNOWN', source: null, approver: null, reason: 'not found or no access', note: null }
    : error && keysOf(id).length ? { status: 'UNKNOWN', source: null, approver: null, reason: error, note: null }
      : suggestApprover({ keys: keysOf(id), issues, leads, graph })]));
}

resolver.define('suggestApprovers', async ({ payload, context }) =>
  approverSuggestions(Array.isArray(payload?.commitmentIds) ? payload.commitmentIds.map(String) : [],
    await viewerFromContext(context), context?.cloudId || null));

resolver.define('verifyReceipts', async ({ context }) =>
  service.verifyReceiptChain(await viewerFromContext(context)));

resolver.define('getIssuePanel', async ({ payload, context }) => {
  const viewer = await viewerFromContext(context);
  const ledger = await ledgerFor(viewer);
  const issueKey = payload?.issueKey;
  return {
    issueKey,
    workFetchError: ledger.workFetchError,
    rows: ledger.commitments
      .filter((c) => (c.linkedWorkKeys || []).includes(issueKey))
      .map((c) => ({ commitment: c, health: c.health, drift: c.drift })),
    allCommitments: ledger.commitments.map((c) => ({ id: c.id, title: c.title, accountName: c.accountName })),
  };
});

export const handler = resolver.getDefinitions();
// manifest.yml resolverFn points at index.resolver.
export { handler as resolver };

// --- Rovo action / MCP tool handlers (same handlers, two surfaces) --------
// Verified vs Atlassian action/function-arguments docs 18 Dec 2026:
// handlers receive (payload, context); payload carries the action inputs
// and may carry payload.context with app identifiers, and the invoking
// user's accountId is available via context/payload.context. Handlers
// degrade to system visibility only when no accountId is supplied, and
// never authorise from LLM-supplied inputs. Live-site check still owed.
async function actionViewer(payload, context) {
  return viewerFromContext({
    ...context,
    accountId: context?.accountId || payload?.context?.accountId || null,
  });
}

export async function listDrift(args = {}, context) {
  const viewer = await actionViewer(args, context);
  const ledger = await ledgerFor(viewer);
  const customer = (args.customer || '').toLowerCase();
  const drift = customer
    ? ledger.drift.filter((d) => {
        const c = ledger.commitments.find((x) => x.id === d.commitmentId);
        return d.accountId.toLowerCase().includes(customer)
          || (c?.accountName || '').toLowerCase().includes(customer);
      })
    : ledger.drift;
  return {
    scannedAt: ledger.scannedAt,
    note: 'Deterministic verdicts; every event cites its signed clause. Proposals require human approval.',
    drift: drift.map((d) => ({
      rule: d.rule, severity: d.severity, commitmentId: d.commitmentId,
      accountId: d.accountId, title: d.title, explain: d.explain, evidence: d.evidence,
      proposedAction: d.proposedAction, valueAtRisk: d.valueAtRisk,
    })),
  };
}

export async function getCommitment(args = {}, context) {
  const detail = await commitmentDetail(args.commitmentId, await actionViewer(args, context));
  if (!detail) return { error: 'not found or no access' };
  const { commitment: c, drift, receipts } = detail;
  return {
    id: c.id, title: c.title, account: c.accountName || c.accountId, kind: c.kind,
    status: c.status, dueDate: c.dueDate, sla: c.sla, isDemo: c.isDemo,
    source: { type: c.source?.type, ref: c.source?.ref }, // excerpt stays in KVS
    linkedWorkKeys: c.linkedWorkKeys, drift,
    auditReceipts: receipts.map((r) => ({ seq: r.seq, action: r.action, at: r.at, hash: r.hash })),
  };
}

export async function proposeCorrection(args = {}, context) {
  // Creates a PENDING proposal only. Never mutates Jira.
  if (unlicensed(context)) return { error: UNLICENSED };
  const viewer = await actionViewer(args, context);
  const result = await service.generateProposal({
    commitmentId: args.commitmentId, summary: args.summary,
    proposedBy: 'wordbound-agent', viewer,
  });
  if (!result.ok) return { error: result.errors.join('; ') };
  return {
    proposalId: result.proposal.id, state: result.proposal.state,
    expiresAt: result.proposal.expiresAt,
    note: 'Pending human approval in Wordbound. Nothing in Jira has changed.',
  };
}

// --- graph:connector handlers ----------------------------------------------
export async function validateConnection(request = {}) {
  // Optional API key: blank means imported/demo commitments only. No
  // external fetch is made (no egress), so there is nothing to validate
  // against a remote system in v1.
  const apiKey = request.configProperties?.apiKey;
  return {
    success: true,
    message: apiKey
      ? 'Connection accepted. Note: v1 ingests Wordbound commitments metadata-only; no external system is contacted.'
      : 'Connection accepted with imported/demo commitments (metadata-only ingest).',
  };
}

// --- Teamwork Graph sync ---------------------------------------------------
// Object urls deep-link to this app's global page, so they need the site base
// URL: the resolver context carries it for UI calls, else Jira serverInfo
// (asApp) answers it, and the last good value is kept in KVS for handlers
// that have neither (the connector's onConnectionChange).
async function siteBase(context) {
  const stored = (await kv.get('meta:site'))?.url;
  let site = context?.siteUrl || stored;
  if (!site) {
    try {
      const response = await api.asApp().requestJira(route`/rest/api/3/serverInfo`, { headers: { Accept: 'application/json' } });
      if (response.ok) site = (await response.json()).baseUrl;
      else console.log(`[wordbound-twg] serverInfo HTTP ${response.status}`);
    } catch (e) { console.log(`[wordbound-twg] serverInfo unavailable: ${e.message}`); }
  }
  if (typeof site !== 'string' || !site.trim()) return null;
  site = (/^https?:\/\//.test(site) ? site : `https://${site}`).trim().replace(/\/+$/, '');
  if (site !== stored) await kv.set('meta:site', { url: site });
  return site;
}

// https://<site>/jira/apps/<appId>/<envId>: the documented jira:globalPage URL.
async function appUrl(context) {
  const site = await siteBase(context);
  if (!site) return null;
  const { appAri, environmentAri } = getAppContext();
  return `${site}/jira/apps/${appAri.appId}/${environmentAri.environmentId}`;
}

/**
 * Push every eligible commitment to the Teamwork Graph and remove the ones that
 * stopped being eligible (fulfilled, walled, purged). Needs a connection, which
 * Atlassian creates on onConnectionChange; until then there is nothing to do.
 */
async function syncGraph({ context, connectionId, reason }) {
  const prev = await service.connectorStatus();
  const id = connectionId || prev.connectionId;
  if (!id) {
    return { ok: false, noConnection: true, accepted: 0, rejected: [], deleted: 0, prepared: 0,
      message: 'No Teamwork Graph connection yet. An admin connects Wordbound in Atlassian Administration, Connected apps.' };
  }
  let base = null;
  try { base = await appUrl(context); } catch (e) { console.log(`[wordbound-twg] app url unavailable: ${e.message}`); }
  const { objects, skipped, status } = await service.prepareConnectorIngest(id, { appUrl: base });
  let result;
  if (!base) {
    result = { accepted: 0, rejected: [], deleted: 0,
      errors: ['site URL unavailable, so object urls cannot be built; nothing was sent'] };
  } else {
    const sent = new Set(objects.map((o) => o.id));
    try {
      const { graph } = await import('@forge/teamwork-graph');
      result = await syncObjects(graph, { objects, connectionId: id,
        staleIds: (prev.syncedIds || []).filter((x) => !sent.has(x)) });
    } catch (e) {
      result = { accepted: 0, rejected: [], deleted: 0, errors: [`Teamwork Graph ingest unavailable: ${e.message}`] };
    }
  }
  const { accepted, rejected, deleted, errors } = result;
  const ok = errors.length === 0 && rejected.length === 0;
  const message = `${accepted} accepted, ${rejected.length} rejected, ${deleted} removed, ${skipped.length} skipped`
    + (rejected[0] ? `. First rejection ${rejected[0].id}: ${rejected[0].reasons.join('; ')}` : '')
    + (errors.length ? `. ${errors.join('; ')}` : '');
  console.log(`[wordbound-twg] sync (${reason}) connection ${id}: ${message}`);
  await kv.set('conn:status', { ...status, ingested: accepted, rejected: rejected.slice(0, 20), rejectedCount: rejected.length,
    deleted, syncedIds: base ? [...new Set([...(errors.length ? prev.syncedIds || [] : []), ...objects.map((o) => o.id)])] : (prev.syncedIds || []),
    ingestedAt: new Date().toISOString(), syncReason: reason, syncError: errors[0] || null });
  return { ok, connectionId: id, prepared: objects.length, accepted, rejected, deleted, skipped, errors, message };
}

// After a ledger write the user's action already succeeded; a failed sync is
// logged and left for the next write or the manual button, never thrown.
async function syncGraphQuietly(context, reason) {
  try { await syncGraph({ context, reason }); }
  catch (e) { console.log(`[wordbound-twg] sync after ${reason} failed: ${e.message}`); }
}

export async function onConnectionChange(request = {}, context) {
  const { action, connectionId } = request.body || request;
  if (action === 'DELETED') {
    // Atlassian deletes ingested graph data automatically; clean local state.
    await kv.delete('conn:status');
    return { success: true, action, message: 'Local connector state cleared; graph data removal is handled by Atlassian.' };
  }
  const r = await syncGraph({ context, connectionId, reason: `connection ${action}` });
  return { success: r.ok, action, ingested: r.accepted, rejected: r.rejected, skipped: r.skipped,
    message: `${r.accepted} obligations ingested, ${r.rejected.length} rejected.${r.errors?.length ? ` ${r.errors.join('; ')}` : ''}` };
}

// --- trigger: avi:jira:updated:issue ---------------------------------------
// Real-time drift. Fires on every edit or transition of any issue, so the
// first step is a cheap exit for issues no active commitment links to. The
// comment is the one Jira write made without a human approval: it only
// announces a deterministic finding (never changes work), is deduped in KVS,
// and is skipped for group-walled commitments. Manifest sets ignoreSelf so
// the app's own writes never re-enter.
export async function issueUpdated(event = {}, context) {
  if (unlicensed(context)) return { skipped: 'unlicensed' };
  if (!event.issue?.key || event.selfGenerated) return { skipped: 'no issue key or self-generated' };
  return service.recheckIssue({
    issueKey: event.issue.key,
    loadWork: (commitments) => loadWorkForIssue(event.issue.key, commitments),
    postComment: commentOnIssue,
  });
}

// --- scheduledTrigger --------------------------------------------------------
// Hourly, idempotent, asApp + KVS only (no user context, no TWG read in
// background). Writes drift events only; notifications materialise per
// eligible approver at read time and carry no commercial terms.
export async function driftScan() {
  const commitments = await service.listCommitments(null);
  const { workById, error } = await fetchWork(commitments, { asApp: true });
  const scan = await service.scan({ viewer: null, workById, workFetchError: error, persist: true });
  return { scannedAt: scan.scannedAt, openDrift: scan.drift.length, workFetchError: error };
}
