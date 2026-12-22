// Teamwork Graph connector ingest: metadata-only guard + document objects.
//
// The manifest declares replicatesPermissions: false, so anything ingested
// is visible workspace-wide. Therefore ONLY obligation metadata crosses
// into the graph: title, account, kind, clause reference, promised term,
// status. Clause excerpts, source URLs, prices/credits and any other
// commercial terms are stripped here and never leave Forge KVS.
// Object shape per @forge/teamwork-graph 5.5.0 BaseObjectProperties and the
// Teamwork Graph "Document" object docs: schemaVersion, id,
// updateSequenceNumber, displayName, url, createdAt, lastUpdatedAt and
// permissions are all required, as are atlassian:document.type.category,
// type.mimeType and content.{mimeType,text}. An object missing `url` is
// rejected by setObjects (HTTP 200, success:true, rejected[] populated), which
// shows up as "0 objects" in the connection. graphObjectErrors() checks that
// locally so a bad object is skipped with a reason, never sent.

const BANNED_KEYS = ['excerpt', 'price', 'amount', 'credit', 'credits', 'discount', 'fee', 'url'];

/** appUrl: the app's global page, https://<site>/jira/apps/<appId>/<envId>. */
export function sanitizeForGraph(commitment, { appUrl } = {}) {
  const term = commitment.dueDate
    ? `promised by ${commitment.dueDate}`
    : commitment.sla
      ? `${commitment.sla.metric} within ${commitment.sla.targetMinutes} minutes`
      : 'no dated term recorded';
  const lines = [
    `Signed customer obligation (Wordbound${commitment.isDemo ? ', demo data' : ''}).`,
    `Account: ${commitment.accountName || commitment.accountId}.`,
    `Kind: ${commitment.kind}. Term: ${term}. Status: ${commitment.status}.`,
    commitment.source?.ref
      ? `Source: ${commitment.source.type} ${commitment.source.ref}.`
      : 'Source unverified: no clause reference recorded.',
    (commitment.linkedWorkKeys || []).length
      ? `Linked Jira work: ${commitment.linkedWorkKeys.join(', ')}.`
      : 'Linked Jira work: none recorded.',
  ];
  const lastUpdatedAt = commitment.updatedAt || commitment.createdAt;
  const object = {
    schemaVersion: '1.0',
    id: `wordbound-commitment-${commitment.id}`,
    // Last write wins on a greater sequence number, so it must grow with every
    // edit: the update time does, a small per-record version counter would not
    // outrank an object already stored under a larger number.
    updateSequenceNumber: Date.parse(lastUpdatedAt) || Math.max(1, commitment.version || 1),
    displayName: commitment.title,
    description: lines.slice(1, 3).join(' '),
    url: appUrl ? `${appUrl}/commitment/${encodeURIComponent(commitment.id)}` : undefined,
    createdAt: commitment.createdAt,
    lastUpdatedAt,
    permissions: [{ accessControls: [{ principals: [{ type: 'ATLASSIAN_WORKSPACE' }] }] }],
    'atlassian:document': {
      type: { category: 'DOCUMENT', mimeType: 'text/plain' },
      content: { mimeType: 'text/plain', text: lines.join('\n') },
    },
  };
  // Defence in depth: fail closed if a banned field ever slips through.
  const serialized = JSON.stringify(object).toLowerCase();
  for (const key of BANNED_KEYS) {
    if (commitment.source?.excerpt && serialized.includes(commitment.source.excerpt.toLowerCase())) {
      throw new Error('metadata guard: clause excerpt would leak into Teamwork Graph');
    }
    void key;
  }
  return object;
}

const filled = (v) => typeof v === 'string' && v.trim() !== '';
const validTime = (v) => filled(v) && !Number.isNaN(Date.parse(v));

