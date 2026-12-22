# Wordbound

**Catches the Jira work that will miss a signed customer promise, and shows what it costs.**

Wordbound is an Atlassian Forge app for Jira and Jira Service Management. It keeps a ledger of what your company signed, watches the linked work for drift with a deterministic engine, and routes every corrective action through human approval. Every decision lands in a hash-chained audit receipt.

Guardrails stop work that breaks a promise. Wordbound catches the work that fails to deliver one: the issue that is still open, or due a week after the date in the contract, with the dollars attached.

Wordbound opens on the clause the delivery work just broke and the money that rides on it: a promised SSO date has slipped past the contract, and the page shows the dollars at risk. Jira only changes through a correction a human approved and a receipt can prove.

Install: https://developer.atlassian.com/console/install/6ab85cf3-7ade-47d4-ab18-80817e927868?signature=AYABePXaytCj8iotXnQcLAGsXx0AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBbQzG9DF%2F3Ya3AX7mdMYLAQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDNidTCPqmDly%2FKf8QQIBEIA7A8HYzGWNo91AIL%2B6yNKQDmEn39e%2FM2L0OBOLfvjBq3eAK0RErNtusGMy%2BtkGfcOEavQ8yK2M8zw%2BU%2FcAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGHaswS6aFuT9yX9AL%2BbFxjAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMJAJ%2FBH9UhwCGPf6bAgEQgDue9VNCLKZz0pMVSaGyMy4LCyejgbcY8tufPNSrm%2B0lAN6yIYImWrKMLePvJ60g1ykAiuywHwoFx4ZYFgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAaCjmsJo3lc7rjMQXiwwTL4AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyN5vgskpvQtGs8SrQCARCAO6GtNKRUo5MMuNGcSc720pbh0%2Bj1ANeb7w2e8XOIZ74vzscOI%2BXH%2F2xwYtCqblvLPmbCp96Mw9vc8E8UAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJDb4gMC%2BE%2BYxzsl7joPNBv%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLDFC2H49wCix4G4Qzuyf1KUY%2BprmKy6uQhcAun2CpBsRwaaHDnidrGF6Hv09ESQ6K%2FFQaxHuPOZjWCk%2FqGE9XEGtY%3D&product=jira | App ID: ari:cloud:ecosystem::app/6ab85cf3-7ade-47d4-ab18-80817e927868 | Demo video: https://www.youtube.com/watch?v=A9fL3t_sf1w

## Architecture

![Wordbound architecture](docs/architecture.png)

Signals enter on the left: confirmed contract clauses, Jira edits and an hourly scan. The rules engine compares them. A finding becomes a Jira comment, then a proposal whose exact payload is hashed before review. The approval is a single-use token tied to that hash and that approver, so nothing can be swapped after approval.

```mermaid
flowchart LR
  C[Contract text] --> X[Clause extractor] --> H{Person confirms} --> L[(Obligation ledger)]
  J[Jira issue updated] --> E[Nine-rule drift engine]
  S[Hourly scan] --> E
  L --> E --> F[Clause-citing Jira comment and value at risk]
  F --> P[Proposal with frozen, hashed payload] --> A{A different person approves}
  A --> W[Jira write] --> R[(SHA-256 receipt chain)]
  G[Teamwork Graph] -->|suggested approver| P
  L -->|connector, metadata only| G
  AI[Rovo agent and MCP clients] -->|list, get, propose| P
```

### The Rovo agent, inside the workflow

Ask the **Wordbound Obligations** agent "Which commitments are drifting?" and it answers with the promise, the clause and the linked Jira work. It has one skill and three actions: list drift, read a commitment, and propose a correction. The rules engine decides what is drifting, the agent explains it and files the proposal, and a different person approves it. That split lets a team use an agent on contract work without letting it change Jira by itself.

## The problem

B2B companies sign promises in contracts, SOWs and SLA exhibits: a feature by a date, a response time, a renewal notice window. The work that keeps those promises lives in Jira and JSM, and nothing ties the two together. So the usual way a team learns a promise broke is from the customer, during an escalation or at renewal.

Most tools track what someone said in a meeting or a reply. Wordbound starts from what was signed.

## What it does

**Obligations Ledger.** Each commitment records the account, the promised term, the owner, the linked Jira or JSM work, and its signed source (contract, SOW or SLA, plus the clause reference). Health is derived per commitment: an active commitment reads kept, at risk, breached or unknown, and a closed one shows its status (fulfilled, superseded, waived, expired or voided). There is no aggregate score on purpose, because averaging a breached SLA with nine healthy ones hides the one that matters.

