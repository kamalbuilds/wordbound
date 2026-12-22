// Wordbound issue panel (UI Kit native): NOT deployed.
// Shows signed obligations linked to this issue, conflict warnings with
// clause citations, and a link-a-commitment path. Empty/loading/error
// states included; invisible accounts never reach this surface.
import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Text, Heading, Lozenge, SectionMessage, Button, Stack, Inline, Box, xcss,
  Form, FormSection, FormFooter, Label, Textfield, useForm,
} from '@forge/react';
import { invoke, view } from '@forge/bridge';
import { evidenceLine, safeText } from './receipt-detail.js';
import { ContractImport } from './contract-import.jsx';

const HEALTH = {
  kept: { appearance: 'success', label: 'KEPT' },
  at_risk: { appearance: 'moved', label: 'AT RISK' },
  breached: { appearance: 'removed', label: 'BREACHED' },
  unknown: { appearance: 'default', label: 'UNKNOWN' },
  fulfilled: { appearance: 'success', label: 'FULFILLED' },
};

const card = xcss({
  borderColor: 'color.border', borderStyle: 'solid', borderWidth: 'border.width',
  borderRadius: 'border.radius', padding: 'space.150', width: '100%',
});

function LinkForm({ issueKey, commitments, onDone }) {
  const { handleSubmit, register, getFieldId } = useForm();
  const [error, setError] = useState(null);
  const submit = handleSubmit(async (data) => {
    setError(null);
    let result;
    try { result = await invoke('linkCommitment', { commitmentId: data.commitmentId, issueKey }); }
    catch (e) { setError(e.message || 'link failed'); return; }
    if (!result.ok) { setError((result.errors || ['link failed']).join('; ')); return; }
    onDone();
  });
  return (
    <Form onSubmit={submit}>
      <FormSection>
        {error ? <SectionMessage appearance="error"><Text>{safeText(error)}</Text></SectionMessage> : null}
        <Label labelFor={getFieldId('commitmentId')}>Commitment ID to link to {safeText(issueKey || '')}</Label>
        <Textfield {...register('commitmentId')} />
        <Text>
          Known commitments: {commitments.length
            ? commitments.map((c) => `${c.id} (${safeText(c.title)})`).join(' · ')
            : 'none yet: create one on the Wordbound Obligations page.'}
        </Text>
      </FormSection>
      <FormFooter>
        <Button appearance="primary" type="submit">Link commitment</Button>
      </FormFooter>
    </Form>
  );
}

const App = () => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [issueKey, setIssueKey] = useState(null);
  const [linking, setLinking] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const ctx = await view.getContext();
      const key = ctx?.extension?.issue?.key;
      setIssueKey(key);
      setData(await invoke('getIssuePanel', { issueKey: key }));
    } catch (e) {
      setError(e.message || 'Failed to load obligations for this issue');
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (error) {
    return (
      <>
        <SectionMessage appearance="error"><Text>{safeText(error)}</Text></SectionMessage>
        <Button onClick={load}>Retry</Button>
      </>
    );
  }
  if (!data) return <Text>Loading signed obligations on this issue…</Text>;

  return (
    <Stack space="space.200">
      <Heading>Signed obligations on this issue</Heading>
      {data.workFetchError ? (
        <SectionMessage appearance="warning">
          <Text>Jira work facts unavailable; health may show UNKNOWN rather than a guessed verdict.</Text>
        </SectionMessage>
      ) : null}
      {data.rows.length === 0 ? (
        <Text>
          No signed commitments linked to {safeText(issueKey || 'this issue')}. If this work delivers a
          contract, SOW, or SLA promise, link it so drift is caught before the customer notices.
        </Text>
      ) : data.rows.map(({ commitment: c, health, drift }) => {
        const h = HEALTH[health] || HEALTH.unknown;
        return (
          <Box key={c.id} xcss={card}>
            <Stack space="space.100">
            <Inline space="space.100" alignBlock="center">
              <Lozenge appearance={h.appearance}>{h.label}</Lozenge>
              <Text>{safeText(c.title)}{c.isDemo ? ' (DEMO)' : ''}</Text>
            </Inline>
            <Text>
              {safeText(c.accountName || c.accountId)} ·{' '}
              {c.source?.ref ? `${c.source.type} ${safeText(c.source.ref)}` : 'unverified source'} ·{' '}
              promised {c.dueDate || (c.sla ? `${safeText(c.sla.metric)} ≤ ${c.sla.targetMinutes}m` : 'n/a')}
            </Text>
            {(drift || []).map((d) => (
              <SectionMessage key={d.id} appearance={d.severity === 'low' ? 'info' : 'warning'}>
                <Text>{d.rule}: {safeText(d.proposedAction.summary)}</Text>
                <Text>
                  Evidence: {evidenceLine(d)}
                </Text>
              </SectionMessage>
            ))}
            </Stack>
          </Box>
        );
      })}
      {linking ? (
        <LinkForm
          issueKey={issueKey}
          commitments={data.allCommitments || []}
          onDone={() => { setLinking(false); load(); }}
        />
      ) : (
        <Button onClick={() => setLinking(true)}>Link a commitment</Button>
      )}
      <Heading>Extract obligations from a contract</Heading>
      <ContractImport issueKey={issueKey} onChange={load} />
    </Stack>
  );
};

ForgeReconciler.render(<App />);
