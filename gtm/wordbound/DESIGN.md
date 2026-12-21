# wordbound: design

What the user sees and does, screen by screen, and the visual system it uses.

## The core loop

Import or enter a signed commitment with its clause reference, let the deterministic engine check it against linked Jira and JSM work, read the finding with its citation, generate a proposal, approve it in the Approval Inbox, then verify the receipt chain.

## Screens

- Obligations ledger: one row per commitment with account, promised term, owner, linked work, signed source and derived health.
- At-Risk Queue: finding cards with severity, rule, clause citation next to the triggering fact, and Generate proposal.
- Approval Inbox: frozen payload and hash, Approve and execute, with the proposer unable to approve its own proposal.
- Audit Receipts: hash-chained receipts and Verify hash chain.
- Import and Demo: load or purge the labelled demo dataset.
- Issue panel: the commitments linked to the open issue.

## States (empty, loading, error, success)

- Empty ledger: offers Import and Demo to load the labelled demo dataset.
- UNKNOWN health: shown when work facts cannot be fetched, never a guessed verdict.
- Success: the notice reads "Approved and executed" with the receipt number and the created issue key.
- Failure: receipted the same way as success.

## Visual system

Forge UI Kit native components, per-commitment health badges, no aggregate score.
