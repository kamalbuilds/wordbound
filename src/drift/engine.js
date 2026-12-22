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

function event(rule, severity, commitment, evidence, proposedAction, valueAtRisk = null) {
  return {
    id: `${commitment.id}:${rule}`,
    rule,
    severity,
    commitmentId: commitment.id,
    accountId: commitment.accountId,
    title: commitment.title,
    evidence, // [{source, field, value}]: provenance shown to approver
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
    // Delivered = every linked key was read from Jira and is done. No linked
    // work, an unread key, or a cancelled item is no proof of delivery.
    const keys = c.linkedWorkKeys || [];
    const allLinkedDone = keys.length > 0 && keys.every((k) => workById.get(k)?.statusCategory === 'done');

    // R1 DATE_BREACHED: due date passed, commitment still active, work not done.
    if (due && due < today && !allLinkedDone && !c.fulfilledAt) {
      events.push(event('DATE_BREACHED', SEVERITY.CRITICAL, c,
        [...baseEvidence, { source: 'clock', field: 'daysOverdue', value: daysBetween(due, now) }],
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
          { type: 'create-task', summary: `Create recovery task for "${c.title}" (${daysLeft}d left, linked work stalled).` },
          atStake(c, c.contractValue, 'contractValue')));
      }
    }

    // R3 SCOPE_MISSING: promised deliverable with no linked work at all.
    if (c.kind === 'deliverable' && (c.linkedWorkKeys || []).length === 0 && !c.fulfilledAt) {
      events.push(event('SCOPE_MISSING', SEVERITY.HIGH, c,
        [...baseEvidence, { source: 'jira', field: 'linkedWorkKeys', value: [] }],
        { type: 'create-task', summary: `No Jira work exists for promised deliverable "${c.title}". Create and link it.` },
        atStake(c, c.contractValue, 'contractValue')));
    }

    // R4 OWNER_MISSING: no accountable owner, or owner deactivated.
    if (!c.ownerAccountId || c.ownerActive === false) {
      events.push(event('OWNER_MISSING', SEVERITY.HIGH, c,
        [...clause,
         { source: 'commitment', field: 'ownerAccountId', value: c.ownerAccountId || null },
         { source: 'directory', field: 'ownerActive', value: c.ownerActive ?? null }],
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
          { type: 'create-task', summary: `Record renew/renegotiate decision for "${c.title}" before notice deadline (${daysLeft}d).` },
          atStake(c, c.contractValue, 'contractValue')));
      }
    }

    // R7 STATUS_CONTRADICTION: linked work cancelled while promise still active.
    const cancelled = linked.filter((w) => w.statusCategory === 'cancelled');
    if (cancelled.length > 0 && !c.fulfilledAt) {
      events.push(event('STATUS_CONTRADICTION', SEVERITY.HIGH, c,
        [...baseEvidence, { source: 'jira', field: 'cancelledWork', value: cancelled.map((w) => w.key) }],
        { type: 'escalate', summary: `Linked work ${cancelled.map((w) => w.key).join(', ')} cancelled but promise "${c.title}" is still active.` },
        atStake(c, c.contractValue, 'contractValue')));
    }

    // R8 UNVERIFIED_SOURCE: commitment entered without evidence reference.
    if (!c.source?.ref) {
      events.push(event('UNVERIFIED_SOURCE', SEVERITY.LOW, c,
        [{ source: 'commitment', field: 'sourceRef', value: null }],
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
