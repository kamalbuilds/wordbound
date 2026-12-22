// Wordbound deterministic drift engine: pure JS, no Forge/LLM dependencies.
// Verdict path is deterministic: every drift event cites the rule, the
// commitment field, and the work-item field that triggered it. An LLM may
// draft proposal text downstream, but never decides drift.

export const SEVERITY = { CRITICAL: 'critical', HIGH: 'high', MEDIUM: 'medium', LOW: 'low' };

const DAY_MS = 24 * 60 * 60 * 1000;

function daysBetween(a, b) {
  return Math.floor((b - a) / DAY_MS);
}

// Money at stake, from the commitment's own signed figures only (never
// estimated): contract value for rules that threaten the deliverable or
// renewal, SLA credit per breach times forecast breaches for SLA rules.
function atStake(commitment, amount, basis) {
  return amount > 0 ? { amount, currency: commitment.currency || 'USD', basis } : null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// "15 Jan", with the year only when it is not the current one.
function fmtDay(iso, now) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const day = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  return d.getUTCFullYear() === now.getUTCFullYear() ? day : `${day} ${d.getUTCFullYear()}`;
}
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const statusOf = (w) => w.statusName || String(w.statusCategory || 'unknown').replace(/-/g, ' ');

// Machine form of the evidence, kept for the audit receipt detail.
export const machineEvidence = (evidence) => evidence.map((e) => `${e.source}.${e.field}=${JSON.stringify(e.value)}`).join('; ');

function event(rule, severity, commitment, evidence, explain, proposedAction, valueAtRisk = null) {
  return {
    id: `${commitment.id}:${rule}`,
    rule,
    severity,
    commitmentId: commitment.id,
    accountId: commitment.accountId,
    title: commitment.title,
    explain, // one plain sentence for people: clause, observed fact, consequence
    evidence, // [{source, field, value}]: machine provenance, kept for the receipt detail
    proposedAction, // {type, summary}: executed only after human approval
    valueAtRisk, // {amount, currency, basis} or null when no signed figure applies
    detectedAt: null, // stamped by caller
  };
}

/**
 * @param {Array} commitments - see seed/commitments.json for shape
 * @param {Map<string,Object>} workById - Jira/JSM issues keyed by key
 * @param {Date} now
 * @returns {Array} drift events sorted critical-first, then by due date
 */
