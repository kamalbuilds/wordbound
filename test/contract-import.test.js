// Contract import through the REAL src/index.js resolvers: Jira attachment or
// pasted text -> DRAFTS -> human Confirm -> commitment + drift. Nothing may
// reach the ledger before Confirm; drafts are private to their extractor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mem, site, callAs } from './fake-forge.js';

const ALICE = 'alice', BOB = 'bob';
const MSA = readFileSync(new URL('../seed/demo-msa-excerpt.md', import.meta.url), 'utf8');
const JIRA_LABEL = 'Halcyon-MSA.md';
const as = (who) => (fn, payload) => callAs(who, fn, payload);
const alice = as(ALICE), bob = as(BOB);

function fresh() {
  mem._map.clear();
  site.calls.length = 0;
  site.issues.clear();
  site.attachments.clear();
  site.issues.set('ENG-7', { key: 'ENG-7', fields: { summary: 'Halcyon onboarding', status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } } });
  site.issues.set('ENG-8', { key: 'ENG-8', fields: { summary: 'Other', status: { name: 'To Do', statusCategory: { key: 'new' } } } });
  site.attachments.set('9001', { issueKey: 'ENG-7', filename: JIRA_LABEL, text: MSA });
  site.attachments.set('9002', { issueKey: 'ENG-7', filename: 'scan.pdf', text: '%PDF-1.4' });
  site.attachments.set('9003', { issueKey: 'ENG-8', filename: 'Other.txt', text: 'Supplier shall deliver the other thing by 2027-04-01.' });
}
const jiraWrites = () => site.calls.filter((c) => c.method === 'POST' && c.url !== '/rest/api/3/search/jql');

test('attachment list shows only .txt/.md files of that issue', async () => {
  fresh();
  const r = await alice('listContractAttachments', { issueKey: 'ENG-7' });
  assert.deepEqual(r.attachments.map((a) => a.filename), [JIRA_LABEL]);
  assert.equal((await alice('listContractAttachments', { issueKey: 'nope' })).ok, false);
  assert.equal((await alice('listContractAttachments', { issueKey: 'ENG-404' })).ok, false, 'unreadable issue is an error, not an empty list');
});

test('extract from an attachment: drafts only, ledger untouched, extraction receipted', async () => {
  fresh();
  const r = await alice('extractContract', { issueKey: 'ENG-7', attachmentId: '9001', accountId: 'halcyon', accountName: 'Halcyon Retail Group' });
  assert.equal(r.ok, true);
  assert.equal(r.drafts.length, 12);
  assert.equal(r.created, 12);
  const sso = r.drafts.find((d) => d.candidate.sectionRef === '4.2');
  assert.equal(sso.candidate.ref, JIRA_LABEL + ' §4.2');
  assert.equal(sso.candidate.quote, 'Supplier shall deliver the Single Sign-On (SAML) integration to Customer by March 31, 2027.');
  assert.equal(sso.issueKey, 'ENG-7');
  const ledger = await alice('getLedger');
  assert.equal(ledger.commitments.length, 0, 'no draft is in the ledger');
  assert.equal(ledger.drift.length, 0);
  assert.deepEqual(ledger.receipts.map((x) => x.action), ['contract-extracted']);
  assert.match(ledger.receipts[0].detail, /12 draft\(s\) from "Halcyon-MSA\.md"/);
  assert.equal(jiraWrites().length, 0, 'extraction never writes to Jira');
  assert.deepEqual((await alice('listContractDrafts', { issueKey: 'ENG-7' })).drafts.map((d) => d.id), r.drafts.map((d) => d.id));
  assert.deepEqual((await alice('listContractDrafts', { issueKey: 'ENG-8' })).drafts, [], 'drafts are per issue');
});

