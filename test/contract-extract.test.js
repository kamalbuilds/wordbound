// Contract extractor: exact candidates on the labelled demo MSA, plus the
// edge rules (negation, customer-side duties, heading forms, wrapped lines,
// bad dates, months). Pure: no Forge, no clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractCandidates, addBusinessDays, addMonths, noticeByDate, toIso } from '../src/core/contract.js';
import { SAMPLE_CONTRACT } from '../src/core/sample-contract.js';

const SEED = new URL('../seed/demo-msa-excerpt.md', import.meta.url);
const LABEL = 'demo-msa-excerpt.md';
const NO_NOTE = { note: null };
const RELATIVE = 'Relative term: no calendar date in the document. Enter the promised date once the trigger has happened.';
const L = (ref) => ({ sectionRef: ref, ref: ref ? LABEL + ' §' + ref : LABEL });

// Reviewed by hand against seed/demo-msa-excerpt.md: dates, section numbers
// and quotes are the contract's own; derived dates follow its Effective Date
// (January 4, 2027, a Monday) and 24-month Initial Term.
const EXPECTED = [
  { rule: 'RENEWAL_NOTICE', kind: 'renewal', title: 'Renewal notice at least 60 days before renewal',
    dueDate: '2029-01-04', notice: { amount: 60, unit: 'days' }, noticeByDate: '2028-11-05',
    term: 'notice at least 60 days before renewal', party: null, ...NO_NOTE, ...L('2.2'),
    quote: 'This Agreement renews automatically for successive twelve (12) month periods unless either party gives written notice of non-renewal at least sixty (60) days before the end of the then-current term.' },
  { rule: 'WITHIN_DAYS', kind: 'deliverable', title: "Issue a service credit within 10 business days of Customer's written claim under Exhibit B",
    dueDate: null, term: "within 10 business days of Customer's written claim under Exhibit B", party: 'Supplier',
    note: RELATIVE, ...L('3.2'),
    quote: "Supplier shall issue a service credit within ten (10) business days of Customer's written claim under Exhibit B." },
  { rule: 'WITHIN_DAYS', kind: 'deliverable', title: 'Provide Customer with a written implementation plan within 10 business days of the Effective Date',
    dueDate: '2027-01-18', term: 'within 10 business days of the Effective Date', party: 'Supplier', ...NO_NOTE, ...L('4.1'),
    quote: 'Supplier shall provide Customer with a written implementation plan within ten (10) business days of the Effective Date.' },
  { rule: 'DELIVER_BY_DATE', kind: 'deliverable', title: 'Deliver the Single Sign-On (SAML) integration to Customer by 2027-03-31',
    dueDate: '2027-03-31', term: 'by 2027-03-31', party: 'Supplier', ...NO_NOTE, ...L('4.2'),
    quote: 'Supplier shall deliver the Single Sign-On (SAML) integration to Customer by March 31, 2027.' },
  { rule: 'DELIVER_BY_DATE', kind: 'deliverable', title: 'Deliver the audit-log export module by 2027-06-30',
    dueDate: '2027-06-30', term: 'by 2027-06-30', party: 'Supplier', ...NO_NOTE, ...L('4.3'),
    quote: 'Supplier shall deliver the audit-log export module on or before 30 June 2027, and shall not be required to deliver any custom report formats.' },
  { rule: 'RESPONSE_TIME', kind: 'sla', title: 'First-response SLA 30m (Severity 1)', dueDate: null,
    term: 'first-response within 30m (Severity 1)', party: 'Supplier',
    sla: { metric: 'first-response', targetMinutes: 30, warnWithinMinutes: 8 }, ...NO_NOTE, ...L('5.1'),
    quote: 'Supplier shall respond to each Severity 1 support request within thirty (30) minutes of receipt, on a 24x7 basis.' },
  { rule: 'RESPONSE_TIME', kind: 'sla', title: 'First-response SLA 4h (Severity 2)', dueDate: null,
    term: 'first-response within 4h (Severity 2)', party: null,
    sla: { metric: 'first-response', targetMinutes: 240, warnWithinMinutes: 60 }, ...NO_NOTE, ...L('5.2'),
    quote: "Supplier's target response time of four (4) hours applies to each Severity 2 support request." },
  { rule: 'RESPONSE_TIME', kind: 'sla', title: 'Resolution SLA 8h (Severity 1)', dueDate: null,
    term: 'resolution within 8h (Severity 1)', party: 'Supplier',
    sla: { metric: 'resolution', targetMinutes: 480, warnWithinMinutes: 60 }, ...NO_NOTE, ...L('5.3'),
    quote: 'Supplier shall resolve each Severity 1 incident within eight (8) hours.' },
  { rule: 'WITHIN_DAYS', kind: 'deliverable',
    title: 'Complete an independent penetration test and share the summary report with Customer within 45 days of the Effective Date',
    dueDate: '2027-02-18', term: 'within 45 days of the Effective Date', party: 'Supplier', ...NO_NOTE, ...L('6.1'),
    quote: 'Supplier shall complete an independent penetration test and share the summary report with Customer within 45 days of the Effective Date.' },
  { rule: 'DELIVER_BY_DATE', kind: 'deliverable', title: 'Pin all Customer Data to the EU region by 2027-02-26',
    dueDate: '2027-02-26', term: 'by 2027-02-26', party: 'Supplier', ...NO_NOTE, ...L('7.2'),
    quote: 'Supplier shall pin all Customer Data to the EU region by February 26, 2027.' },
  { rule: 'WITHIN_DAYS', kind: 'deliverable', title: 'Deliver a quarterly service review report within 5 days of the end of each calendar quarter',
    dueDate: null, term: 'within 5 days of the end of each calendar quarter', party: 'Supplier', note: RELATIVE, ...L('8.1'),
    quote: 'Supplier shall deliver a quarterly service review report within five (5) days after the end of each calendar quarter.' },
  { rule: 'DELIVER_BY_DATE', kind: 'deliverable', title: 'Deliver the custom domain rollout to Customer by 2027-05-31',
    dueDate: '2027-05-31', term: 'by 2027-05-31', party: 'Supplier', ...NO_NOTE, ...L(null),
    quote: 'Supplier shall deliver the custom domain rollout to Customer by 2027-05-31.' },
];

