// Jira/JSM fact mapping + execution planning. Pure JS: index.js performs
// the actual REST calls; everything decidable offline lives here.

const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

export function validIssueKeys(keys = []) {
  return [...new Set(keys.map((k) => String(k).trim().toUpperCase()).filter((k) => ISSUE_KEY.test(k)))];
}

export function jqlForKeys(keys) {
  const valid = validIssueKeys(keys);
  if (!valid.length) return null;
  // Keys are regex-validated above, so no JQL injection surface remains.
  return `key in (${valid.map((k) => `"${k}"`).join(', ')})`;
}

function slaRemainingMinutes(fields) {
  if (typeof fields.slaRemainingMinutes === 'number') return fields.slaRemainingMinutes;
  // JSM SLA fields surface as objects with ongoingCycle.remainingTime.
  // Field id varies per site, so scan values for that shape instead of
  // guessing a customfield id. Absent shape => null => engine stays silent
  // rather than inventing an SLA verdict.
  for (const v of Object.values(fields)) {
    const millis = v?.ongoingCycle?.remainingTime?.millis;
    if (typeof millis === 'number') return Math.round(millis / 60000);
  }
  return null;
}

/** Map a Jira REST issue to the drift engine's work shape. */
export function mapIssue(issue) {
  const fields = issue?.fields || {};
  const statusName = (fields.status?.name || '').toLowerCase();
  const categoryKey = fields.status?.statusCategory?.key;
  let statusCategory = 'unknown';
  if (/cancel|won'?t do|declined/.test(statusName)) statusCategory = 'cancelled';
  else if (/block|impediment|on hold/.test(statusName)) statusCategory = 'blocked';
  else if (categoryKey === 'done') statusCategory = 'done';
  else if (categoryKey === 'new') statusCategory = 'not-started';
  else if (categoryKey === 'indeterminate') statusCategory = 'in-progress';
  return {
    key: issue.key,
    statusCategory,
    statusName: fields.status?.name || null,
    summary: fields.summary || null,
    assigneeAccountId: fields.assignee?.accountId || null,
    dueDate: fields.duedate || null,
    slaRemainingMinutes: slaRemainingMinutes(fields),
  };
}

export function adf(text) {
  return {
    type: 'doc', version: 1,
    content: String(text).split('\n').filter(Boolean).map((line) => ({
      type: 'paragraph', content: [{ type: 'text', text: line }],
    })),
  };
}

/**
 * Deterministic execution plan for an approved proposal payload.
 * Kinds: create-issue (needs a project key, derived from linked work),
 * comment (on first linked issue), internal (recorded in Wordbound only:
 * used when there is no Jira target; the receipt says so honestly).
 */
export function planExecution(payload, commitment) {
  const linked = validIssueKeys(commitment?.linkedWorkKeys || []);
  const projectKey = payload.projectKey || (linked[0] ? linked[0].split('-')[0] : null);
  const citation = commitment?.source?.ref
    ? `Signed source: ${commitment.source.type} ${commitment.source.ref}.`
    : 'Signed source: unverified (no clause reference recorded).';
  const body = [
    `Wordbound approved correction for "${commitment?.title || payload.commitmentId}".`,
    citation,
    `Action: ${payload.summary}`,
    'Approved by a human in Wordbound; see the audit receipt in the Wordbound Obligations page.',
  ].join('\n');
  if (payload.actionType === 'create-task' && projectKey) {
    return { kind: 'create-issue', projectKey, summary: `[Wordbound] ${payload.summary}`.slice(0, 240), body };
  }
  if (linked.length) return { kind: 'comment', issueKey: linked[0], body };
  if (projectKey) {
    return { kind: 'create-issue', projectKey, summary: `[Wordbound] ${payload.summary}`.slice(0, 240), body };
  }
  return { kind: 'internal', body, note: 'No linked Jira work or project key; correction recorded in Wordbound only.' };
}