test('extract refuses: foreign attachment id, non-text file, missing account, binary, oversized, anonymous', async () => {
  fresh();
  const base = { issueKey: 'ENG-7', accountId: 'halcyon' };
  const wrongIssue = await alice('extractContract', { ...base, attachmentId: '9003' });
  assert.equal(wrongIssue.ok, false);
  assert.match(wrongIssue.errors[0], /No \.txt or \.md attachment 9003 on ENG-7/);
  assert.equal((await alice('extractContract', { ...base, attachmentId: '9002' })).ok, false, 'pdf is not offered');
  assert.match((await alice('extractContract', { issueKey: 'ENG-7', attachmentId: '9001' })).errors[0], /accountId is required/);
  site.attachments.set('9004', { issueKey: 'ENG-7', filename: 'bin.txt', text: 'Supplier shall\u0000deliver by 2027-01-01.' });
  assert.match((await alice('extractContract', { ...base, attachmentId: '9004' })).errors[0], /not a text file/);
  site.attachments.set('9005', { issueKey: 'ENG-7', filename: 'huge.txt', text: 'x', size: 5e6 });
  assert.match((await alice('extractContract', { ...base, attachmentId: '9005' })).errors[0], /limit is 200000/);
  assert.match((await alice('extractContract', { text: 'x'.repeat(200001), accountId: 'halcyon' })).errors[0], /200001 characters/);
  assert.equal((await alice('extractContract', { text: '   ', accountId: 'halcyon' })).ok, false);
  const anon = await as(null)('extractContract', { text: MSA, accountId: 'halcyon' });
  assert.equal(anon.ok, false);
  assert.equal([...mem._map.keys()].filter((k) => k.startsWith('draft:')).length, 0, 'nothing stored by any refusal');
});

test('Confirm: the draft becomes a commitment citing clause and quote, linked to the issue, drift runs now', async () => {
  fresh();
  const { drafts } = await alice('extractContract', { issueKey: 'ENG-7', attachmentId: '9001', accountId: 'halcyon', accountName: 'Halcyon Retail Group' });
  const sso = drafts.find((d) => d.candidate.sectionRef === '4.2');
  const r = await alice('confirmContractDraft', { draftId: sso.id });
  assert.equal(r.ok, true, JSON.stringify(r));
  const c = r.commitment;
  assert.deepEqual(
    { title: c.title, kind: c.kind, dueDate: c.dueDate, accountId: c.accountId, accountName: c.accountName, isDemo: c.isDemo },
    { title: 'Deliver the Single Sign-On (SAML) integration to Customer by 2027-03-31', kind: 'deliverable', dueDate: '2027-03-31',
      accountId: 'halcyon', accountName: 'Halcyon Retail Group', isDemo: false });
  assert.deepEqual(c.source, { type: 'contract', ref: JIRA_LABEL + ' §4.2',
    excerpt: 'Supplier shall deliver the Single Sign-On (SAML) integration to Customer by March 31, 2027.', url: null });
  assert.deepEqual(c.linkedWorkKeys, ['ENG-7']);
  assert.ok(r.health, 'health reported immediately');
  assert.ok(r.drift.some((d) => d.rule === 'OWNER_MISSING'), 'the engine ran on the confirmed commitment: ' + JSON.stringify(r.drift.map((d) => d.rule)));
  const ledger = await alice('getLedger');
  assert.deepEqual(ledger.commitments.map((x) => x.id), [c.id], 'only the confirmed clause is in the ledger');
  assert.equal((await alice('listContractDrafts', { issueKey: 'ENG-7' })).drafts.length, 11, 'the confirmed draft is gone');
  const created = ledger.receipts.find((x) => x.action === 'commitment-created');
  assert.match(created.detail, /source contract Halcyon-MSA\.md §4\.2, confirmed from extracted draft draft_/);
  assert.equal((await alice('verifyReceipts')).ok, true);
  // Confirming again, or extracting the same file again, never duplicates the clause.
  assert.equal((await alice('confirmContractDraft', { draftId: sso.id })).ok, false);
  const again = await alice('extractContract', { issueKey: 'ENG-7', attachmentId: '9001', accountId: 'halcyon', accountName: 'Halcyon Retail Group' });
  assert.equal(again.created, 0);
  assert.equal(again.inLedger, 1);
  assert.equal(again.drafts.length, 11);
  assert.equal((await alice('getLedger')).commitments.length, 1);
});

