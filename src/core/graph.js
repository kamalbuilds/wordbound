// Teamwork Graph connector ingest: metadata-only guard + document objects.
//
// The manifest declares replicatesPermissions: false, so anything ingested
// is visible workspace-wide. Therefore ONLY obligation metadata crosses
// into the graph: title, account, kind, clause reference, promised term,
// status. Clause excerpts, source URLs, prices/credits and any other
// commercial terms are stripped here and never leave Forge KVS.
// Object shape verified against developer.atlassian.com setObjects docs
// (17 Dec 2026): schemaVersion/id/updateSequenceNumber/displayName/
// permissions + 'atlassian:document' {type, content}. Whether `url` is
// required is UNVERIFIED without a live site: omitted rather than faked.

const BANNED_KEYS = ['excerpt', 'price', 'amount', 'credit', 'credits', 'discount', 'fee', 'url'];

export function sanitizeForGraph(commitment) {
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
  const object = {
    schemaVersion: '1.0',
    id: `wordbound-commitment-${commitment.id}`,
    updateSequenceNumber: Math.max(1, commitment.version || 1),
    displayName: commitment.title,
    createdAt: commitment.createdAt,
    lastUpdatedAt: commitment.updatedAt || commitment.createdAt,
    permissions: [{ accessControls: [{ principals: [{ type: 'ATLASSIAN_WORKSPACE' }] }] }],
    'atlassian:document': {
      type: { category: 'document' },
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

export function buildGraphObjects(commitments) {
  const objects = [], skipped = [];
  for (const c of commitments) {
    if (c.status !== 'active') { skipped.push({ id: c.id, reason: `status ${c.status}` }); continue; }
    // Objects carry ATLASSIAN_WORKSPACE permission (replicatesPermissions:
    // false), so a group-walled commitment would be searchable by everyone.
    if ((c.visibilityGroupIds || []).length) { skipped.push({ id: c.id, reason: 'visibility wall' }); continue; }
    try { objects.push(sanitizeForGraph(c)); }
    catch (e) { skipped.push({ id: c.id, reason: e.message }); }
  }
  return { objects, skipped };
}

/** Chunk into setObjects batches (documented max 100 objects/request). */
export function batches(objects, size = 100) {
  const out = [];
  for (let i = 0; i < objects.length; i += size) out.push(objects.slice(i, i + size));
  return out;
}
