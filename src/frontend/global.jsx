// Wordbound global page (UI Kit native, render: native): NOT deployed.
// Tabs: Obligations Ledger | At-Risk Queue | Approval Inbox |
//       Audit Receipts | Import & Demo
// Design rules: no aggregate health score anywhere; every verdict cites a
// signed clause + a Jira/JSM fact; demo data always badged; empty /
// loading / error states on every surface; permission-denied data simply
// never arrives from the resolver (no account-name leakage).
// Component APIs per developer.atlassian.com UI Kit docs (Form/useForm/
// Textfield/Modal verified 17 Dec 2026). TODO(live-site): visual QA of
// DynamicTable/Lozenge/Tabs props against @forge/react v11 on dev site.
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Text, Heading, DynamicTable, Lozenge, Button, Tabs, Tab, TabList, TabPanel, SectionMessage,
  Stack, Inline, Box, xcss,
  Form, FormSection, FormFooter, Label, Textfield, useForm,
  Modal, ModalBody, ModalFooter, ModalHeader, ModalTitle, ModalTransition,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { receiptDetail, explainLine, approverLine, safeText, totalsLine, driftMoneyLine } from './receipt-detail.js';
import { ContractImport } from './contract-import.jsx';

const HEALTH = {
  kept: { appearance: 'success', label: 'KEPT' },
  at_risk: { appearance: 'moved', label: 'AT RISK' },
  breached: { appearance: 'removed', label: 'BREACHED' },
  unknown: { appearance: 'default', label: 'UNKNOWN' },
  fulfilled: { appearance: 'success', label: 'FULFILLED' },
};
// UI Kit lays sibling nodes of a TabPanel side by side; one Stack per panel and
// one bordered Box per card keeps every card a full-width vertical block.
const card = xcss({
  borderColor: 'color.border', borderStyle: 'solid', borderWidth: 'border.width',
  borderRadius: 'border.radius', padding: 'space.200', width: '100%',
});
const Col = ({ children }) => <Stack space="space.200">{children}</Stack>;
const SEVERITY = { critical: 'removed', high: 'removed', medium: 'moved', low: 'default' };

const healthLozenge = (health) => {
  const h = HEALTH[health] || { appearance: 'default', label: String(health || 'unknown').toUpperCase() };
  return <Lozenge appearance={h.appearance}>{h.label}</Lozenge>;
};

const termOf = (c) => c.dueDate
  ? `by ${c.dueDate}`
  : c.sla ? `${safeText(c.sla.metric)} ≤ ${c.sla.targetMinutes}m` : 'n/a';

function CreateCommitmentForm({ onDone }) {
  const { handleSubmit, register, getFieldId } = useForm();
  const [error, setError] = useState(null);
  const submit = handleSubmit(async (data) => {
    setError(null);
    let result;
    try { result = await invoke('createCommitment', data); }
    catch (e) { setError(e.message || 'create failed'); return; }
    if (!result.ok) { setError((result.errors || ['create failed']).join('; ')); return; }
    onDone(result);
  });
  const field = (name, label, helper) => (
    <>
      <Label labelFor={getFieldId(name)}>{label}</Label>
      <Textfield {...register(name)} />
      {helper ? <Text>{helper}</Text> : null}
    </>
  );
  return (
    <Form onSubmit={submit}>
      <FormSection>
        {error ? <SectionMessage appearance="error"><Text>{safeText(error)}</Text></SectionMessage> : null}
        {field('title', 'Signed obligation', 'e.g. SSO (SAML) live for Acme')}
        {field('accountId', 'Account ID', 'Customer account identifier, e.g. acme')}
        {field('accountName', 'Account name')}
        {field('kind', 'Kind', 'deliverable | sla | renewal | feature | reporting | staffing')}
        {field('dueDate', 'Promised date (YYYY-MM-DD)')}
        {field('sourceType', 'Source type', 'contract | sow | sla_exhibit | order_form | amendment')}
        {field('sourceRef', 'Clause reference', 'e.g. SOW-2026-114 §3.2: without it the obligation is flagged unverified')}
        {field('ownerAccountId', 'Owner account ID')}
        {field('linkedWorkKeys', 'Linked Jira keys', 'Semicolon-separated, e.g. ENG-123; ENG-124')}
        {field('noticeByDate', 'Notice-by date (renewals, YYYY-MM-DD)')}
        {field('contractValue', 'Contract value (optional)', 'Amount at stake if the promise slips, e.g. 480000')}
        {field('slaCreditPerBreach', 'SLA credit per breach (optional)', 'Credit owed per breached SLA request, e.g. 7500')}
        {field('currency', 'Currency (optional)', '3-letter code, default USD')}
      </FormSection>
      <FormFooter>
        <Button appearance="primary" type="submit">Create and check drift now</Button>
      </FormFooter>
    </Form>
  );
}

