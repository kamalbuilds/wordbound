// Wordbound domain service: commitments, drift scan persistence, proposals,
// human approval with single-use token, SHA-256 hash-chained audit receipts,
// seed/import, connector ingest preparation. Storage and Jira execution are
// injected, so the whole flow is unit-testable without an Atlassian account.
//
// kv interface: { get(key), set(key, value), delete(key), queryPrefix(prefix),
//   claim(key, value) -> true if created, false if the key already existed (atomic) }
// jiraExecutor(payload, commitment, approver, { idempotencyKey, resume }) -> { resultRef, note? }
//   (index.js supplies the real REST executor; default is internal-only.
//   With resume, the executor must look for its own earlier apply first.
//   An error with .retryable = true means nothing was written: the proposal
//   goes back to pending with no receipt.)
import { evaluateCommitments, machineEvidence, summarizeValueAtRisk } from '../drift/engine.js';
import { hashObject, randomToken, sha256 } from './hash.js';
import { isVisible, normalizeCommitment, parseImport } from './validate.js';
import { buildGraphObjects } from './graph.js';
import { MAX_CANDIDATES, MAX_CONTRACT_CHARS, extractCandidates, noticeByDate, toIso } from './contract.js';
import { validIssueKeys } from './jira.js';

export function createMemoryKv() {
  const map = new Map();
  return {
    async get(key) { return map.has(key) ? structuredClone(map.get(key)) : undefined; },
    async set(key, value) { map.set(key, structuredClone(value)); },
    async delete(key) { map.delete(key); },
    async claim(key, value) {
      if (map.has(key)) return false;
      map.set(key, structuredClone(value));
      return true;
    },
    async queryPrefix(prefix) {
      return [...map.entries()].filter(([k]) => k.startsWith(prefix))
        .map(([key, value]) => ({ key, value: structuredClone(value) }));
    },
    _map: map,
  };
}

const GENESIS = 'wordbound-genesis';
// A decision claim older than this belongs to a run that died (Forge UI
// resolvers time out at 25s), so its own approver may resume it.
const DECISION_LEASE_MS = 2 * 60 * 1000;
const DECISION_STATE = {
  'proposal-rejected': 'rejected', 'proposal-approved-executed': 'executed',
  'proposal-approved-failed': 'failed', 'proposal-expired': 'expired',
};
let fallbackSeq = 0;

// Rules a work-item edit can newly cause; only these are announced on the issue.
const COMMENTABLE = new Set(['DATE_BREACHED', 'DATE_AT_RISK', 'WORK_DUE_AFTER_PROMISE', 'SLA_FORECAST_BREACH', 'STATUS_CONTRADICTION']);
const findingSig = (d) => `${d.rule}:${d.severity}`;

export function healthFor(commitment, driftForCommitment, { workFetchError = false } = {}) {
  if (commitment.status === 'fulfilled') return 'fulfilled';
  if (commitment.status !== 'active') return commitment.status;
  const rules = new Set(driftForCommitment.map((d) => d.rule));
  if (rules.has('DATE_BREACHED') || rules.has('SLA_FORECAST_BREACH')) return 'breached';
  if (driftForCommitment.some((d) => d.severity !== 'low')) return 'at_risk';
  if (rules.has('UNVERIFIED_SOURCE') || workFetchError) return 'unknown';
  return 'kept';
}

