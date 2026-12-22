// Deterministic contract clause extractor: pure JS, no LLM, no egress.
// Reads plain contract text (.txt/.md) and returns CANDIDATE obligations,
// each carrying the verbatim sentence and its section number. A candidate
// is only a draft: nothing becomes a commitment until a human confirms it
// (service.confirmContractDraft). Rules are listed in RULES below.
//
// ponytail: heuristic regex rules. Known ceilings: no sub-clause (a)/(b)
// lists, no numeric d/m/y dates (ambiguous), hours/minutes only for
// response and resolution times, business days skip weekends only (no
// holiday calendar). Anything unmatched yields no candidate, never a guess.

export const MAX_CONTRACT_CHARS = 200000;
export const MAX_CANDIDATES = 50;
export const CONTRACT_FILE = /\.(txt|md)$/i;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_SRC = 'Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?';
const DATE_SRC = '\\d{4}-\\d{2}-\\d{2}'
  + '|(?:' + MONTH_SRC + ')\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}'
  + '|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:day\\s+of\\s+)?(?:' + MONTH_SRC + ')\\.?,?\\s+\\d{4}';

const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70,
  eighty: 80, ninety: 90 };
const WORD_SRC = '(?:' + Object.keys(WORDS).join('|') + ')';
// "30", "thirty", "thirty (30)", "twenty-four (24)", "one hundred twenty (120)"
const NUM_SRC = '(\\d+|(?:one\\s+hundred(?:\\s+and)?\\s+)?' + WORD_SRC + '(?:[-\\s]' + WORD_SRC + ')?)(?:\\s*\\((\\d+)\\))?';
const numOf = (token, paren) => {
  if (paren) return Number(paren);
  if (/^\d+$/.test(token)) return Number(token);
  const hundred = /^one\s+hundred/i.test(token);
  const rest = token.replace(/^one\s+hundred(?:\s+and)?\s*/i, '').split(/[-\s]/).filter(Boolean);
  return (hundred ? 100 : 0) + rest.reduce((n, w) => n + (WORDS[w.toLowerCase()] || 0), 0);
};

const CUE_SRC = '(?:shall|must|will|agrees?\\s+to|undertakes?\\s+to|commits?\\s+to|is\\s+required\\s+to|are\\s+required\\s+to)';
const CUSTOMER_SIDE = new Set(['customer', 'client', 'licensee', 'buyer', 'subscriber', 'purchaser']);