const run = (text) => extractCandidates(text, { label: LABEL }).candidates;

test('demo MSA excerpt: exact candidates, in document order', () => {
  const { candidates, facts } = extractCandidates(readFileSync(SEED, 'utf8'), { label: LABEL });
  assert.deepEqual(facts, { effectiveDate: '2027-01-04', renewalDate: '2029-01-04' });
  assert.deepEqual(candidates, EXPECTED);
});

test('demo MSA excerpt: every quote is verbatim (whitespace-collapsed) from the file', () => {
  const flat = readFileSync(SEED, 'utf8').replace(/\s+/g, ' ');
  for (const c of run(readFileSync(SEED, 'utf8'))) assert.ok(flat.includes(c.quote), c.quote);
});

test('demo MSA excerpt: clauses that are not promises to the customer yield nothing', () => {
  const quotes = run(readFileSync(SEED, 'utf8')).map((c) => c.quote).join('\n');
  for (const skipped of ['Customer shall pay', 'shall not be liable', 'Customer shall provide reasonable access', '99.9%', '"Services" means']) {
    assert.ok(!quotes.includes(skipped), skipped);
  }
});

test('the in-app sample is byte-identical to seed/demo-msa-excerpt.md', () => {
  assert.equal(SAMPLE_CONTRACT, readFileSync(SEED, 'utf8'));
});

test('negation and customer-side duties are not extracted; the supplier twin is', () => {
  assert.deepEqual(run('Supplier shall not deliver the report by March 1, 2027.'), []);
  assert.deepEqual(run('Customer shall deliver the data set by 2027-03-01.'), []);
  assert.deepEqual(run('Client must respond to each request within 4 hours.'), []);
  const [c] = run('Supplier shall deliver the data set by 2027-03-01.');
  assert.equal(c.title, 'Deliver the data set by 2027-03-01');
});