export function createService({ kv, now = () => new Date(), idGen, jiraExecutor } = {}) {
  if (!kv) throw new Error('createService requires a kv store');
  const nextId = idGen || ((prefix) => `${prefix}_${now().getTime().toString(36)}${(++fallbackSeq).toString(36)}`);
  const execute = jiraExecutor || (async (payload) => ({
    resultRef: `wordbound:internal:${payload.commitmentId}`,
    note: 'Recorded in Wordbound only (no Jira executor configured).',
  }));

  async function allCommitments() {
    const rows = await kv.queryPrefix('commitment:');
    return rows.map((r) => r.value).sort((a, b) => a.id.localeCompare(b.id));
  }
  async function getRaw(id) { return kv.get(`commitment:${id}`); }

  // The receipt key is claimed create-if-absent, so a concurrent append or
  // a stale meta:receipts (its write failed) moves on to the next seq
  // instead of overwriting a receipt. meta is only the starting hint.
  async function appendReceipt(fields) {
    let { seq, lastHash } = (await kv.get('meta:receipts')) || { seq: 0, lastHash: GENESIS };
    for (;;) {
      const receipt = { seq: seq + 1, prevHash: lastHash, at: now().toISOString(), ...fields };
      receipt.hash = hashObject(receipt);
      const key = `receipt:${String(receipt.seq).padStart(8, '0')}`;
      if (await kv.claim(key, receipt)) {
        await kv.set('meta:receipts', { seq: receipt.seq, lastHash: receipt.hash });
        return receipt;
      }
      ({ seq, hash: lastHash } = await kv.get(key));
    }
  }

  const isExpired = (p) => p.state === 'pending' && new Date(p.expiresAt) < now();
  // Expiry is a decision like any other: one atomic claim, one receipt.
  async function expireProposal(proposal, c, by) {
    if (!(await kv.claim(`decision:${proposal.id}`, { decision: 'expire', by, at: now().toISOString() }))) return false;
    proposal.state = 'expired';
    await kv.set(`proposal:${proposal.id}`, proposal);
    await appendReceipt({ action: 'proposal-expired', commitmentId: c.id, accountId: c.accountId,
      proposalId: proposal.id, actor: 'system', detail: '72h expiry' });
    return true;
  }

  async function decisionReceipt(proposalId) {
    return (await kv.queryPrefix('receipt:')).map((r) => r.value)
      .find((r) => r.proposalId === proposalId && DECISION_STATE[r.action]);
  }

  // Keys with no fact at all become 'unknown', never a fabricated verdict.
  function mergeWork(commitments, workById) {
    const merged = new Map(workById);
    for (const c of commitments) {
      for (const key of c.linkedWorkKeys || []) {
        if (!merged.has(key)) merged.set(key, { key, statusCategory: 'unknown' });
      }
    }
    return merged;
  }

  async function dropCommitment(c) {
    await kv.delete(`commitment:${c.id}`);
    for (const d of await kv.queryPrefix('drift:')) {
      if (d.value.commitmentId === c.id) await kv.delete(d.key);
    }
    for (const row of await kv.queryPrefix('rt:')) {
      if (row.key.endsWith(`:${c.id}`)) await kv.delete(row.key);
    }
    for (const p of await kv.queryPrefix('proposal:')) {
      if (p.value.commitmentId !== c.id) continue;
      await kv.delete(p.key);
      if (await kv.get(`proposal-open:${p.value.payloadHash}`) === p.value.id) await kv.delete(`proposal-open:${p.value.payloadHash}`);
    }
  }

  const service = {
    async listCommitments(viewer) {
      return (await allCommitments()).filter((c) => isVisible(c, viewer));
    },

    async getCommitment(id, viewer) {
      const c = await getRaw(id);
      if (!c || !isVisible(c, viewer)) return null; // no existence leak
      const drift = (await kv.queryPrefix('drift:')).map((r) => r.value)
        .filter((d) => d.commitmentId === id);
      const proposals = (await service.listProposals(viewer)).filter((p) => p.commitmentId === id);
      const receipts = (await service.listReceipts(viewer)).filter((r) => r.commitmentId === id);
      return { commitment: c, drift, proposals, receipts };
    },

    // opts.detail / opts.isDemo come from server code only (contract draft
    // confirmation), never from user input.
    async createCommitment(input, viewer, opts = {}) {
      const { value, errors } = normalizeCommitment(input, {
        id: input?.id || nextId('c'), now: now(), createdBy: viewer?.accountId || null,
      });
      if (errors) return { ok: false, errors };
      if (await getRaw(value.id)) return { ok: false, errors: [`commitment ${value.id} already exists`] };
      if (opts.isDemo) value.isDemo = true;
      await kv.set(`commitment:${value.id}`, value);
      await appendReceipt({ action: 'commitment-created', commitmentId: value.id,
        accountId: value.accountId, actor: viewer?.accountId || 'system',
        detail: opts.detail || (value.source.ref ? `source ${value.source.type} ${value.source.ref}` : 'source unverified') });
      return { ok: true, commitment: value };
    },

    /**
     * Deterministic clause extraction (src/core/contract.js). Stores each
     * candidate as a DRAFT visible only to its extractor; nothing reaches the
     * ledger until confirmContractDraft. Draft ids hash (extractor, account,
     * text, rule, section, quote), so extracting the same text again returns
     * the same drafts and never re-drafts a clause already confirmed.
     */
    async extractContractDrafts({ text, label, accountId, accountName, issueKey = null, sample = false }, viewer) {
      if (!viewer?.accountId) return { ok: false, errors: ['identity required to extract a contract'] };
      const body = String(text || '').replace(/^\uFEFF/, '');
      if (!body.trim()) return { ok: false, errors: ['contract text is empty'] };
      if (body.length > MAX_CONTRACT_CHARS) {
        return { ok: false, errors: [`contract text is ${body.length} characters; the limit is ${MAX_CONTRACT_CHARS}`] };
      }
      const account = String(accountId || '').trim().slice(0, 80);
      if (!account) return { ok: false, errors: ['accountId is required: whose contract is this?'] };
      const key = issueKey ? validIssueKeys([issueKey])[0] : null;
      if (issueKey && !key) return { ok: false, errors: [`invalid issue key: ${issueKey}`] };
      const docLabel = String(label || '').trim().slice(0, 80) || 'Pasted contract';
      const { candidates } = extractCandidates(body, { label: docLabel });
      const textHash = sha256(body);
      const drafts = [];
      let inLedger = 0, created = 0;
      for (const [order, candidate] of candidates.slice(0, MAX_CANDIDATES).entries()) {
        const hex = sha256([viewer.accountId, account, textHash, candidate.rule, candidate.sectionRef, candidate.quote].join('|')).slice(0, 16);
        if (await getRaw(`c_${hex}`)) { inLedger++; continue; }
        let draft = await kv.get(`draft:draft_${hex}`);
        if (!draft) {
          draft = {
            id: `draft_${hex}`, order, createdBy: viewer.accountId, createdAt: now().toISOString(),
            issueKey: key, accountId: account, accountName: String(accountName || '').trim().slice(0, 120) || account,
            isSample: sample === true, source: { label: docLabel, textHash, chars: body.length }, candidate,
          };
          await kv.set(`draft:${draft.id}`, draft);
          created++;
        }
        drafts.push(draft);
      }
      if (created) {
        await appendReceipt({ action: 'contract-extracted', commitmentId: null, accountId: account,
          actor: viewer.accountId, detail: `${created} draft(s) from "${docLabel}" (${body.length} chars, sha256 ${textHash.slice(0, 16)}); nothing is in the ledger until a human confirms` });
      }
      return { ok: true, drafts, created, inLedger, found: candidates.length,
        truncated: candidates.length > MAX_CANDIDATES };
    },

    async listContractDrafts(viewer, { issueKey = null } = {}) {
      if (!viewer?.accountId) return [];
      return (await kv.queryPrefix('draft:')).map((r) => r.value)
        .filter((d) => d.createdBy === viewer.accountId && (!issueKey || d.issueKey === issueKey))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.order - b.order);
    },

    /** The human Confirm: only a stored draft of this viewer becomes a commitment. */
    async confirmContractDraft({ draftId, dueDate }, viewer) {
      if (!viewer?.accountId) return { ok: false, errors: ['identity required to confirm a draft'] };
      const draft = await kv.get(`draft:${draftId}`);
      if (!draft || draft.createdBy !== viewer.accountId) return { ok: false, errors: ['draft not found'] };
      const c = draft.candidate;
      let due = c.dueDate;
      if (typeof dueDate === 'string' && dueDate.trim()) {
        due = toIso(dueDate.trim());
        if (!due) return { ok: false, errors: ['promised date must be a calendar date such as 2027-03-31'] };
      }
      const result = await service.createCommitment({
        id: `c_${draft.id.slice(6)}`, title: c.title, accountId: draft.accountId, accountName: draft.accountName,
        kind: c.kind, dueDate: due, noticeByDate: noticeByDate(due, c.notice), sla: c.sla,
        sourceType: 'contract', sourceRef: c.ref, sourceExcerpt: c.quote,
        linkedWorkKeys: draft.issueKey ? [draft.issueKey] : [],
      }, viewer, { detail: `source contract ${c.ref}, confirmed from extracted draft ${draft.id}`, isDemo: draft.isSample });
      if (!result.ok) {
        if (!result.errors.some((e) => /already exists/.test(e))) return result;
        await kv.delete(`draft:${draft.id}`);
        return { ok: false, errors: ['this clause is already in the ledger'] };
      }
      await kv.delete(`draft:${draft.id}`);
      return result;
    },

    async discardContractDraft({ draftId }, viewer) {
      if (!viewer?.accountId) return { ok: false, errors: ['identity required to discard a draft'] };
      const draft = await kv.get(`draft:${draftId}`);
      if (!draft || draft.createdBy !== viewer.accountId) return { ok: false, errors: ['draft not found'] };
      await kv.delete(`draft:${draft.id}`);
      await appendReceipt({ action: 'contract-draft-discarded', commitmentId: null, accountId: draft.accountId,
        actor: viewer.accountId, detail: `discarded draft from "${draft.source.label}" ${draft.candidate.ref}` });
      return { ok: true };
    },

    async linkCommitment(id, issueKey, viewer) {
      const c = await getRaw(id);
      if (!c || !isVisible(c, viewer)) return { ok: false, errors: ['not found or no access'] };
      const key = String(issueKey || '').trim().toUpperCase();
      if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) return { ok: false, errors: [`invalid issue key: ${issueKey}`] };
      if (!c.linkedWorkKeys.includes(key)) {
        c.linkedWorkKeys.push(key);
        c.version = (c.version || 1) + 1;
        c.updatedAt = now().toISOString();
        await kv.set(`commitment:${id}`, c);
      }
      return { ok: true, commitment: c };
    },

    async importCommitments(text, viewer, { dryRun = false, serverIds = false } = {}) {
      const { rows, error } = parseImport(text);
      if (error) return { ok: false, created: [], errors: [error] };
      const created = [], errors = [];
      for (const [i, row] of rows.entries()) {
        const { value, errors: rowErrors } = normalizeCommitment(row, {
          id: (!serverIds && row.id) || nextId('c'), now: now(), createdBy: viewer?.accountId || null,
        });
        if (rowErrors) { errors.push(`row ${i + 1}: ${rowErrors.join('; ')}`); continue; }
        if (await getRaw(value.id)) { errors.push(`row ${i + 1}: id ${value.id} already exists`); continue; }
        if (!dryRun) await kv.set(`commitment:${value.id}`, value);
        created.push(value);
      }
      if (!dryRun && created.length) {
        await appendReceipt({ action: 'commitments-imported', commitmentId: null, accountId: null,
          actor: viewer?.accountId || 'system', detail: `${created.length} imported, ${errors.length} rejected` });
      }
      return { ok: errors.length === 0, dryRun, created, errors };
    },

    // seed: buildSeed() output, whose commitments link to real Jira issues.
    // workById: those issues' current facts, read by the caller.
    async loadSeed(viewer, seed, workById = new Map()) {
      const { commitments } = seed;
      // A demo commitment an earlier seed had and this one lacks is removed,
      // so a reload leaves exactly the current set.
      for (const old of (await allCommitments()).filter((c) => c.isDemo && !commitments.some((c2) => c2.id === c.id))) {
        await dropCommitment(old);
      }
      for (const c of commitments) await kv.set(`commitment:${c.id}`, c);
      await appendReceipt({ action: 'demo-seed-loaded', commitmentId: null, accountId: null,
        actor: viewer?.accountId || 'system',
        detail: `${commitments.length} labelled fictional demo commitments (relative dates) linked to Jira ${[...new Set(commitments.flatMap((c) => c.linkedWorkKeys))].join(', ')}` });
      // One pending agent proposal so the Approval Inbox is demonstrable.
      const drift = evaluateCommitments(commitments, mergeWork(commitments, workById), now());
      const first = drift.find((d) => d.commitmentId === 'demo-1') || drift[0];
      let proposal = null;
      if (first) {
        // A repeat Load keeps the seeded proposal for this drift. Its frozen
        // summary carries daysLeft, so the payload hash alone cannot dedupe it.
        for (const p of await service.listProposals(null, 'pending')) {
          if (p.commitmentId !== first.commitmentId || p.payload.driftId !== first.id) continue;
          if (isExpired(p)) await expireProposal(p, await getRaw(p.commitmentId), 'system');
          else proposal ||= p;
        }
      }
      if (first && !proposal) {
        proposal = (await service.generateProposal({
          commitmentId: first.commitmentId, driftId: first.id, driftEvent: first,
          proposedBy: 'wordbound-agent', viewer: null,
        })).proposal;
      }
      return { ok: true, loaded: commitments.length, proposalId: proposal?.id || null };
    },

    async purgeSeed(viewer) {
      const demo = (await allCommitments()).filter((c) => c.isDemo);
      for (const c of demo) await dropCommitment(c);
      await appendReceipt({ action: 'demo-seed-purged', commitmentId: null, accountId: null,
        actor: viewer?.accountId || 'system', detail: `${demo.length} demo commitments removed` });
      return { ok: true, purged: demo.length };
    },

    // Removes one commitment and everything derived from it (drift, realtime
    // state, proposals). Receipts stay: the audit chain is append-only, and a
    // commitment-removed receipt records who removed it.
    async removeCommitment(id, viewer) {
      const c = await getRaw(id);
      if (!c || !isVisible(c, viewer)) return { ok: false, errors: ['not found or no access'] };
      await dropCommitment(c);
      await appendReceipt({ action: 'commitment-removed', commitmentId: c.id, accountId: c.accountId,
        actor: viewer?.accountId || 'system', detail: c.title });
      return { ok: true };
    },

    /**
     * Run the deterministic engine over visible commitments, persist drift
     * (dedupe key commitmentId:rule), delete stale drift, derive health.
     * workById: Map of Jira facts; demo work facts fill DEMO-* keys only
     * when real facts are absent. Missing facts for linked keys become
     * statusCategory 'unknown': never a fabricated verdict.
     */
    async scan({ viewer = null, workById = new Map(), workFetchError = null, persist = true } = {}) {
      const commitments = await service.listCommitments(viewer);
      const drift = evaluateCommitments(commitments, mergeWork(commitments, workById), now());
      if (persist && !viewer) {
        // Only the system scan rewrites the stored drift set, so a viewer
        // with restricted visibility can never delete others' drift.
        const current = new Set(drift.map((d) => `drift:${d.id}`));
        for (const row of await kv.queryPrefix('drift:')) {
          if (!current.has(row.key)) await kv.delete(row.key);
        }
        for (const d of drift) await kv.set(`drift:${d.id}`, d);
        await kv.set('meta:lastScan', { at: now().toISOString(), openDrift: drift.length, workFetchError });
      }
      const byCommitment = new Map();
      for (const d of drift) {
        if (!byCommitment.has(d.commitmentId)) byCommitment.set(d.commitmentId, []);
        byCommitment.get(d.commitmentId).push(d);
      }
      return {
        scannedAt: now().toISOString(),
        workFetchError,
        valueAtRisk: summarizeValueAtRisk(drift),
        commitments: commitments.map((c) => ({
          ...c,
          health: healthFor(c, byCommitment.get(c.id) || [], { workFetchError: !!workFetchError }),
          drift: byCommitment.get(c.id) || [],
        })),
        drift,
      };
    },

    /**
     * Real-time drift for one edited Jira issue (the avi:jira:updated:issue
     * trigger). Re-runs the engine for the active commitments linked to it,
     * refreshes their stored drift, and posts ONE comment on the issue when
     * a breach/at-risk finding appears that was not already announced.
     * The last announced finding set per (issue, commitment) is kept in KVS
     * as a hash, so repeated edits stay silent until the set changes; a
     * finding that clears and later returns is announced again.
     * loadWork(commitments) -> { workById, error }: with an error nothing is
     * judged, stored or posted (missing facts never become a verdict).
     * postComment(issueKey, text) throws on failure; the dedupe state is then
     * rolled back so the next edit retries.
     * Group-walled commitments are checked but never announced: the comment
     * is readable by everyone who can see the issue.
     * ponytail: read-then-write state, so two simultaneous edits of one issue
     * can both announce; per-issue locking if that ever shows up.
     */
    async recheckIssue({ issueKey, loadWork, postComment }) {
      const key = String(issueKey || '').trim().toUpperCase();
      const linked = (await allCommitments())
        .filter((c) => c.status === 'active' && (c.linkedWorkKeys || []).includes(key));
      if (!linked.length) return { checked: 0, commented: false };
      const { workById, error } = await loadWork(linked);
      if (error) return { checked: linked.length, commented: false, workFetchError: error };
      const drift = evaluateCommitments(linked, await mergeWork(linked, workById), now());
      const ids = new Set(linked.map((c) => c.id));
      const current = new Set(drift.map((d) => `drift:${d.id}`));
      for (const row of await kv.queryPrefix('drift:')) {
        if (ids.has(row.value.commitmentId) && !current.has(row.key)) await kv.delete(row.key);
      }
      for (const d of drift) await kv.set(`drift:${d.id}`, d);

      const announce = [], states = [];
      for (const c of linked) {
        if ((c.visibilityGroupIds || []).length) continue;
        const findings = drift.filter((d) => d.commitmentId === c.id && COMMENTABLE.has(d.rule));
        const sigs = findings.map(findingSig).sort();
        const stateKey = `rt:${key}:${c.id}`;
        const prev = await kv.get(stateKey);
        if (prev ? prev.hash === hashObject(sigs) : !sigs.length) continue;
        states.push({ stateKey, prev, next: { hash: hashObject(sigs), sigs, at: now().toISOString() } });
        const seen = new Set(prev?.sigs || []);
        for (const d of findings) if (!seen.has(findingSig(d))) announce.push({ c, d });
      }
      for (const s of states) await kv.set(s.stateKey, s.next);
      if (!announce.length) return { checked: linked.length, commented: false };
      const lines = ['Wordbound: signed obligation drift on this work item.', ...announce.map(({ c, d }) =>
        `${c.title} (${c.accountName || c.accountId}), ${d.severity}: ${d.explain} ${d.proposedAction.summary}`)];
      try {
        await postComment(key, lines.join('\n'));
      } catch (e) {
        for (const s of states) {
          if (s.prev) await kv.set(s.stateKey, s.prev); else await kv.delete(s.stateKey);
        }
        throw e;
      }
      return { checked: linked.length, commented: true, findings: announce.map(({ c, d }) => ({ commitmentId: c.id, rule: d.rule, severity: d.severity })) };
    },

    async generateProposal({ commitmentId, driftId, driftEvent, summary, proposedBy, viewer }) {
      const c = await getRaw(commitmentId);
      if (!c || !isVisible(c, viewer)) return { ok: false, errors: ['not found or no access'] };
      const storedDrift = driftEvent || (driftId ? await kv.get(`drift:${driftId}`) : null);
      const action = storedDrift?.proposedAction || { type: 'create-task', summary: summary || '' };
      const finalSummary = (summary || action.summary || '').trim();
      if (!finalSummary) return { ok: false, errors: ['proposal summary is required'] };
      // Frozen payload: approval executes exactly this, hash-bound.
      const payload = {
        commitmentId, accountId: c.accountId, driftId: driftId || null,
        actionType: action.type || 'create-task', summary: finalSummary,
        linkedWorkKeys: c.linkedWorkKeys || [],
        clauseRef: c.source?.ref || null, sourceType: c.source?.type || null,
      };
      const proposal = {
        id: nextId('prop'), commitmentId, accountId: c.accountId,
        title: c.title, isDemo: c.isDemo === true,
        proposedBy: proposedBy || 'wordbound-engine',
        payload, payloadHash: hashObject(payload),
        // Rationale is template-generated and labelled as such. An LLM may
        // draft this text downstream (language only, with citations); it
        // never influences the drift verdict or the frozen payload.
        rationale: `Deterministic drift check: ${storedDrift ? `${storedDrift.rule} (${storedDrift.severity})` : 'manual proposal'}`
          + ` against ${c.source?.ref ? `${c.source.type} ${c.source.ref}` : 'an unverified source'}.`
          + ' Template rationale: no AI verdict involved.',
        rationaleSource: 'template',
        evidence: storedDrift?.evidence || [],
        state: 'pending',
        createdAt: now().toISOString(),
        expiresAt: new Date(now().getTime() + 72 * 3600 * 1000).toISOString(),
      };
      await kv.set(`proposal:${proposal.id}`, proposal);
      // One open proposal per frozen payload: a repeat or concurrent
      // generate returns the open one; a decided one frees the slot.
      const openKey = `proposal-open:${proposal.payloadHash}`;
      while (!(await kv.claim(openKey, proposal.id))) {
        const heldId = await kv.get(openKey);
        const held = heldId && await kv.get(`proposal:${heldId}`);
        // An expired proposal can never be approved, so it does not hold the slot.
        if (held && isExpired(held)) await expireProposal(held, c, 'system');
        else if (held && (held.state === 'pending' || held.state === 'executing')) {
          await kv.delete(`proposal:${proposal.id}`);
          return { ok: true, proposal: held, deduped: true };
        }
        await kv.delete(openKey);
      }
      await appendReceipt({ action: 'proposal-created', commitmentId, accountId: c.accountId,
        proposalId: proposal.id, actor: proposal.proposedBy,
        detail: storedDrift ? `${payload.actionType} (${storedDrift.rule}): ${machineEvidence(storedDrift.evidence)}` : payload.actionType });
      return { ok: true, proposal };
    },

    async listProposals(viewer, state = null) {
      const rows = (await kv.queryPrefix('proposal:')).map((r) => r.value);
      const commitments = new Map((await allCommitments()).map((c) => [c.id, c]));
      return rows
        .filter((p) => !state || p.state === state)
        .filter((p) => {
          const c = commitments.get(p.commitmentId);
          return c ? isVisible(c, viewer) : !viewer;
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    /**
     * openDriftIds: drift ids open right now for this approver (index.js
     * passes its live scan). A drift-bound proposal whose drift has closed
     * is refused, never applied over newer Jira state.
     */
    async decideProposal({ proposalId, approver, decision, comment = '', openDriftIds = null }) {
      comment = typeof comment === 'string' ? comment.trim() : '';
      // Identity first, then one message for missing and walled, so a
      // guessed id never confirms that a proposal exists or its state.
      if (!approver?.accountId) return { ok: false, errors: ['approver identity required'] };
      const proposal = await kv.get(`proposal:${proposalId}`);
      const c = proposal && await getRaw(proposal.commitmentId);
      if (!c || !isVisible(c, approver)) return { ok: false, errors: ['not found or no access'] };
      if (proposal.state !== 'pending' && proposal.state !== 'executing') {
        return { ok: false, errors: [`proposal already ${proposal.state}`] };
      }
      const decisionKey = `decision:${proposal.id}`;
      const claim = (d) => kv.claim(decisionKey, { decision: d, by: approver.accountId, at: now().toISOString() });
      const alreadyDecided = { ok: false, errors: ['proposal already decided'] };
      if (isExpired(proposal)) {
        if (!(await expireProposal(proposal, c, approver.accountId))) return alreadyDecided;
        return { ok: false, errors: ['proposal expired'] };
      }
      if (proposal.proposedBy === approver.accountId) {
        return { ok: false, errors: ['proposer cannot approve their own proposal'] };
      }
      // Role gate: enforced when the site supplies roles; otherwise any
      // account-visible human may decide and the receipt records that the
      // role was unconfigured (honest, demoable, never silent).
      const roles = approver.roles || [];
      let roleCheck = 'unconfigured-allow-visible';
      if (roles.length && !approver.isAdmin) {
        const required = proposal.payload.actionType === 'waive'
          ? ['legal', 'admin'] : [c.approverRole || 'account-owner', 'admin'];
        if (!required.some((r) => roles.includes(r))) {
          return { ok: false, errors: [`approver role required: ${required.join(' or ')}`] };
        }
        roleCheck = 'role-matched';
      }
      if (hashObject(proposal.payload) !== proposal.payloadHash) {
        return { ok: false, errors: ['payload hash mismatch: proposal tampered or corrupted'] };
      }
      if (decision !== 'approve' && decision !== 'reject') return { ok: false, errors: [`unknown decision: ${decision}`] };

      // Revalidate before anything is claimed: the frozen payload must still
      // describe this commitment, and its drift must still be open.
      if (decision === 'approve' && proposal.state === 'pending') {
        const p = proposal.payload;
        if (p.accountId !== c.accountId || p.clauseRef !== (c.source?.ref || null)
          || p.sourceType !== (c.source?.type || null)
          || JSON.stringify(p.linkedWorkKeys) !== JSON.stringify(c.linkedWorkKeys || [])) {
          return { ok: false, errors: ['commitment changed since this proposal; generate a new one'] };
        }
        if (p.driftId && openDriftIds && !openDriftIds.includes(p.driftId)) {
          return { ok: false, errors: ['drift no longer open; nothing to approve'] };
        }
      }

      // Exactly one decision per proposal: the claim is atomic, so a double
      // click, two approvers or approve-vs-reject cannot both proceed. A
      // claim left by a run that died mid-way (Jira applied, KVS write lost)
      // can be resumed by the same approver once its lease has run out.
      let resumed = false;
      if (!(await claim(decision))) {
        const held = await kv.get(decisionKey);
        const dead = held && now() - new Date(held.at) > DECISION_LEASE_MS;
        if (!(dead && held.by === approver.accountId && held.decision === decision)) return alreadyDecided;
        resumed = true;
        const done = await decisionReceipt(proposal.id);
        if (done) {
          proposal.state = DECISION_STATE[done.action];
          proposal.resultRef = done.resultRef || null;
          await kv.set(`proposal:${proposal.id}`, proposal);
          return { ok: proposal.state === 'executed' || proposal.state === 'rejected', proposal, receipt: done,
            errors: proposal.state === 'failed' ? [done.note] : [] };
        }
      }

      if (decision === 'reject') {
        proposal.state = 'rejected';
        proposal.decidedBy = approver.accountId;
        proposal.decidedAt = now().toISOString();
        proposal.decisionComment = comment;
        // Receipt before state: a lost state write is finished on resume.
        const receipt = await appendReceipt({ action: 'proposal-rejected', commitmentId: c.id,
          accountId: c.accountId, proposalId: proposal.id, actor: approver.accountId,
          detail: comment || 'rejected without comment', roleCheck });
        await kv.set(`proposal:${proposal.id}`, proposal);
        return { ok: true, proposal, receipt };
      }

      // Single-use approval token bound to payload hash + approver.
      // Only its hash is stored; the token itself never leaves this call.
      if (!proposal.approvalTokenHash) {
        const token = randomToken();
        proposal.approvalTokenHash = sha256(`${token}|${proposal.payloadHash}|${approver.accountId}`);
        proposal.tokenExpiresAt = new Date(now().getTime() + 15 * 60 * 1000).toISOString();
        proposal.tokenUsedAt = now().toISOString(); // consumed before execution
        proposal.decidedBy = approver.accountId;
        proposal.decidedAt = now().toISOString();
        proposal.decisionComment = comment;
      }
      proposal.state = 'executing';
      await kv.set(`proposal:${proposal.id}`, proposal);

      let result;
      try {
        result = await execute(proposal.payload, c, approver, { idempotencyKey: proposal.id, resume: resumed });
        proposal.state = 'executed';
      } catch (e) {
        if (e.retryable) {
          // Nothing reached Jira: hand the proposal back, unreceipted, with a
          // fresh token on the next approve. State first, then the claim, so a
          // crash in between leaves only the same approver's lease to resume.
          proposal.state = 'pending';
          for (const k of ['approvalTokenHash', 'tokenExpiresAt', 'tokenUsedAt', 'decidedBy', 'decidedAt', 'decisionComment']) delete proposal[k];
          await kv.set(`proposal:${proposal.id}`, proposal);
          await kv.delete(decisionKey);
          return { ok: false, retryable: true, proposal, errors: [e.message] };
        }
        result = { resultRef: null, note: `execution failed: ${e?.message || (typeof e === 'string' ? e : JSON.stringify(e)) || 'unknown error'}` };
        proposal.state = 'failed';
      }
      proposal.resultRef = result.resultRef || null;
      // Receipt before final state: if the state write is lost, the resume
      // path above adopts this receipt instead of executing again.
      const receipt = await appendReceipt({
        action: proposal.state === 'executed' ? 'proposal-approved-executed' : 'proposal-approved-failed',
        commitmentId: c.id, accountId: c.accountId, proposalId: proposal.id,
        actor: approver.accountId, roleCheck,
        detail: `${proposal.payload.actionType}: ${proposal.payload.summary}`,
        resultRef: result.resultRef || null, note: result.note || null,
        payloadHash: proposal.payloadHash,
        tokenHashPrefix: proposal.approvalTokenHash.slice(0, 12),
      });
      await kv.set(`proposal:${proposal.id}`, proposal);
      return { ok: proposal.state === 'executed', proposal, receipt, errors: proposal.state === 'executed' ? [] : [result.note] };
    },

    async listReceipts(viewer) {
      const rows = (await kv.queryPrefix('receipt:')).map((r) => r.value)
        .sort((a, b) => a.seq - b.seq);
      if (!viewer) return rows;
      const commitments = new Map((await allCommitments()).map((c) => [c.id, c]));
      return rows.filter((r) => {
        if (!r.commitmentId) return true; // seed/import system receipts
        const c = commitments.get(r.commitmentId);
        return c ? isVisible(c, viewer) : false;
      });
    },

    async verifyReceiptChain(viewer = null) {
      const rows = (await kv.queryPrefix('receipt:')).map((r) => r.value)
        .sort((a, b) => a.seq - b.seq);
      let prevHash = GENESIS, seq = 0;
      for (const r of rows) {
        const { hash, ...unsigned } = r;
        if (r.seq !== seq + 1) return { ok: false, atSeq: r.seq, reason: 'seq gap' };
        if (r.prevHash !== prevHash) return { ok: false, atSeq: r.seq, reason: 'prevHash mismatch' };
        if (hashObject(unsigned) !== hash) return { ok: false, atSeq: r.seq, reason: 'hash mismatch' };
        prevHash = hash; seq = r.seq;
      }
      // The head may lag after a failed meta write (appendReceipt heals it),
      // but it never points past the last receipt unless one was removed.
      const head = await kv.get('meta:receipts');
      if (head && (head.seq > seq || (head.seq === seq && head.lastHash !== prevHash))) {
        return { ok: false, atSeq: head.seq, reason: 'receipts missing after head' };
      }
      // Whole chain is verified; the count is what this viewer can see.
      const receipts = viewer ? (await service.listReceipts(viewer)).length : rows.length;
      return { ok: true, receipts, headHash: prevHash };
    },

    /** Prepare metadata-only graph objects + record connector status. */
    async prepareConnectorIngest(connectionId, { appUrl } = {}) {
      const commitments = await allCommitments();
      const { objects, skipped } = buildGraphObjects(commitments, { appUrl });
      const status = {
        ...(await kv.get('conn:status')), connectionId, preparedAt: now().toISOString(),
        objectCount: objects.length, skipped,
        note: 'Metadata only; clause excerpts and source links are never sent. Title and account name are sent as entered.',
      };
      await kv.set('conn:status', status);
      return { objects, skipped, status };
    },

    async connectorStatus(viewer = null) {
      const status = await kv.get('conn:status');
      if (status?.skipped && viewer) {
        const visible = new Set((await service.listCommitments(viewer)).map((c) => c.id));
        status.skipped = status.skipped.filter((s) => visible.has(s.id));
      }
      return status || {
        connectionId: null, objectCount: 0,
        note: 'Connector not configured yet. Core ledger, drift, approval and receipts work without it.',
      };
    },

    async lastScan(viewer = null) {
      const last = (await kv.get('meta:lastScan')) || null;
      if (!last || !viewer) return last;
      const visible = new Set((await service.listCommitments(viewer)).map((c) => c.id));
      const openDrift = (await kv.queryPrefix('drift:')).filter((r) => visible.has(r.value.commitmentId)).length;
      return { ...last, openDrift };
    },
  };
  return service;
}