**Deterministic drift detection.** An hourly scheduled scan, a check whenever the app loads, and a trigger on every Jira issue edit run nine rules:

| Rule | Fires when |
|---|---|
| `DATE_BREACHED` | the promised date has passed, the commitment is not marked fulfilled, and some linked work is still open (a commitment with no linked work counts as open) |
| `DATE_AT_RISK` | the date is close and the linked work is stalled or blocked |
| `SCOPE_MISSING` | a promised deliverable has no linked work |
| `OWNER_MISSING` | the owner is missing or deactivated |
| `SLA_FORECAST_BREACH` | an SLA breach forecast rule, shown on the labelled demo dataset: a linked JSM request's remaining SLA time drops below the warning threshold |
| `NOTICE_WINDOW` | a renewal notice window is open with no decision recorded |
| `STATUS_CONTRADICTION` | linked work was cancelled while the promise is still active |
| `WORK_DUE_AFTER_PROMISE` | open linked work is scheduled after the promised date, so the promise is late before the date arrives |
| `UNVERIFIED_SOURCE` | the commitment has no clause reference for its signed source |

Each finding reads as a plain sentence that cites the clause next to the fact that triggered it, for example "Promised 15 Jan in MSA 7.2. Linked work PLAT-12 is now due 22 Jan: 7 days late." The machine fields behind a finding live in its audit receipt.

**Real-time drift.** Editing a linked Jira issue re-evaluates its commitments at once. When the edit makes a promise late, or moves linked work past the promised date, Wordbound posts one comment on the issue that cites the clause. The comment is deduped, so the same finding never posts twice.

**Value at risk.** Each finding carries the contract value it puts at risk, and the page header totals it. On the demo dataset the total is USD 1,430,000. Code does the sums.

**Suggested approver.** Each finding suggests who should approve the correction, read from the Teamwork Graph through a persisted graph query. When the graph returns nobody, the line reads "Suggested from recent assignees" and names the assignee of the linked work.

No language model decides drift. When work facts can't be fetched, health reads UNKNOWN instead of a guess.

**Proposals a human approves.** Every card in the At-Risk Queue can generate a corrective proposal. A proposal freezes its payload and hash at creation. Nothing in Jira changes until a person approves it in the Approval Inbox, and the proposer can never approve its own proposal. Approval runs exactly the frozen payload, either creating a Jira issue or commenting on the linked work. When a commitment has no linked work, the approved correction is recorded in Wordbound.

**Audit receipts.** Approvals, rejections, expiries and failed executions each write a receipt into a SHA-256 hash chain. The Audit Receipts tab verifies the whole chain in one click, so a tampered or missing receipt shows up.

**Issue panel.** Any Jira issue shows the signed obligations it delivers, with a warning when the work and the promise disagree.

**Your own data.** Create a commitment by hand and drift is checked on it immediately. Or import a contract register as CSV or JSON, with per-row validation and a dry-run mode. A fictional demo dataset, labelled DEMO and built with dates relative to today, is there for evaluation: it creates its own labelled Jira issues on your site, so editing a linked issue's due date triggers a real clause-citing comment. Loading it twice never duplicates issues, and it purges in one click. A Remove button on each commitment drops a single row and keeps its receipts. The engine treats demo, imported and hand-made commitments the same way.

**Contract import.** Pick a `.txt` or `.md` attachment on the issue, or paste contract text, and a deterministic extractor (no AI, no egress) reads the obligations: "shall deliver ... by <date>", "within N (business) days", response and resolution times, renewal notice periods. Each one arrives as a draft carrying its verbatim quote and section number (§4.2, Section 7.2, 8.1). Nothing enters the ledger until a human clicks Confirm; then normal creation and the drift run apply, and the receipt chain records both the extraction and the confirmation. `seed/demo-msa-excerpt.md` is a labelled fictional MSA that extracts to twelve drafts.

## Try it in five minutes

After installing Wordbound on a Jira Cloud site:

1. Open **Wordbound Obligations** from the Jira apps menu. If the ledger is empty, go to **Import & Demo** and choose **Load demo dataset**. It creates seven real Jira issues, labelled `wordbound-demo-*`, and the commitments that point at them.
2. Open the **At-Risk Queue** and read the **SSO (SAML) live for Northwind** card (HIGH · DATE_AT_RISK): the clause citation next to the Jira fact. Its proposal is already waiting in the Approval Inbox, and **Generate proposal** on that card returns the same one. Open its linked Jira issue, move the due date past the promised date, and a Wordbound comment citing the clause lands on the issue within seconds.
3. Open the **Approval Inbox** and click **Approve and execute** on the SSO proposal. Wordbound creates a Jira issue and the notice reads `Approved and executed. Receipt #<n> · jira:<KEY>-<n>`.
4. Open **Audit Receipts** and click **Verify hash chain**.
5. Create your own commitment with a past promised date and a clause reference. Drift fires straight away. Purge the demo dataset and your commitment stays.

