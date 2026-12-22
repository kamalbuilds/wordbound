// User-typed text shown on one line (comments, notes, clause refs). Bidi and
// control characters would reorder or split what the approver reads, and a
// typed middle dot would pass for the ' · ' field separator, so each is shown
// as a visible \uXXXX escape. Line breaks become spaces. Stored records are untouched.
const SPOOF = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u00b7\u0387\u061c\u16eb\u200e\u200f\u2027\u202a-\u202e\u2066-\u2069\u2219\u22c5\u2e31\u30fb\uff65]/g;
export const safeText = (s) => String(s)
  .replace(/[\t\n\v\f\r\u2028\u2029]/g, ' ')
  .replace(SPOOF, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

// Audit Receipts "Detail" cell: what was approved, the Jira ref it produced,
// and the executor's note (project and issue type actually used, or why it failed).
export const receiptDetail = (r) => [r.detail, r.resultRef, r.note].filter((v) => typeof v === 'string' && v.trim()).map(safeText).join(' · ') || 'n/a';

// Money at stake. totals: {USD: 1712500}; one entry per currency, never summed across.
export const money = (amount, currency) => `${currency} ${amount.toLocaleString('en-US')}`;
export const totalsLine = (totals) => Object.entries(totals || {}).map(([cur, n]) => money(n, cur)).join(' + ');
export const BASIS = { contractValue: 'contract value', slaCredit: 'SLA credit' };
export const driftMoneyLine = (d) => d.valueAtRisk
  ? `Value at risk: ${money(d.valueAtRisk.amount, d.valueAtRisk.currency)} (${BASIS[d.valueAtRisk.basis] || d.valueAtRisk.basis})`
  : null;

// Plain sentence a customer-facing person can read: what was promised, where, and what moved.
export const explainLine = (d) => safeText(d.explain || '');

// Machine facts, one source.field=value each (receipt detail and audit only).
export const evidenceLine = (d) => d.evidence.map((e) => safeText(`${e.source}.${e.field}=${JSON.stringify(e.value)}`)).join(' · ');

// "Suggested approver" line on At-Risk cards and Approval Inbox proposals.
// s: one entry of the suggestApprovers resolver, undefined while loading.
const SOURCE = { 'teamwork-graph': 'Teamwork Graph', 'jira-rest': 'recent Jira assignees' };
export const approverLine = (s) => {
  if (!s) return 'Suggested approver: Looking up who is connected to the linked work…';
  if (s.status !== 'SUGGESTED') return `No approver suggested yet. ${safeText(s.reason)}`;
  return `Suggested approver: ${safeText(s.approver.name || s.approver.accountId)} (${safeText(s.reason)}). Source: ${SOURCE[s.source] || s.source}`
    + (s.note ? ` · ${safeText(s.note)}` : '');
};