function ImportForm({ onDone }) {
  const { handleSubmit, register, getFieldId } = useForm();
  const [result, setResult] = useState(null);
  const submit = (dryRun) => handleSubmit(async (data) => {
    let r;
    try { r = await invoke('importCommitments', { text: data.text, dryRun }); }
    catch (e) { r = { dryRun, created: [], errors: [e.message || 'import failed'] }; }
    setResult(r);
    if (!dryRun && r.created?.length) onDone();
  });
  return (
    <>
      <Text>
        Paste CSV or JSON. CSV header: title,accountId,accountName,kind,dueDate,sourceType,
        sourceRef,ownerAccountId,linkedWorkKeys,noticeByDate,slaMetric,slaTargetMinutes,
        contractValue,slaCreditPerBreach,currency (linkedWorkKeys semicolon-separated; the
        last three are optional and drive the Value at risk headline). Dry-run validates without saving.
      </Text>
      <Form onSubmit={submit(false)}>
        <FormSection>
          <Label labelFor={getFieldId('text')}>Commitment register (CSV or JSON)</Label>
          <Textfield {...register('text')} />
        </FormSection>
        <FormFooter>
          <Button type="submit">Import</Button>
        </FormFooter>
      </Form>
      <Button onClick={() => submit(true)()}>Validate only (dry run)</Button>
      {result ? (
        <SectionMessage appearance={result.errors?.length ? 'warning' : 'success'}>
          <Text>
            {result.dryRun ? 'Dry run: ' : ''}{result.created?.length || 0} valid
            {result.errors?.length ? `; errors: ${safeText(result.errors.join(' | '))}` : '; no errors.'}
          </Text>
        </SectionMessage>
      ) : null}
    </>
  );
}