Approval works on any site. When the seeded target project can't take writes, Wordbound picks a project the approver can create issues in, using Task, then Story, then the first non-subtask type that project offers. The receipt names the project and issue type it used, and the success notice shows the new issue key.

## Safety and approval model

- Drift verdicts come from deterministic rules. Proposals are data until a human approves them.
- A proposal's payload is frozen and hashed when it is created, and approval executes that payload and nothing else.
- Approval issues a single-use token bound to the payload hash and the approver. Only the token's hash is stored, and it is consumed before execution.
- The proposer and approver are different people. Engine-generated proposals list `wordbound-engine` as proposer, so the person who clicked can approve.
- Proposals expire after 72 hours. An expired proposal can't be approved and gets its own receipt.
- Commitments can be restricted to groups. Users outside the group get the same response for a restricted commitment as for one that doesn't exist.
- If a site's Wordbound license is present but inactive, the app switches to read-only. Import dry-runs keep working.
- The app makes no external network calls. Data lives in Forge storage.

## Bonus surfaces

Each surface below was seen working live on a real Jira Cloud site.

**Rovo agent.** The "Wordbound Obligations" agent answers "Which commitments are drifting?" with the drifting commitments and their clause citations. It is selectable as an agent on Jira work items. It explains and proposes. Verdicts stay with the engine, and approval stays with a person.

**MCP server.** Three tools (`list-drift`, `get-commitment`, `propose-correction`) are served by the app's MCP server and reached through Atlassian OAuth from a real MCP client. `list-drift` returned 8 drift events. Proposals filed over MCP execute only through the Approval Inbox.

**Teamwork Graph connector.** Commitments sync into the Teamwork Graph as graph objects, 9 accepted live, with a Sync button on the page for manual runs. Ingest carries metadata only: title, account, kind, clause reference, promised term, status and linked work. Clause excerpts and source links stay in Forge storage, and a test fails if either one reaches the ingest payload. Restricted commitments are excluded from ingest. The graph is also read: it supplies the suggested approver on each finding.


## Live evidence

On a live Jira Cloud site, Load demo dataset created seven real Jira issues (CLSD-8 to CLSD-14) and seven commitments, with header, queue and panel all reading 5 open findings and USD 1,430,000 at risk. Moving the due date of the linked SSO issue to 1 Jan 2027 with one REST call posted this comment on it within seconds: "Promised 25 Dec in SOW-2026-114 §3.2 (demo). Linked work CLSD-8 is now due 1 Jan 2027: 7 days late." Loading the dataset a second time created no new issues. The suggested approver on the SSO proposal read "Alana Grant (project lead of CLSD). Source: Teamwork Graph", and Verify hash chain reported "Chain verified: 29 receipts".

## Tech

Built entirely on Forge.

| Piece | Forge module |
|---|---|
| Global page and issue panel | UI Kit (`@forge/react`) |
| Storage | Forge KVS |
| Hourly scan | `scheduledTrigger` |
| Real-time drift | Jira issue-updated `trigger` |
| Work facts and approved writes | Jira REST API |
| Agent, skill, actions | `rovo:agent`, `rovo:skill`, `action` |
| External tools | `rovo:mcp` |
| Graph objects | Teamwork Graph connector |

- `src/drift/engine.js`: the drift engine, pure JavaScript with no Forge or model dependency.
- `src/core/`: approval service, validation and import, contract clause extractor, seed data, graph metadata guard, Jira mapping, hash chain.
- `src/index.js`: resolvers, actions, connector, scheduled scan, approval executor.
- `src/frontend/`: UI Kit global page and issue panel.

## Run the tests

```bash
npm install
npm test
```

187 tests on Node's built-in test runner cover every drift rule, contract clause extraction and draft confirmation, the approval state machine, receipt-chain tamper detection, group visibility, import validation, the connector metadata guard, Jira mapping, licensing, and approvals on a fresh site with no `DEMO` project. Jira, JSM, Rovo and the Teamwork Graph are replaced in tests by an in-process fake (`test/fake-forge.js`) that returns realistic failures such as 404 on missing issues and projects with only sub-task issue types.
