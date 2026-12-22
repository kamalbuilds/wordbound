// "Extract from contract": pick a .txt/.md attachment on the current issue (or
// paste contract text), review each extracted obligation as a DRAFT with its
// verbatim quote and section, and Confirm it into the ledger. Shared by the
// issue panel and the Import & Demo tab. Extraction is deterministic (no AI,
// no egress); nothing is in the ledger until a human clicks Confirm.
import React, { useCallback, useEffect, useState } from 'react';
import {
  Text, Lozenge, SectionMessage, Button, Stack, Inline, Box, xcss,
  Form, FormSection, FormFooter, Label, Textfield, TextArea, Select, useForm,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { safeText } from './receipt-detail.js';

const card = xcss({
  borderColor: 'color.border', borderStyle: 'solid', borderWidth: 'border.width',
  borderRadius: 'border.radius', padding: 'space.150', width: '100%',
});

function DraftCard({ draft, busy, onConfirm, onDiscard }) {
  const c = draft.candidate;
  const { handleSubmit, register, getFieldId } = useForm();
  const submit = handleSubmit((data) => onConfirm(draft, data.dueDate));
  const dated = c.kind !== 'sla';
  return (
    <Box xcss={card}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <Lozenge appearance="new">DRAFT</Lozenge>
          <Text>{safeText(c.title)}{draft.isSample ? ' (DEMO)' : ''}</Text>
        </Inline>
        <Text>{safeText(c.ref)} · {safeText(c.term)} · {safeText(draft.accountName)}</Text>
        <Text>Contract says: “{safeText(c.quote)}”</Text>
        {c.note ? <SectionMessage appearance="info"><Text>{safeText(c.note)}</Text></SectionMessage> : null}
        <Form onSubmit={submit}>
          {dated ? (
            <FormSection>
              <Label labelFor={getFieldId('dueDate')}>
                {c.notice ? 'Renewal date' : 'Promised date'} (YYYY-MM-DD)
              </Label>
              <Textfield {...register('dueDate')} />
              <Text>
                {c.dueDate ? 'From the contract: ' + c.dueDate + '. Leave blank to keep it.' : 'No calendar date in the contract. Enter one, or confirm without.'}
                {c.notice ? ' The notice deadline follows the date.' : ''}
              </Text>
            </FormSection>
          ) : null}
          <FormFooter>
            <Button appearance="primary" type="submit" isDisabled={busy}>Confirm and check drift</Button>
            <Button isDisabled={busy} onClick={() => onDiscard(draft)}>Discard</Button>
          </FormFooter>
        </Form>
      </Stack>
    </Box>
  );
}

function ExtractForm({ issueKey, attachments, busy, onRun }) {
  const { handleSubmit, register, getFieldId } = useForm();
  const submit = handleSubmit((data) => {
    // A Select inside a Form answers with its option object.
    const picked = data.attachment && typeof data.attachment === 'object' ? data.attachment.value : data.attachment;
    onRun({ attachmentId: picked || undefined, text: data.text, label: data.label,
      accountId: data.accountId, accountName: data.accountName });
  });
  return (
    <Form onSubmit={submit}>
      <FormSection>
        {issueKey ? (
          attachments && attachments.length ? (
            <>
              <Label labelFor={getFieldId('attachment')}>Contract attachment on {safeText(issueKey)} (.txt or .md)</Label>
              <Select
                {...register('attachment')}
                options={attachments.map((a) => ({ label: safeText(a.filename) + ' (' + a.size + ' bytes)', value: a.id }))}
              />
            </>
          ) : (
            <Text>{attachments ? 'No .txt or .md attachment on ' + safeText(issueKey) + '. Attach the contract text, or paste it below.' : 'Reading attachments…'}</Text>
          )
        ) : null}
        <Label labelFor={getFieldId('text')}>{issueKey ? 'Or paste contract text' : 'Paste contract text'}</Label>
        <TextArea {...register('text')} />
        <Label labelFor={getFieldId('label')}>Document name (cited in each clause reference)</Label>
        <Textfield {...register('label')} />
        <Label labelFor={getFieldId('accountId')}>Customer account ID</Label>
        <Textfield {...register('accountId')} />
        <Label labelFor={getFieldId('accountName')}>Customer account name</Label>
        <Textfield {...register('accountName')} />
      </FormSection>
      <FormFooter>
        <Button appearance="primary" type="submit" isDisabled={busy}>Extract draft obligations</Button>
      </FormFooter>
    </Form>
  );
}

export function ContractImport({ issueKey = null, onChange }) {
  const [drafts, setDrafts] = useState(null);
  const [attachments, setAttachments] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);

  const fail = (e) => setNotice({ appearance: 'error', text: e.message || 'action failed' });
  const loadDrafts = useCallback(async () => {
    const r = await invoke('listContractDrafts', { issueKey });
    setDrafts(r.drafts || []);
  }, [issueKey]);
  useEffect(() => {
    loadDrafts().catch(fail);
    if (!issueKey) return;
    invoke('listContractAttachments', { issueKey })
      .then((r) => {
        setAttachments(r.ok ? r.attachments : []);
        if (!r.ok) setNotice({ appearance: 'warning', text: (r.errors || []).join('; ') });
      })
      .catch(fail);
  }, [issueKey, loadDrafts]);

  const guarded = async (fn) => {
    setBusy(true); setNotice(null);
    try { await fn(); } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const run = (payload) => guarded(async () => {
    const r = await invoke('extractContract', { issueKey, ...payload });
    if (!r.ok) { setNotice({ appearance: 'error', text: (r.errors || ['extraction failed']).join('; ') }); return; }
    setNotice(r.found === 0
      ? { appearance: 'info', text: 'No obligation clauses matched. Wordbound reads "shall deliver ... by <date>", "within N days", response and resolution times, and renewal notice periods.' }
      : { appearance: 'success',
        text: r.found + ' candidate obligation(s): ' + r.created + ' new draft(s)'
          + (r.inLedger ? ', ' + r.inLedger + ' already in the ledger' : '')
          + (r.truncated ? ', first ' + (r.drafts.length + r.inLedger) + ' shown' : '')
          + '. Nothing is in the ledger until you confirm.' });
    await loadDrafts();
  });

  const confirm = (draft, dueDate) => guarded(async () => {
    const r = await invoke('confirmContractDraft', { draftId: draft.id, dueDate });
    if (!r.ok) { setNotice({ appearance: 'error', text: (r.errors || ['confirm failed']).join('; ') }); return; }
    setNotice({ appearance: 'success',
      text: 'Confirmed into the ledger. Immediate drift check: ' + r.health
        + (r.drift && r.drift.length ? ' (' + r.drift.map((d) => d.rule).join(', ') + ')' : ' (no drift)') });
    await loadDrafts();
    if (onChange) onChange();
  });

  const discard = (draft) => guarded(async () => {
    const r = await invoke('discardContractDraft', { draftId: draft.id });
    if (!r.ok) { setNotice({ appearance: 'error', text: (r.errors || ['discard failed']).join('; ') }); return; }
    setNotice({ appearance: 'info', text: 'Draft discarded and receipted.' });
    await loadDrafts();
  });

  return (
    <Stack space="space.200">
      <Text>
        Deterministic extraction: no AI, nothing leaves Jira. Each clause arrives as a draft with its
        verbatim quote and section number, and enters the ledger only when you confirm it.
      </Text>
      <ExtractForm issueKey={issueKey} attachments={attachments} busy={busy} onRun={run} />
      <Button isDisabled={busy} onClick={() => run({ sample: true })}>Try the demo MSA excerpt</Button>
      {notice ? <SectionMessage appearance={notice.appearance}><Text>{safeText(notice.text)}</Text></SectionMessage> : null}
      {drafts && drafts.length === 0 ? <Text>No draft obligations waiting for review.</Text> : null}
      {(drafts || []).map((d) => (
        <DraftCard key={d.id} draft={d} busy={busy} onConfirm={confirm} onDiscard={discard} />
      ))}
    </Stack>
  );
}