const App = () => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState(null);
  const [chainResult, setChainResult] = useState(null);

  const load = useCallback(async () => {
    setError(null);
    try { setData(await invoke('getLedger')); }
    catch (e) { setError(e.message || 'Failed to load obligations'); }
  }, []);
  useEffect(() => { load(); }, [load]);

  // Suggested approver per obligation on an At-Risk card or a pending proposal.
  const [approvers, setApprovers] = useState({});
  useEffect(() => {
    if (!data) return;
    const ids = [...new Set([...data.drift, ...(data.proposals || []).filter((p) => p.state === 'pending')].map((x) => x.commitmentId))];
    if (!ids.length) return;
    const unknown = (reason) => ({ status: 'UNKNOWN', reason });
    invoke('suggestApprovers', { commitmentIds: ids })
      .then((res) => setApprovers(Object.fromEntries(ids.map((id) => [id, res[id] || unknown('Not looked up (too many obligations at once).')]))))
      .catch((e) => setApprovers(Object.fromEntries(ids.map((id) => [id, unknown(`lookup failed: ${e.message || 'error'}`)]))));
  }, [data]);

  const act = async (fn, successMessage) => {
    setBusy(true); setNotice(null);
    try {
      const result = await fn();
      if (result && result.ok === false) {
        setNotice({ appearance: 'error', text: (result.errors || ['action failed']).join('; ') });
      } else if (successMessage) {
        setNotice({ appearance: 'success', text: successMessage(result) });
      }
      await load();
      return result;
    } catch (e) {
      setNotice({ appearance: 'error', text: e.message || 'action failed' });
    } finally { setBusy(false); }
  };

  if (error) {
    return (
      <>
        <Heading>Wordbound: signed obligations, bound to the work</Heading>
        <SectionMessage appearance="error">
          <Text>Could not load obligations: {safeText(error)}</Text>
        </SectionMessage>
        <Button appearance="primary" onClick={load}>Retry</Button>
      </>
    );
  }
  if (!data) return <Text>Loading obligations…</Text>;

  const pending = (data.proposals || []).filter((p) => p.state === 'pending');
  const decided = (data.proposals || []).filter((p) => p.state !== 'pending');

  return (
    <>
      <Heading>Wordbound: signed obligations, bound to the work</Heading>
      <Text>
        We start from what you signed, not what someone said. Drift verdicts are deterministic
        and cite the clause; corrections need human approval and leave an audit receipt.
        {data.lastScan ? ` Last hourly scan: ${data.lastScan.at} (${data.drift.length} open drift now).` : ''}
      </Text>
      <Box xcss={card}>
        <Stack space="space.050">
          <Heading>Value at risk</Heading>
          {Object.keys(data.valueAtRisk || {}).length ? (
            <>
              <Heading>{totalsLine(data.valueAtRisk)}</Heading>
              <Text>
                Contract value of obligations with open drift, plus SLA credit owed on forecast breaches.
                Each obligation counts once. Figures come from the signed terms on each commitment.
              </Text>
            </>
          ) : (
            <Text>
              {data.drift.length
                ? 'Nothing quantified: drifting obligations carry no contract value or SLA credit. Add them on the commitment or in the import.'
                : 'No open drift, so nothing at risk.'}
            </Text>
          )}
        </Stack>
      </Box>
      {data.workFetchError ? (
        <SectionMessage appearance="warning">
          <Text>
            Jira work facts unavailable ({safeText(data.workFetchError)}). Affected obligations show
            UNKNOWN rather than a guessed verdict.
          </Text>
        </SectionMessage>
      ) : null}
      {notice ? (
        <SectionMessage appearance={notice.appearance}><Text>{notice.appearance === 'success' ? notice.text : safeText(notice.text)}</Text></SectionMessage>
      ) : null}

      <Tabs id="wordbound-tabs">
        <TabList>
          <Tab>Obligations Ledger</Tab>
          <Tab>{`At-Risk Queue (${data.drift.length})`}</Tab>
          <Tab>{`Approval Inbox (${pending.length})`}</Tab>
          <Tab>Audit Receipts</Tab>
          <Tab>Import & Demo</Tab>
        </TabList>
        <TabPanel>
          <Col>
          {data.commitments.length === 0 ? (
            <>
              <Text>
                No commitments yet. Create your first signed obligation, import your contract
                register, or load the labelled demo dataset (Import &amp; Demo tab).
              </Text>
              <Button appearance="primary" onClick={() => setCreating(true)}>New commitment</Button>
            </>
          ) : (
            <>
              <DynamicTable
                head={{ cells: [
                  { key: 'h', content: 'Health' }, { key: 't', content: 'Commitment' },
                  { key: 'a', content: 'Account' }, { key: 'c', content: 'Signed clause' },
                  { key: 'd', content: 'Promised term' }, { key: 'w', content: 'Linked work' },
                  { key: 'v', content: '' },
                ] }}
                rows={data.commitments.map((c) => ({
                  key: c.id,
                  cells: [
                    { key: 'h', content: healthLozenge(c.health) },
                    { key: 't', content: safeText(c.title) + (c.isDemo ? ' (DEMO)' : '') },
                    { key: 'a', content: safeText(c.accountName || c.accountId) },
                    { key: 'c', content: c.source?.ref ? `${c.source.type} ${safeText(c.source.ref)}` : 'unverified' },
                    { key: 'd', content: termOf(c) },
                    { key: 'w', content: (c.linkedWorkKeys || []).join(', ') || 'none' },
                    { key: 'v', content: <Button onClick={() => setSelected(c)}>Detail</Button> },
                  ],
                }))}
              />
              <Button appearance="primary" onClick={() => setCreating(true)}>New commitment</Button>
            </>
          )}
          </Col>
        </TabPanel>

        <TabPanel>
          <Col>
          {data.drift.length === 0 ? (
            <Text>No drift detected at last check. Wordbound re-checks hourly and on every load.</Text>
          ) : data.drift.map((d) => (
            <Box key={d.id} xcss={card}>
              <Stack space="space.100">
                <Inline space="space.100" alignBlock="center">
                  <Lozenge appearance={SEVERITY[d.severity] || 'default'}>
                    {d.severity.toUpperCase()} · {d.rule}
                  </Lozenge>
                  <Text>{safeText(d.title)}</Text>
                </Inline>
                <Text>{safeText(d.proposedAction.summary)}</Text>
                {driftMoneyLine(d) ? <Text>{driftMoneyLine(d)}</Text> : null}
                <Text>
                  {explainLine(d)}
                </Text>
                <Text>{approverLine(approvers[d.commitmentId])}</Text>
                <Inline>
                  <Button
                    isDisabled={busy}
                    onClick={() => act(
                      () => invoke('generateProposal', { commitmentId: d.commitmentId, driftId: d.id }),
                      () => 'Proposal created in the Approval Inbox. Nothing in Jira has changed yet.',
                    )}
                  >
                    Generate proposal
                  </Button>
                </Inline>
              </Stack>
            </Box>
          ))}
          </Col>
        </TabPanel>

        <TabPanel>
          <Col>
          {pending.length === 0 ? (
            <Text>Nothing awaiting your approval. Generate a proposal from the At-Risk Queue, or ask the Wordbound Rovo agent.</Text>
          ) : pending.map((p) => (
            <Box key={p.id} xcss={card}>
              <Stack space="space.100">
              <Heading>{safeText(p.title)}{p.isDemo ? ' (DEMO)' : ''}</Heading>
              <Text>Proposed by {p.proposedBy} · expires {p.expiresAt} · payload hash {p.payloadHash.slice(0, 12)}…</Text>
              <Text>Action ({p.payload.actionType}): {safeText(p.payload.summary)}</Text>
              <Text>
                Clause: {p.payload.clauseRef ? `${p.payload.sourceType} ${safeText(p.payload.clauseRef)}` : 'unverified'}
                {' '}· Linked work: {(p.payload.linkedWorkKeys || []).join(', ') || 'none'}
              </Text>
              <Text>{safeText(p.rationale)}</Text>
              <Text>{approverLine(approvers[p.commitmentId])}</Text>
              <Inline space="space.100">
                <Button
                  appearance="primary" isDisabled={busy}
                  onClick={() => act(
                    () => invoke('approveProposal', { proposalId: p.id }),
                    (r) => `Approved and executed. Receipt #${r.receipt.seq} · ${safeText(r.receipt.resultRef || '')}`,
                  )}
                >
                  Approve and execute
                </Button>
                <Button
                  isDisabled={busy}
                  onClick={() => act(
                    () => invoke('rejectProposal', { proposalId: p.id }),
                    (r) => `Rejected. Receipt #${r.receipt.seq} recorded.`,
                  )}
                >
                  Reject
                </Button>
              </Inline>
              </Stack>
            </Box>
          ))}
          {decided.length ? <Heading>Recently decided</Heading> : null}
          {decided.slice(0, 10).map((p) => (
            <Text key={p.id}>
              {p.state.toUpperCase()} · {safeText(p.title)} · {safeText(p.payload.summary)}
              {p.resultRef ? ` · ${safeText(p.resultRef)}` : ''}
            </Text>
          ))}
          </Col>
        </TabPanel>

        <TabPanel>
          <Col>
          {(data.receipts || []).length === 0 ? (
            <Text>Receipts appear here after the first commitment, proposal, or decision. Every receipt is hash-chained to the previous one.</Text>
          ) : (
            <>
              <DynamicTable
                head={{ cells: [
                  { key: 's', content: '#' }, { key: 'a', content: 'Action' },
                  { key: 'w', content: 'When' }, { key: 'd', content: 'Detail' },
                  { key: 'h', content: 'Hash' },
                ] }}
                rows={[...data.receipts].reverse().map((r) => ({
                  key: String(r.seq),
                  cells: [
                    { key: 's', content: String(r.seq) },
                    { key: 'a', content: r.action },
                    { key: 'w', content: r.at },
                    { key: 'd', content: receiptDetail(r) },
                    { key: 'h', content: `${r.hash.slice(0, 12)}…` },
                  ],
                }))}
              />
              <Button onClick={async () => {
                setChainResult(null);
                try { setChainResult(await invoke('verifyReceipts')); }
                catch (e) { setNotice({ appearance: 'error', text: e.message || 'action failed' }); }
              }}>
                Verify hash chain
              </Button>
              {chainResult ? (
                <SectionMessage appearance={chainResult.ok ? 'success' : 'error'}>
                  <Text>
                    {chainResult.ok
                      ? `Chain verified: ${chainResult.receipts} receipts, head ${chainResult.headHash.slice(0, 16)}…`
                      : `Chain broken at receipt #${chainResult.atSeq}: ${chainResult.reason}`}
                  </Text>
                </SectionMessage>
              ) : null}
            </>
          )}
          </Col>
        </TabPanel>

        <TabPanel>
          <Col>
          <Heading>Import your contract register</Heading>
          <ImportForm onDone={load} />
          <Heading>Extract from contract</Heading>
          <ContractImport onChange={load} />
          <Heading>Demo dataset</Heading>
          <Text>
            Fictional, clearly labelled demo commitments with relative dates, so drift fires
            whenever you test. Purge removes them; your own commitments are untouched.
          </Text>
          <Inline space="space.100">
            <Button isDisabled={busy} onClick={() => act(
              () => invoke('loadSeed'),
              (r) => `Demo dataset loaded (${r.loaded} commitments, one pending proposal in the Approval Inbox).`,
            )}>
              Load demo dataset
            </Button>
            <Button isDisabled={busy} onClick={() => act(
              () => invoke('purgeSeed'),
              (r) => `Demo dataset purged (${r.purged} commitments removed).`,
            )}>
              Purge demo dataset
            </Button>
          </Inline>
          <Heading>Teamwork Graph connector</Heading>
          <Text>
            {data.connector?.connectionId
              ? `Connected (${safeText(data.connector.connectionId)}): ${data.connector.ingested ?? data.connector.objectCount ?? 0} obligation objects accepted, ${data.connector.rejectedCount ?? 0} rejected${data.connector.syncError ? `, last sync error: ${safeText(data.connector.syncError)}` : ''}, metadata only.`
              : 'Not configured. An admin can connect it in Atlassian Administration → Apps → Connected apps → Wordbound → Connections. The ledger, drift checks, approvals and receipts work without it.'}
            {' '}Ingested data is workspace-visible, so Wordbound sends obligation metadata only,
            never clause excerpts or source links. Title and account name are sent as entered.
          </Text>
          <Button isDisabled={busy} onClick={() => act(
            () => invoke('syncGraph'),
            (r) => `Teamwork Graph sync: ${r.accepted} accepted, ${r.rejected.length} rejected, ${r.deleted} removed, ${r.skipped.length} skipped.`,
          )}>
            Sync to Teamwork Graph
          </Button>
          </Col>
        </TabPanel>
      </Tabs>

      <ModalTransition>
        {creating ? (
          <Modal onClose={() => setCreating(false)}>
            <ModalHeader><ModalTitle>New signed commitment</ModalTitle></ModalHeader>
            <ModalBody>
              <CreateCommitmentForm onDone={(result) => {
                setCreating(false);
                setNotice({
                  appearance: 'success',
                  text: `Created. Immediate drift check: ${result.health}`
                    + (result.drift?.length ? ` (${result.drift.map((d) => d.rule).join(', ')})` : ' (no drift)'),
                });
                load();
              }} />
            </ModalBody>
            <ModalFooter>
              <Button onClick={() => setCreating(false)}>Cancel</Button>
            </ModalFooter>
          </Modal>
        ) : null}
        {selected ? (
          <Modal onClose={() => setSelected(null)}>
            <ModalHeader><ModalTitle>{safeText(selected.title)}{selected.isDemo ? ' (DEMO)' : ''}</ModalTitle></ModalHeader>
            <ModalBody>
              {healthLozenge(selected.health)}
              <Text>Account: {safeText(selected.accountName || selected.accountId)} · Kind: {selected.kind} · Status: {selected.status}</Text>
              <Text>
                Signed source: {selected.source?.ref
                  ? `${selected.source.type} ${safeText(selected.source.ref)}` : 'unverified: no clause reference'}
              </Text>
              {selected.source?.excerpt ? <Text>Clause excerpt (stored in Forge only): “{safeText(selected.source.excerpt)}”</Text> : null}
              <Text>Promised term: {termOf(selected)}{selected.noticeByDate ? ` · notice by ${selected.noticeByDate}` : ''}</Text>
              <Text>Owner: {safeText(selected.ownerAccountId || 'none recorded')} · Linked work: {(selected.linkedWorkKeys || []).join(', ') || 'none'}</Text>
              {(selected.drift || []).length === 0
                ? <Text>No open drift for this commitment.</Text>
                : selected.drift.map((d) => (
                  <SectionMessage key={d.id} appearance={d.severity === 'low' ? 'info' : 'warning'}>
                    <Text>{d.rule} ({d.severity}): {safeText(d.proposedAction.summary)}</Text>
                    <Text>{explainLine(d)}</Text>
                  </SectionMessage>
                ))}
            </ModalBody>
            <ModalFooter>
              <Button isDisabled={busy} onClick={() => act(
                () => invoke('removeCommitment', { commitmentId: selected.id }),
                () => { setSelected(null); return 'Commitment removed from the ledger. Its receipts stay in the audit trail.'; },
              )}>Remove commitment</Button>
              <Button onClick={() => setSelected(null)}>Close</Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>
    </>
  );
};

ForgeReconciler.render(<App />);