test('Confirm with a promised date fills a relative term; the renewal notice deadline follows the date', async () => {
  fresh();
  const { drafts } = await alice('extractContract', { text: MSA, label: 'MSA', accountId: 'halcyon' });
  const credit = drafts.find((d) => d.candidate.sectionRef === '3.2');
  assert.equal(credit.candidate.dueDate, null);
  assert.equal((await alice('confirmContractDraft', { draftId: credit.id, dueDate: 'next tuesday' })).ok, false, 'bad date refused, draft kept');
  assert.equal((await alice('listContractDrafts')).drafts.length, 12);
  const ok = await alice('confirmContractDraft', { draftId: credit.id, dueDate: '2027-02-12' });
  assert.equal(ok.commitment.dueDate, '2027-02-12');
  assert.deepEqual(ok.commitment.linkedWorkKeys, [], 'pasted text has no issue to link');
  assert.ok(ok.drift.some((d) => d.rule === 'SCOPE_MISSING'), 'an unlinked deliverable is flagged, not hidden');

  const renewal = drafts.find((d) => d.candidate.rule === 'RENEWAL_NOTICE');
  const r = await alice('confirmContractDraft', { draftId: renewal.id, dueDate: '2029-02-01' });
  assert.equal(r.commitment.kind, 'renewal');
  assert.equal(r.commitment.noticeByDate, '2028-12-03', 'edited renewal date moves the notice deadline (60 days)');
});

test('SLA draft confirms with the extracted target', async () => {
  fresh();
  const { drafts } = await alice('extractContract', { text: MSA, label: 'MSA', accountId: 'halcyon' });
  const sla = drafts.find((d) => d.candidate.sectionRef === '5.1');
  const r = await alice('confirmContractDraft', { draftId: sla.id });
  assert.equal(r.commitment.kind, 'sla');
  assert.deepEqual(r.commitment.sla, { metric: 'first-response', targetMinutes: 30, warnWithinMinutes: 8 });
});

test('Discard removes the draft, receipts it, and cannot be undone by anyone else', async () => {
  fresh();
  const { drafts } = await alice('extractContract', { text: MSA, accountId: 'halcyon' });
  const [d] = drafts;
  assert.equal((await bob('discardContractDraft', { draftId: d.id })).ok, false);
  assert.equal((await alice('discardContractDraft', { draftId: d.id })).ok, true);
  assert.equal((await alice('listContractDrafts')).drafts.length, 11);
  assert.equal((await alice('confirmContractDraft', { draftId: d.id })).ok, false);
  const last = (await alice('getLedger')).receipts.at(-1);
  assert.equal(last.action, 'contract-draft-discarded');
  assert.equal((await alice('getLedger')).commitments.length, 0);
});

test('drafts are private: another user sees none and cannot confirm one by id', async () => {
  fresh();
  const { drafts } = await alice('extractContract', { text: MSA, accountId: 'halcyon' });
  assert.deepEqual((await bob('listContractDrafts')).drafts, []);
  const r = await bob('confirmContractDraft', { draftId: drafts[0].id });
  assert.deepEqual(r, { ok: false, errors: ['draft not found'] });
  assert.deepEqual(await bob('confirmContractDraft', { draftId: 'draft_0000000000000000' }), r, 'a missing id answers the same');
  assert.equal((await as(null)('confirmContractDraft', { draftId: drafts[0].id })).ok, false);
  assert.equal((await bob('getLedger')).commitments.length, 0);
});

test('demo sample: extract needs no account or file, and confirmed clauses are DEMO and purgeable', async () => {
  fresh();
  const r = await alice('extractContract', { sample: true });
  assert.equal(r.drafts.length, 12);
  assert.equal(r.drafts[0].accountName, 'Halcyon Retail Group (demo)');
  const c = (await alice('confirmContractDraft', { draftId: r.drafts[3].id })).commitment;
  assert.equal(c.isDemo, true);
  assert.equal((await alice('purgeSeed')).purged, 1);
  assert.equal((await alice('getLedger')).commitments.length, 0);
});

test('more clauses than the cap: first 50 drafted, truncation reported', async () => {
  fresh();
  const many = Array.from({ length: 60 }, (_, i) => '1.' + (i + 1) + ' Supplier shall deliver module ' + (i + 1) + ' by 2027-03-01.').join('\n\n');
  const r = await alice('extractContract', { text: many, accountId: 'halcyon' });
  assert.equal(r.drafts.length, 50);
  assert.equal(r.found, 60);
  assert.equal(r.truncated, true);
});

test('a clause without a section number is drafted with the file name as its only reference', async () => {
  fresh();
  const r = await alice('extractContract', { text: 'Supplier shall deliver the pilot by 2027-03-01.', label: 'Order form.txt', accountId: 'halcyon' });
  assert.equal(r.drafts[0].candidate.ref, 'Order form.txt');
  assert.equal(r.drafts[0].candidate.sectionRef, null);
});