test('section number forms: bare, section sign, Section, markdown, bold, nested, none', () => {
  const clause = 'Supplier shall deliver the module by 2027-03-01.';
  const ref = (text) => run(text)[0].sectionRef;
  assert.equal(ref('4.2 ' + clause), '4.2');
  assert.equal(ref('4.2. ' + clause), '4.2');
  assert.equal(ref('§4.2 ' + clause), '4.2');
  assert.equal(ref('Section 4.2: ' + clause), '4.2');
  assert.equal(ref('## 4. Delivery\n\n4.2.1 ' + clause), '4.2.1');
  assert.equal(ref('**4.2** ' + clause), '4.2');
  assert.equal(ref('Section 9 ' + clause), '9');
  assert.equal(ref(clause), null);
  assert.equal(ref('4.2 Supplier shall do other things.\n\nEXHIBIT A\n\n' + clause), null, 'an exhibit heading ends the numbered clause');
});

test('hard-wrapped prose is not a heading: a line starting "4 hours" or "10 days" stays in its clause', () => {
  const [a] = run('5.1 Supplier shall resolve each incident within\n4 hours.');
  assert.equal(a.sectionRef, '5.1');
  assert.equal(a.sla.targetMinutes, 240);
  const [b] = run('5.1 Supplier shall provide the plan within\n10 days of the Effective Date.');
  assert.equal(b.sectionRef, '5.1');
  assert.equal(b.term, 'within 10 days of the Effective Date');
});

test('dates: invalid calendar days, d/m ambiguity and month names', () => {
  assert.deepEqual(run('Supplier shall deliver the module by February 30, 2027.'), []);
  assert.deepEqual(run('Supplier shall deliver the module by 03/04/2027.'), []);
  assert.equal(toIso('Sept. 5th, 2027'), '2027-09-05');
  assert.equal(toIso('5th day of September, 2027'), '2027-09-05');
  assert.equal(toIso('2027-02-29'), null);
});

test('number words, wrapped abbreviations and hours', () => {
  const [a] = run('Acme Inc. shall deliver the pilot by 2027-02-01.');
  assert.equal(a.quote, 'Acme Inc. shall deliver the pilot by 2027-02-01.');
  const [b] = run('Supplier shall respond to Priority 1 tickets within twenty-four hours.');
  assert.equal(b.sla.targetMinutes, 1440);
  assert.equal(b.title, 'First-response SLA 24h (Severity 1)');
  const [c] = run('Supplier shall respond within one hundred twenty (120) minutes.');
  assert.equal(c.sla.targetMinutes, 120);
});

test('renewal notice in months, with the renewal date stated in the document', () => {
  const [c] = run('This Agreement renews on January 31, 2028. Either party must give notice of non-renewal at least three (3) months before renewal.');
  assert.equal(c.dueDate, '2028-01-31');
  assert.deepEqual(c.notice, { amount: 3, unit: 'months' });
  assert.equal(c.noticeByDate, '2027-10-31');
  const [d] = run('Either party must give notice of non-renewal at least 90 days before renewal.');
  assert.equal(d.dueDate, null);
  assert.equal(d.noticeByDate, null);
  assert.match(d.note, /renewal date is not stated/);
});

test('date arithmetic: business days skip weekends, months clamp to month end', () => {
  assert.equal(addBusinessDays('2027-01-04', 10), '2027-01-18');
  assert.equal(addBusinessDays('2027-01-08', 1), '2027-01-11');
  assert.equal(addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(noticeByDate('2029-01-04', { amount: 60, unit: 'days' }), '2028-11-05');
  assert.equal(noticeByDate(null, { amount: 60, unit: 'days' }), null);
});

test('text with no obligations yields no candidates', () => {
  assert.deepEqual(run('This is a note about lunch. Nothing here binds anyone.'), []);
  assert.deepEqual(run(''), []);
});