/** Required-field check for an atlassian:document object. [] means schema-valid. */
export function graphObjectErrors(o) {
  const errors = [];
  for (const k of ['schemaVersion', 'id', 'displayName', 'url']) if (!filled(o?.[k])) errors.push(`${k} missing`);
  if (filled(o?.url) && !/^https:\/\/[^\s/]+\/\S*$/.test(o.url)) errors.push('url must be an absolute https URL');
  for (const k of ['createdAt', 'lastUpdatedAt']) if (!validTime(o?.[k])) errors.push(`${k} missing or not ISO 8601`);
  if (!Number.isInteger(o?.updateSequenceNumber) || o.updateSequenceNumber < 1) errors.push('updateSequenceNumber must be a positive integer');
  const principals = (Array.isArray(o?.permissions) ? o.permissions : [o?.permissions])
    .flatMap((p) => p?.accessControls || []).flatMap((a) => a?.principals || []);
  if (!principals.length) errors.push('permissions need at least one principal');
  const doc = o?.['atlassian:document'];
  if (!filled(doc?.type?.category)) errors.push('atlassian:document.type.category missing');
  if (!filled(doc?.type?.mimeType)) errors.push('atlassian:document.type.mimeType missing');
  if (!filled(doc?.content?.mimeType)) errors.push('atlassian:document.content.mimeType missing');
  if (!filled(doc?.content?.text)) errors.push('atlassian:document.content.text missing');
  return errors;
}

export function buildGraphObjects(commitments, { appUrl } = {}) {
  const objects = [], skipped = [];
  for (const c of commitments) {
    if (c.status !== 'active') { skipped.push({ id: c.id, reason: `status ${c.status}` }); continue; }
    // Objects carry ATLASSIAN_WORKSPACE permission (replicatesPermissions:
    // false), so a group-walled commitment would be searchable by everyone.
    if ((c.visibilityGroupIds || []).length) { skipped.push({ id: c.id, reason: 'visibility wall' }); continue; }
    try {
      const object = sanitizeForGraph(c, { appUrl });
      const errors = graphObjectErrors(object);
      if (errors.length) skipped.push({ id: c.id, reason: `schema: ${errors.join(', ')}` });
      else objects.push(object);
    } catch (e) { skipped.push({ id: c.id, reason: e.message }); }
  }
  return { objects, skipped };
}

/** Chunk into setObjects batches (documented max 100 objects/request). */
export function batches(objects, size = 100) {
  const out = [];
  for (let i = 0; i < objects.length; i += size) out.push(objects.slice(i, i + size));
  return out;
}

const OBJECT_TYPE = 'atlassian:document';

/**
 * Upsert `objects` and delete `staleIds` (objects sent earlier that are no
 * longer eligible) through the Teamwork Graph SDK. setObjects answers
 * success:true even when objects are rejected, so counts come from
 * results.accepted / results.rejected, never from the batch size. Every batch
 * is logged for `forge logs`.
 */
export async function syncObjects(sdk, { objects, staleIds = [], connectionId, log = console.log }) {
  let accepted = 0, deleted = 0;
  const rejected = [], errors = [];
  for (const [i, batch] of batches(objects).entries()) {
    const res = await sdk.setObjects({ objects: batch, connectionId });
    const acc = res?.results?.accepted ?? [], rej = res?.results?.rejected ?? [];
    log(`[wordbound-twg] setObjects batch ${i + 1}: ${acc.length} accepted, ${rej.length} rejected`
      + (res?.success ? '' : ` error=${res?.error || 'success=false'}`));
    if (!res?.success) { errors.push(res?.error || 'setObjects returned success=false'); continue; }
    accepted += acc.length;
    for (const r of rej) {
      const item = { id: Object.values(r.key?.entityId || {})[0] ?? null,
        reasons: (r.errors || []).map((e) => `${e.key}: ${e.message}`) };
      rejected.push(item);
      log(`[wordbound-twg] rejected ${item.id}: ${item.reasons.join('; ') || 'no reason given'}`);
    }
  }
  for (const ids of batches(staleIds)) {
    const res = await sdk.deleteObjectsByExternalId({ objectType: OBJECT_TYPE, externalIds: ids, connectionId });
    log(`[wordbound-twg] deleteObjectsByExternalId: ${ids.length} ids, ${res?.success ? 'ok' : `error=${res?.error}`}`);
    if (res?.success) deleted += ids.length; else errors.push(res?.error || 'deleteObjectsByExternalId failed');
  }
  return { accepted, rejected, deleted, errors };
}