// --- dates (ISO yyyy-mm-dd strings, UTC) -------------------------------------
function isoFrom(y, m, d) {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d
    ? t.toISOString().slice(0, 10) : null;
}
export function toIso(s) {
  let x = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (x) return isoFrom(+x[1], +x[2], +x[3]);
  x = /^([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/.exec(s)
    || /^(\d{1,2})(?:st|nd|rd|th)?\s+(?:day\s+of\s+)?([A-Za-z]+)\.?,?\s+(\d{4})$/.exec(s);
  if (!x) return null;
  const [name, day] = /^\d/.test(x[1]) ? [x[2], x[1]] : [x[1], x[2]];
  const m = MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  return m ? isoFrom(+x[3], m, +day) : null;
}
const parts = (iso) => iso.split('-').map(Number);
export function addDays(iso, n) {
  const [y, m, d] = parts(iso);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export function addMonths(iso, n) {
  const [y, m, d] = parts(iso);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}
export function addBusinessDays(iso, n) {
  let out = iso;
  for (let left = n; left > 0;) {
    out = addDays(out, 1);
    const wd = new Date(out + 'T00:00:00Z').getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return out;
}
/** Notice deadline for a renewal: dueDate minus { amount, unit: 'days'|'months' }. */
export function noticeByDate(dueDate, notice) {
  if (!dueDate || !notice) return null;
  return notice.unit === 'months' ? addMonths(dueDate, -notice.amount) : addDays(dueDate, -notice.amount);
}

// --- document-level facts the relative terms hang on ---------------------------
const D = '(' + DATE_SRC + ')';
export function documentFacts(text) {
  const flat = text.replace(/\s+/g, ' ');
  const first = (res) => {
    for (const re of res) { const m = re.exec(flat); const iso = m && toIso(m[1]); if (iso) return iso; }
    return null;
  };
  const effectiveDate = first([
    new RegExp(D + '\\s*\\(\\s*(?:the\\s+)?["“”\'‘]?Effective Date["”\'’]?\\s*\\)', 'i'),
    new RegExp('effective\\s+(?:as\\s+of|on|date\\s+(?:of|is|:))\\s*' + D, 'i'),
    new RegExp('dated\\s+as\\s+of\\s+' + D, 'i'),
  ]);
  let renewalDate = first([
    new RegExp('\\b(?:renews?\\s+on|renewal\\s+date\\s+(?:is|of|:)|expires?\\s+on|expiration\\s+date\\s+(?:is|of|:))\\s*' + D, 'i'),
  ]);
  if (!renewalDate && effectiveDate) {
    const t = new RegExp('(?:initial\\s+term\\s+of|continues?\\s+(?:in\\s+effect\\s+)?for(?:\\s+an\\s+initial\\s+term\\s+of)?)\\s+'
      + NUM_SRC + '\\s*(month|year)s?\\b', 'i').exec(flat);
    if (t) renewalDate = addMonths(effectiveDate, numOf(t[1], t[2]) * (/year/i.test(t[3]) ? 12 : 1));
  }
  return { effectiveDate, renewalDate };
}

// --- structure: numbered blocks, paragraphs, sentences -------------------------
const HEADING = /^\s*(?:#{1,6}\s+)?(?:\*\*|__)?(?:(Section|Sec\.|Clause|Article|§)\s*)?(\d+(?:\.\d+)*)(\.|\))?(?:\*\*|__)?(?:[\s:-]+(?=[A-Z("“*"])|\s*$)/;
const UNNUMBERED_HEADING = /^\s*(?:#{1,6}\s|(?:EXHIBIT|SCHEDULE|ANNEX|APPENDIX)\b)/i;

function blocks(text) {
  const out = [{ num: null, lines: [] }];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const m = HEADING.exec(line);
    // A bare "4" or "30 days" at a line start is wrapped prose, not a heading:
    // a single-level number needs a keyword (Section, §) or a . or ) after it.
    if (m && (m[2].includes('.') || m[1] || m[3])) {
      out.push({ num: m[2].replace(/\.$/, ''), lines: [line.slice(m[0].length)] });
    } else if (UNNUMBERED_HEADING.test(line)) {
      out.push({ num: null, lines: [] });
    } else out[out.length - 1].lines.push(line);
  }
  return out;
}

const ABBREV = /\b(?:Inc|Ltd|Corp|Co|LLC|No|Nos|Sec|Art|Dr|Mr|Ms|vs|St)\.$/;
function sentences(paragraph) {
  const out = [];
  const re = /([.!?]["”')]?)\s+(?=[A-Z“"(])/g;
  let start = 0, m;
  while ((m = re.exec(paragraph))) {
    const end = m.index + m[1].length;
    if (ABBREV.test(paragraph.slice(start, end))) continue;
    out.push(paragraph.slice(start, end));
    start = m.index + m[0].length;
  }
  out.push(paragraph.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

// --- rules ------------------------------------------------------------------
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const trimAction = (s) => s
  .replace(/^(?:use\s+(?:commercially\s+)?reasonable\s+efforts\s+to\s+|be\s+required\s+to\s+|to\s+)/i, '')
  .replace(/[\s,;:]+$/, '').trim();
const severityOf = (s) => { const m = /\b(Severity|Sev|Priority)\s*-?\s*([0-4])\b/i.exec(s); return m ? 'Severity ' + m[2] : null; };
const clip = (s, n) => (s.length > n ? s.slice(0, s.lastIndexOf(' ', n - 1) > 40 ? s.lastIndexOf(' ', n - 1) : n - 1) + '…' : s);

// The party before the first modal verb ("Supplier shall"). Customer-side duties
// (Customer shall pay...) are not promises made to the customer: skipped.
function subjectOf(sentence) {
  const m = new RegExp('((?:[A-Z][\\w&\'’-]*)(?:\\s+[A-Z][\\w&\'’-]*){0,2}|the\\s+[A-Za-z]+)\\s+' + CUE_SRC + '\\b').exec(sentence);
  return m ? m[1] : null;
}
const isCustomerSide = (party) => !!party && CUSTOMER_SIDE.has(party.split(/\s+/).pop().toLowerCase());

// Text after the first non-negated modal verb, or null.
function afterCue(sentence) {
  const re = new RegExp('\\b' + CUE_SRC + '\\b\\s*(?!not\\b)', 'ig');
  let m;
  while ((m = re.exec(sentence))) {
    if (!/^\s*not\b/i.test(sentence.slice(m.index + m[0].length))) return sentence.slice(m.index + m[0].length);
  }
  return null;
}

const DELIVER = new RegExp('^(.*?)\\s*,?\\s*\\b(?:by|no\\s+later\\s+than|not\\s+later\\s+than|on\\s+or\\s+before)\\s+'
  + '(?:close\\s+of\\s+business\\s+on\\s+|end\\s+of\\s+day\\s+on\\s+)?(?:the\\s+)?' + D, 'i');
const WITHIN = new RegExp('^(.*?)\\s*,?\\s*\\bwithin\\s+' + NUM_SRC + '\\s*(business\\s+|working\\s+|calendar\\s+)?days?\\b'
  + '(?:\\s+(?:of|after|from|following|upon)\\s+(.+?))?\\s*(?=[,;]|\\s+(?:and|or)\\s|$)', 'i');
const RESP_A = new RegExp('\\b(first[- ]response|initial[- ]response|response|resolution|restoration)\\s+times?\\s+'
  + '(?:of|not\\s+to\\s+exceed|no\\s+(?:more|longer)\\s+than|within|shall\\s+be|will\\s+be|is|:)\\s*(?:at\\s+most\\s+)?'
  + NUM_SRC + '\\s*(minutes?|mins?|hours?|hrs?)\\b', 'i');
const RESP_B = new RegExp('\\b' + CUE_SRC + '\\s+(?:use\\s+(?:commercially\\s+)?reasonable\\s+efforts\\s+to\\s+)?'
  + '(respond|acknowledge|resolve|restore)\\b[^.;]*?\\bwithin\\s+' + NUM_SRC + '\\s*(minutes?|mins?|hours?|hrs?)\\b', 'i');

function responseMinutes(n, unit) { return /^h/i.test(unit) ? n * 60 : n; }

const RULES = [
  { rule: 'DELIVER_BY_DATE', run(s, ctx) {
    const rest = afterCue(s);
    const m = rest && DELIVER.exec(rest);
    const due = m && toIso(m[2]);
    const action = m && trimAction(m[1]);
    if (!due || !action) return null;
    return { kind: 'deliverable', title: cap(action) + ' by ' + due, dueDate: due, term: 'by ' + due, party: ctx.party };
  } },
  { rule: 'WITHIN_DAYS', run(s, ctx) {
    const rest = afterCue(s);
    const m = rest && WITHIN.exec(rest.replace(/[.!?]+$/, ''));
    const action = m && trimAction(m[1]);
    if (!m || !action) return null;
    const n = numOf(m[2], m[3]);
    const business = /business|working/i.test(m[4] || '');
    const anchor = m[5] ? m[5].trim() : null;
    const term = 'within ' + n + (business ? ' business' : '') + ' days' + (anchor ? ' of ' + anchor : '');
    let due = null;
    if (anchor && ctx.facts.effectiveDate && /^(?:the\s+)?(?:effective|commencement)\s+date(?:\s+of\s+this\s+agreement)?$/i.test(anchor)) {
      due = business ? addBusinessDays(ctx.facts.effectiveDate, n) : addDays(ctx.facts.effectiveDate, n);
    }
    return { kind: 'deliverable', title: cap(action) + ' ' + term, dueDate: due, term, party: ctx.party,
      note: due ? null : 'Relative term: no calendar date in the document. Enter the promised date once the trigger has happened.' };
  } },
  { rule: 'RESPONSE_TIME', run(s, ctx) {
    let metric, target;
    const a = RESP_A.exec(s);
    if (a) {
      metric = /^(resolution|restoration)/i.test(a[1]) ? 'resolution' : 'first-response';
      target = responseMinutes(numOf(a[2], a[3]), a[4]);
    } else {
      const b = RESP_B.exec(s);
      if (!b) return null;
      metric = /^(resolve|restore)/i.test(b[1]) ? 'resolution' : 'first-response';
      target = responseMinutes(numOf(b[2], b[3]), b[4]);
    }
    const severity = severityOf(s);
    const label = target % 60 === 0 ? target / 60 + 'h' : target + 'm';
    return { kind: 'sla', title: cap(metric) + ' SLA ' + label + (severity ? ' (' + severity + ')' : ''),
      dueDate: null, term: metric + ' within ' + label + (severity ? ' (' + severity + ')' : ''), party: ctx.party,
      // Warn at a quarter of the target, at most an hour, like the seeded 4h SLA.
      sla: { metric, targetMinutes: target, warnWithinMinutes: Math.min(60, Math.max(1, Math.round(target / 4))) } };
  } },
  { rule: 'RENEWAL_NOTICE', run(s, ctx) {
    if (!/\bnotice\b/i.test(s) || !/\b(?:renew\w*|expir\w*|end\s+of\s+the\s+(?:[\w-]+\s+)?term)\b/i.test(s)
      || !/\b(?:before|prior\s+to|in\s+advance\s+of)\b/i.test(s)) return null;
    const m = new RegExp('(?:at\\s+least|no\\s+(?:fewer|less)\\s+than|not\\s+(?:fewer|less)\\s+than|a\\s+minimum\\s+of|minimum\\s+of)\\s+'
      + NUM_SRC + '\\s*(day|month)s?\\b', 'i').exec(s)
      || new RegExp(NUM_SRC + '\\s*(day|month)s?[\'’]?\\s+(?:prior\\s+|advance\\s+)?(?:written\\s+)?notice', 'i').exec(s);
    if (!m) return null;
    const notice = { amount: numOf(m[1], m[2]), unit: /^m/i.test(m[3]) ? 'months' : 'days' };
    const due = ctx.facts.renewalDate;
    return { kind: 'renewal', title: 'Renewal notice at least ' + notice.amount + ' ' + notice.unit + ' before renewal',
      dueDate: due, notice, noticeByDate: noticeByDate(due, notice),
      term: 'notice at least ' + notice.amount + ' ' + notice.unit + ' before renewal', party: null,
      note: due ? null : 'The renewal date is not stated in the document, enter it so the notice deadline can be computed.' };
  } },
];

/**
 * @param {string} text contract text (.txt/.md)
 * @param {{ label?: string }} [opts] label prefixes the clause reference ("<label> §4.2")
 * @returns {{ candidates: Array, facts: object }} candidates in document order
 */
export function extractCandidates(text, { label = 'Contract' } = {}) {
  const src = String(text || '');
  const facts = documentFacts(src);
  const candidates = [];
  const seen = new Set();
  for (const block of blocks(src)) {
    for (const paragraph of block.lines.join('\n').split(/\n\s*\n/)) {
      for (const raw of sentences(paragraph.replace(/\s+/g, ' ').trim())) {
        const party = subjectOf(raw);
        const customer = isCustomerSide(party);
        for (const { rule, run } of RULES) {
          if (customer && rule !== 'RENEWAL_NOTICE') continue;
          const hit = run(raw, { party, facts });
          if (!hit) continue;
          const sectionRef = block.num;
          const key = rule + '|' + sectionRef + '|' + raw;
          if (seen.has(key)) continue;
          seen.add(key);
          candidates.push({
            rule, ...hit,
            quote: clip(raw, 500), sectionRef,
            ref: sectionRef ? label + ' §' + sectionRef : label,
            note: hit.note || null,
          });
        }
      }
    }
  }
  return { candidates, facts };
}