export function evaluateCommitments(commitments, workById, now = new Date()) {
  const events = [];
  // Dates are whole UTC days: a date is past only once its day has ended,
  // and on the day itself there are 0 days left, never -1.
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const daysLeftTo = (d) => Math.max(0, daysBetween(now, d));
  const day = (iso) => fmtDay(iso, now);
  for (const c of commitments) {
    if (c.status !== 'active') continue;
    const due = c.dueDate ? new Date(c.dueDate) : null;
    const linked = (c.linkedWorkKeys || []).map((k) => workById.get(k)).filter(Boolean);
    const openLinked = linked.filter((w) => !['done', 'cancelled'].includes(w.statusCategory));
    const baseEvidence = [
      { source: c.source?.type || 'import', field: 'sourceRef', value: c.source?.ref || 'unspecified' },
      { source: 'commitment', field: 'dueDate', value: c.dueDate || null },
    ];
    // Clause side for rules whose own facts are not the clause: cited only
    // when the commitment carries a real ref, never as a placeholder.
    const clause = c.source?.ref ? [baseEvidence[0]] : [];
    // "Promised 15 Jan in MSA 7.2." The signed side of every date sentence.
    const promised = `Promised ${due ? day(c.dueDate) : 'in writing'}${c.source?.ref ? ` in ${c.source.ref}` : ' (no clause on file)'}.`;
    const keyList = (ws) => ws.map((w) => w.key).join(', ');
    // Delivered = every linked key was read from Jira and is done. No linked
    // work, an unread key, or a cancelled item is no proof of delivery.
    const keys = c.linkedWorkKeys || [];
    const allLinkedDone = keys.length > 0 && keys.every((k) => workById.get(k)?.statusCategory === 'done');

    // R1 DATE_BREACHED: due date passed, commitment still active, work not done.
    if (due && due < today && !allLinkedDone && !c.fulfilledAt) {
      const late = daysBetween(due, now);
      events.push(event('DATE_BREACHED', SEVERITY.CRITICAL, c,
        [...baseEvidence, { source: 'clock', field: 'daysOverdue', value: late }],
        `${promised} That date passed ${plural(late, 'day')} ago and ${openLinked.length
          ? `linked work ${keyList(openLinked)} is still ${statusOf(openLinked[0])}`
          : 'no linked work is done'}.`,
        { type: 'escalate', summary: `Escalate "${c.title}" to account owner: ${daysBetween(due, now)}d past promised date.` },
        atStake(c, c.contractValue, 'contractValue')));
    } else if (due && !c.fulfilledAt) {
      // R2 DATE_AT_RISK: due within risk window and linked work not started/blocked.
      const window = c.riskWindowDays ?? 14;
      const daysLeft = daysLeftTo(due);
      const stalled = (c.linkedWorkKeys || []).length === 0 || openLinked.some((w) => ['blocked', 'not-started'].includes(w.statusCategory));
      if (due >= today && daysLeft <= window && stalled) {
        events.push(event('DATE_AT_RISK', daysLeft <= 3 ? SEVERITY.HIGH : SEVERITY.MEDIUM, c,
          [...baseEvidence,
            { source: 'clock', field: 'daysLeft', value: daysLeft },
            { source: 'jira', field: 'linkedWork', value: linked.map((w) => `${w.key}:${w.statusCategory}`) }],
          `${promised} ${plural(daysLeft, 'day')} left and ${linked.length
            ? `linked work ${keyList(openLinked.filter((w) => ['blocked', 'not-started'].includes(w.statusCategory)))} is ${statusOf(openLinked.find((w) => ['blocked', 'not-started'].includes(w.statusCategory)))}`
            : 'no work is linked to it'}.`,
          { type: 'create-task', summary: `Create recovery task for "${c.title}" (${daysLeft}d left, linked work stalled).` },
          atStake(c, c.contractValue, 'contractValue')));
      }
    }

    // R3 SCOPE_MISSING: promised deliverable with no linked work at all.
    if (c.kind === 'deliverable' && (c.linkedWorkKeys || []).length === 0 && !c.fulfilledAt) {
      events.push(event('SCOPE_MISSING', SEVERITY.HIGH, c,
        [...baseEvidence, { source: 'jira', field: 'linkedWorkKeys', value: [] }],
        `${promised} No Jira work is linked to this promise.`,
        { type: 'create-task', summary: `No Jira work exists for promised deliverable "${c.title}". Create and link it.` },
        atStake(c, c.contractValue, 'contractValue')));
    }

    // R4 OWNER_MISSING: no accountable owner, or owner deactivated.
    if (!c.ownerAccountId || c.ownerActive === false) {
      events.push(event('OWNER_MISSING', SEVERITY.HIGH, c,
        [...clause,
         { source: 'commitment', field: 'ownerAccountId', value: c.ownerAccountId || null },
         { source: 'directory', field: 'ownerActive', value: c.ownerActive ?? null }],
        `${c.source?.ref ? `Signed in ${c.source.ref}. ` : ''}${c.ownerAccountId ? 'The recorded owner is deactivated' : 'No owner is recorded'}, so nobody is accountable for this promise.`,
        { type: 'reassign', summary: `Assign an accountable owner for "${c.title}" before it drifts silently.` }));
    }

    // R5 SLA_FORECAST_BREACH: open JSM requests for account trending past SLA.
    if (c.kind === 'sla' && c.sla) {
      const breaching = linked.filter((w) => w.slaRemainingMinutes != null && w.slaRemainingMinutes < (c.sla.warnWithinMinutes ?? 60));
      if (breaching.length > 0) {
        events.push(event('SLA_FORECAST_BREACH', SEVERITY.CRITICAL, c,
          [...clause,
           { source: 'commitment', field: 'sla', value: `${c.sla.metric} <= ${c.sla.targetMinutes}m` },
           { source: 'jsm', field: 'atRiskRequests', value: breaching.map((w) => `${w.key}:${w.slaRemainingMinutes}m left`) }],
          `${c.source?.ref ? `Signed in ${c.source.ref}: ` : ''}${c.sla.metric} within ${c.sla.targetMinutes} minutes. ${breaching.map((w) => `${w.key} has ${plural(w.slaRemainingMinutes, 'minute')} left`).join(', ')}.`,
          { type: 'escalate', summary: `${breaching.length} request(s) forecast to breach ${c.sla.metric} SLA for this account.` },
          atStake(c, c.slaCreditPerBreach * breaching.length, 'slaCredit')));
      }
    }

    // R6 NOTICE_WINDOW: renewal/termination notice deadline inside window, no decision recorded.
    if (c.noticeByDate && !c.decisionRecordedAt) {
      const noticeBy = new Date(c.noticeByDate);
      const daysLeft = daysLeftTo(noticeBy);
      if (noticeBy >= today && daysLeft <= (c.noticeWindowDays ?? 30)) {
        events.push(event('NOTICE_WINDOW', daysLeft <= 7 ? SEVERITY.HIGH : SEVERITY.MEDIUM, c,
          [...clause,
           { source: c.source?.type || 'import', field: 'noticeByDate', value: c.noticeByDate },
           { source: 'clock', field: 'daysLeft', value: daysLeft }],
          `${c.source?.ref ? `${c.source.ref} sets ` : 'Notice is set for '}${day(c.noticeByDate)} as the last day to give notice. That is ${plural(daysLeft, 'day')} away and no decision is recorded.`,
          { type: 'create-task', summary: `Record renew/renegotiate decision for "${c.title}" before notice deadline (${daysLeft}d).` },
          atStake(c, c.contractValue, 'contractValue')));
      }
    }

    // R7 STATUS_CONTRADICTION: linked work cancelled while promise still active.
    const cancelled = linked.filter((w) => w.statusCategory === 'cancelled');
    if (cancelled.length > 0 && !c.fulfilledAt) {
      events.push(event('STATUS_CONTRADICTION', SEVERITY.HIGH, c,
        [...baseEvidence, { source: 'jira', field: 'cancelledWork', value: cancelled.map((w) => w.key) }],
        `${promised} Linked work ${keyList(cancelled)} is cancelled.`,
        { type: 'escalate', summary: `Linked work ${cancelled.map((w) => w.key).join(', ')} cancelled but promise "${c.title}" is still active.` },
        atStake(c, c.contractValue, 'contractValue')));
    }

    // R9 WORK_DUE_AFTER_PROMISE: linked work is scheduled after the promised date.
    // A breached date is already R1; this catches the slip while it can still be fixed.
    if (due && due >= today && !c.fulfilledAt) {
      for (const w of openLinked) {
        const workDue = w.dueDate ? new Date(w.dueDate) : null;
        if (!workDue || Number.isNaN(workDue.getTime()) || workDue <= due) continue;
        const late = daysBetween(due, workDue);
        events.push(event(`WORK_DUE_AFTER_PROMISE`, SEVERITY.HIGH, c,
          [...baseEvidence, { source: 'jira', field: 'dueDate', value: `${w.key}:${w.dueDate}` }, { source: 'clock', field: 'daysLate', value: late }],
          `${promised} Linked work ${w.key} is now due ${day(w.dueDate)}: ${plural(late, 'day')} late.`,
          { type: 'escalate', summary: `Move ${w.key} back to ${day(c.dueDate)} or tell the customer: it is scheduled ${plural(late, 'day')} after the promise.` },
          atStake(c, c.contractValue, 'contractValue')));
        break;
      }
    }

    // R8 UNVERIFIED_SOURCE: commitment entered without evidence reference.
    if (!c.source?.ref) {
      events.push(event('UNVERIFIED_SOURCE', SEVERITY.LOW, c,
        [{ source: 'commitment', field: 'sourceRef', value: null }],
        'No contract or SOW reference is attached, so nobody can audit this promise.',
        { type: 'verify', summary: `Attach contract/SOW evidence to "${c.title}" so the promise is auditable.` }));
    }
  }
  const rank = { critical: 0, high: 1, medium: 2, low: 3 };
  return events
    .map((e) => ({ ...e, detectedAt: now.toISOString() }))
    .sort((a, b) => rank[a.severity] - rank[b.severity] || a.id.localeCompare(b.id));
}

/**
 * Total money at stake across drift events, per currency (currencies are
 * never added together). One commitment counts its contract value once
 * however many rules fire on it; SLA credit is a separate exposure and adds.
 * @returns {{[currency: string]: number}}
 */
export function summarizeValueAtRisk(events) {
  const perCommitment = new Map();
  for (const e of events) {
    const v = e.valueAtRisk;
    if (!v) continue;
    const slot = perCommitment.get(e.commitmentId) || { currency: v.currency, contract: 0, credit: 0 };
    const part = v.basis === 'slaCredit' ? 'credit' : 'contract';
    slot[part] = Math.max(slot[part], v.amount);
    perCommitment.set(e.commitmentId, slot);
  }
  const totals = {};
  for (const s of perCommitment.values()) totals[s.currency] = (totals[s.currency] || 0) + s.contract + s.credit;
  return totals;
}

// Deterministic receipt hash chain (FNV-1a; demo-grade, swap for SHA-256 in prod).
export function receiptHash(prevHash, receipt) {
  const s = `${prevHash}|${JSON.stringify(receipt)}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
