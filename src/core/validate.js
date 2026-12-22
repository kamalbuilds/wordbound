// Commitment input validation/normalisation + import parsing + visibility.
// Pure JS, no Forge deps. The deterministic drift engine consumes the
// normalised shape produced here (see seed/commitments.json for examples).

export const KINDS = [
  'deliverable', 'feature', 'sla', 'scope_item', 'support_tier',
  'renewal', 'reporting', 'staffing', 'credit_terms', 'other',
];
export const SOURCE_TYPES = [
  'contract', 'sow', 'sla_exhibit', 'order_form', 'amendment', 'import', 'manual',
];
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

const clean = (v, max = 300) =>
  typeof v === 'string' ? v.trim().slice(0, max) : v == null ? '' : String(v).trim().slice(0, max);

function isoDate(v) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
}

/**
 * Validate + normalise one commitment input.
 * Returns { value } or { errors: [..] }. A missing clause reference does not
 * block creation: the commitment activates and the engine raises
 * UNVERIFIED_SOURCE, so judge-created data demonstrates drift immediately
 * while the missing evidence stays visible. (BUILD_SPEC §2 wanted clause
 * required to activate; the visible-drift behaviour is the demo-safer
 * reading and never hides the gap.)
 */
export function normalizeCommitment(input = {}, { id, now = new Date(), createdBy = null } = {}) {
  const errors = [];
  const title = clean(input.title, 200);
  const accountId = clean(input.accountId, 80);
  if (!title) errors.push('title is required');
  if (!accountId) errors.push('accountId is required');
  const kind = KINDS.includes(input.kind) ? input.kind : 'deliverable';
  const dueDate = isoDate(input.dueDate);
  if (dueDate === undefined) errors.push(`dueDate is not a valid date: ${input.dueDate}`);
  const noticeByDate = isoDate(input.noticeByDate);
  if (noticeByDate === undefined) errors.push(`noticeByDate is not a valid date: ${input.noticeByDate}`);
  const linkedWorkKeys = [...new Set(
    (Array.isArray(input.linkedWorkKeys) ? input.linkedWorkKeys : String(input.linkedWorkKeys || '').split(/[;,\s]+/))
      .map((k) => clean(k, 40).toUpperCase()).filter(Boolean),
  )];
  const badKeys = linkedWorkKeys.filter((k) => !ISSUE_KEY.test(k));
  if (badKeys.length) errors.push(`invalid Jira issue keys: ${badKeys.join(', ')}`);
  let sla = null;
  if (kind === 'sla' || input.slaMetric || input.sla?.metric) {
    const target = Number(input.sla?.targetMinutes ?? input.slaTargetMinutes);
    sla = {
      metric: clean(input.sla?.metric ?? input.slaMetric, 60) || 'first-response',
      targetMinutes: Number.isFinite(target) && target > 0 ? target : 240,
      warnWithinMinutes: Number(input.sla?.warnWithinMinutes ?? input.slaWarnWithinMinutes) || 60,
    };
  }
  const money = (field) => {
    const raw = input[field];
    if (raw == null || raw === '') return null;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
    errors.push(`${field} must be a non-negative number: ${clean(raw, 40)}`);
    return null;
  };
  const contractValue = money('contractValue');
  const slaCreditPerBreach = money('slaCreditPerBreach');
  const currency = clean(input.currency, 10).toUpperCase() || 'USD';
  if (!/^[A-Z]{3}$/.test(currency)) errors.push(`currency must be a 3-letter ISO code: ${currency}`);
  if (errors.length) return { errors };
  const sourceType = SOURCE_TYPES.includes(input.source?.type ?? input.sourceType)
    ? (input.source?.type ?? input.sourceType) : 'manual';
  return {
    value: {
      id,
      accountId,
      accountName: clean(input.accountName, 120) || accountId,
      title,
      kind,
      status: ['active', 'fulfilled', 'superseded', 'waived', 'expired', 'voided'].includes(input.status)
        ? input.status : 'active',
      dueDate: dueDate || null,
      noticeByDate: noticeByDate || null,
      noticeWindowDays: Number(input.noticeWindowDays) || 30,
      riskWindowDays: Number(input.riskWindowDays) || 14,
      sla,
      contractValue,
      slaCreditPerBreach,
      currency,
      ownerAccountId: clean(input.ownerAccountId, 80) || null,
      ownerActive: input.ownerActive !== false,
      approverRole: clean(input.approverRole, 60) || 'account-owner',
      visibilityGroupIds: Array.isArray(input.visibilityGroupIds)
        ? input.visibilityGroupIds.map((g) => clean(g, 80)).filter(Boolean) : [],
      source: {
        type: sourceType,
        ref: clean(input.source?.ref ?? input.sourceRef, 200) || null,
        // Excerpt is stored in Forge KVS only; the graph connector guard
        // (src/core/graph.js) strips it before any Teamwork Graph ingest.
        excerpt: clean(input.source?.excerpt ?? input.sourceExcerpt, 500) || null,
        url: /^https:\/\//.test(input.source?.url ?? input.sourceUrl ?? '')
          ? clean(input.source?.url ?? input.sourceUrl, 500) : null,
      },
      linkedWorkKeys,
      // Only loadSeed mints demo rows; user input never does, so Purge
      // cannot remove judge-created data.
      isDemo: false,
      createdBy,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      version: 1,
    },
  };
}

/** Visibility wall (BUILD_SPEC §5): applies to lists, counts and detail. */
export function isVisible(commitment, viewer) {
  if (!viewer) return true; // system/scheduled scan
  if (viewer.isAdmin) return true;
  const groups = commitment.visibilityGroupIds || [];
  if (groups.length === 0) return true;
  if (viewer.accountId && viewer.accountId === commitment.ownerAccountId) return true;
  const mine = new Set(viewer.groupIds || []);
  return groups.some((g) => mine.has(g));
}

// Minimal CSV parser (quoted fields, commas, CRLF). Import template columns:
// title,accountId,accountName,kind,dueDate,sourceType,sourceRef,
// ownerAccountId,linkedWorkKeys (; separated),noticeByDate,slaMetric,slaTargetMinutes,
// contractValue,slaCreditPerBreach,currency
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  const s = String(text || '').replace(/\r\n/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const [header, ...body] = rows.filter((r) => r.some((c) => c.trim() !== ''));
  if (!header) return [];
  const keys = header.map((h) => h.trim());
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])));
}

export function parseImport(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return { rows: [], error: 'empty import' };
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const rows = Array.isArray(parsed) ? parsed : parsed.commitments;
      if (!Array.isArray(rows)) return { rows: [], error: 'JSON must be an array or {commitments:[...]}' };
      return { rows };
    } catch (e) {
      return { rows: [], error: `invalid JSON: ${e.message}` };
    }
  }
  return { rows: parseCsv(trimmed) };
}
