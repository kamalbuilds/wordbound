// Marketplace (licensed) build: Forge passes context.license only for a paid
// app in production, or a dev install made with --license. An installation
// whose license is present but not active gets reduced functionality: every
// read works, every write is refused before it touches KVS or Jira. The
// unlisted judge app never gets a license object and must run in full.
// Needs: node --test --experimental-test-module-mocks (see package.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mem, site, index, jiraWrites } from './fake-forge.js';

const ME = 'judge-1';
const callLic = (license, functionKey, payload) => index.resolver(
  { call: { functionKey, payload }, context: { extension: {} } },
  license === undefined ? { principal: { accountId: ME } } : { principal: { accountId: ME }, license },
);
const snapshot = () => JSON.stringify([...mem._map.entries()].sort());

function freshSite() {
  mem._map.clear();
  site.projects = new Set(['DEMO', 'ENG']);
  site.writable = null;
  site.calls.length = 0; site.created.length = 0;
  site.beforeWrite = null; site.afterWrite = null;
}

const WRITES = [
  ['createCommitment', { title: 'x', accountName: 'Acme', kind: 'sla', promisedDate: '2026-01-01', clauseRef: 'S1' }],
  ['linkCommitment', { commitmentId: 'c', issueKey: 'ENG-1' }],
  ['importCommitments', { text: '[]', dryRun: false }],
  ['loadSeed', undefined],
  ['purgeSeed', undefined],
  ['generateProposal', { commitmentId: 'c', driftId: 'd' }],
  ['approveProposal', { proposalId: 'p' }],
  ['rejectProposal', { proposalId: 'p' }],
  ['extractContract', { text: 'Supplier shall deliver X by 2027-03-01.', accountId: 'acme' }],
  ['confirmContractDraft', { draftId: 'draft_x' }],
  ['discardContractDraft', { draftId: 'draft_x' }],
];

for (const [label, license] of [['inactive', { active: false }], ['malformed (no active flag)', {}]]) {
  test(`license ${label}: every write refused, nothing stored, no Jira write`, async () => {
    freshSite();
    const { proposalId } = await callLic(undefined, 'loadSeed');
    const before = snapshot();
    site.calls.length = 0;
    for (const [fn, payload] of WRITES) {
      const p = fn.endsWith('Proposal') && fn !== 'generateProposal' ? { proposalId } : payload;
      const r = await callLic(license, fn, p);
      assert.equal(r.ok, false, `${fn} must be refused`);
      assert.equal(r.unlicensed, true, fn);
      assert.deepEqual(r.errors, [index.UNLICENSED], fn);
    }
    assert.equal(snapshot(), before, 'KVS unchanged');
    assert.equal(jiraWrites().length, 0);

    const ledger = await callLic(license, 'getLedger');
    assert.ok(ledger.commitments.length > 0, 'reads still work');
    assert.equal((await callLic(license, 'verifyReceipts')).ok, true);
    const dry = await callLic(license, 'importCommitments', { text: '[]', dryRun: true });
    assert.notEqual(dry.unlicensed, true, 'dry-run import is a read');

    const action = await index.proposeCorrection({ commitmentId: ledger.commitments[0].id, summary: 's' }, { accountId: ME, license });
    assert.deepEqual(action, { error: index.UNLICENSED });
    assert.equal(snapshot(), before, 'Rovo/MCP propose-correction stored nothing');
  });
}

for (const [label, license] of [['absent (judge app, dev install)', undefined], ['active', { active: true }]]) {
  test(`license ${label}: seed, approve and agent proposal run in full`, async () => {
    freshSite();
    const { proposalId } = await callLic(license, 'loadSeed');
    const r = await callLic(license, 'approveProposal', { proposalId });
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(r.receipt.resultRef, 'jira:DEMO-900');
    const ledger = await callLic(license, 'getLedger');
    const action = await index.proposeCorrection({ commitmentId: ledger.commitments[0].id, summary: 's' },
      license === undefined ? { accountId: ME } : { accountId: ME, license });
    assert.equal(action.error, undefined, action.error);
    assert.equal(action.state, 'pending');
  });
}
