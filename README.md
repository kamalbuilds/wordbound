# Wordbound

**Signed customer obligations, checked against the Jira work that has to deliver them.**

Wordbound is an Atlassian Forge app for Jira and Jira Service Management. It keeps a ledger of what your company signed, watches the linked work for drift with a deterministic engine, and routes every corrective action through human approval. Every decision lands in a hash-chained audit receipt.

Install: [INSTALL_LINK] | App ID: [APP_ID] | Demo video: [YOUTUBE_URL]

## The problem

B2B companies sign promises in contracts, SOWs and SLA exhibits: a feature by a date, a response time, a renewal notice window. The work that keeps those promises lives in Jira and JSM, and nothing ties the two together. So the usual way a team learns a promise broke is from the customer, during an escalation or at renewal.

Most tools track what someone said in a meeting or a reply. Wordbound starts from what was signed.

## What it does

**Obligations Ledger.** Each commitment records the account, the promised term, the owner, the linked Jira or JSM work, and its signed source (contract, SOW or SLA, plus the clause reference). Health is derived per commitment: an active commitment reads kept, at risk, breached or unknown, and a closed one shows its status (fulfilled, superseded, waived, expired or voided). There is no aggregate score on purpose, because averaging a breached SLA with nine healthy ones hides the one that matters.

**Deterministic drift detection.** An hourly scheduled scan, plus a check whenever the app loads, runs eight rules:

| Rule | Fires when |
|---|---|
| `DATE_BREACHED` | the promised date has passed, the commitment is not marked fulfilled, and its linked work is not all done (no linked work counts as not done) |
| `DATE_AT_RISK` | the date is close and the linked work is stalled or blocked |
| `SCOPE_MISSING` | a promised deliverable has no linked work |
| `OWNER_MISSING` | the owner is missing or deactivated |
| `SLA_FORECAST_BREACH` | a linked JSM request's remaining SLA time drops below the warning threshold |
| `NOTICE_WINDOW` | a renewal notice window is open with no decision recorded |
| `STATUS_CONTRADICTION` | linked work was cancelled while the promise is still active |
| `UNVERIFIED_SOURCE` | the commitment has no clause reference for its signed source |

Each finding cites the commitment's clause reference next to the fact that triggered it: a date, the owner, or the observed Jira or JSM fact, depending on the rule. No language model decides drift. When work facts can't be fetched, health reads UNKNOWN instead of a guess.

**Proposals a human approves.** Every card in the At-Risk Queue can generate a corrective proposal. A proposal freezes its payload and hash at creation. Nothing in Jira changes until a person approves it in the Approval Inbox, and the proposer can never approve its own proposal. Approval runs exactly the frozen payload, either creating a Jira issue or commenting on the linked work. When a commitment has no linked work, the approved correction is recorded in Wordbound.

**Audit receipts.** Approvals, rejections, expiries and failed executions each write a receipt into a SHA-256 hash chain. The Audit Receipts tab verifies the whole chain in one click, so a tampered or missing receipt shows up.

**Issue panel.** Any Jira issue shows the signed obligations it delivers, with a warning when the work and the promise disagree.

**Your own data.** Create a commitment by hand and drift is checked on it immediately. Or import a contract register as CSV or JSON, with per-row validation and a dry-run mode. A fictional demo dataset, labelled DEMO and built with dates relative to today, is there for evaluation and purges in one click. The engine treats demo, imported and hand-made commitments the same way.

## Try it in five minutes

After installing Wordbound on a Jira Cloud site:

1. Open **Wordbound Obligations** from the Jira apps menu. If the ledger is empty, go to **Import & Demo** and choose **Load demo dataset**.
2. Open the **At-Risk Queue** and read the **SSO (SAML) live for Northwind** card (HIGH · DATE_AT_RISK): the clause citation next to the Jira fact. Its proposal is already waiting in the Approval Inbox, and **Generate proposal** on that card returns the same one.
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

**Rovo agent and skill.** The Wordbound Rovo agent and its skill list drift, explain a commitment with citations, and propose a corrective action. The agent explains and proposes. Verdicts stay with the engine, and approval stays with a person.

**MCP and Rovo actions.** Three tools (`list-drift`, `get-commitment`, `propose-correction`) are exposed as Rovo actions and through the app's MCP server. An external MCP client can review drift and file proposals. Execution goes through the Approval Inbox.

**Teamwork Graph connector.** Obligations are ingested as Teamwork Graph documents so Rovo Search and Chat find them next to the work that delivers them. Ingest carries metadata only: title, account, kind, clause reference, promised term, status and linked work. Clause excerpts and source links stay in Forge storage, and a test fails if either one reaches the ingest payload. Restricted commitments are excluded from ingest.

**Marketplace.** Wordbound is submitted for Atlassian Marketplace listing as a free app.

## Tech

Built entirely on Forge.

| Piece | Forge module |
|---|---|
| Global page and issue panel | UI Kit (`@forge/react`) |
| Storage | Forge KVS |
| Hourly scan | `scheduledTrigger` |
| Work facts and approved writes | Jira REST API |
| Agent, skill, actions | `rovo:agent`, `rovo:skill`, `action` |
| External tools | `rovo:mcp` |
| Graph ingest | Teamwork Graph connector |

- `src/drift/engine.js`: the drift engine, pure JavaScript with no Forge or model dependency.
- `src/core/`: approval service, validation and import, seed data, graph metadata guard, Jira mapping, hash chain.
- `src/index.js`: resolvers, actions, connector, scheduled scan, approval executor.
- `src/frontend/`: UI Kit global page and issue panel.

## Run the tests

```bash
npm install
npm test
```

[TEST_COUNT] tests on Node's built-in test runner cover every drift rule, the approval state machine, receipt-chain tamper detection, group visibility, import validation, the connector metadata guard, Jira mapping, licensing, and approvals on a fresh site with no `DEMO` project. Jira, JSM, Rovo and the Teamwork Graph are replaced in tests by an in-process fake (`test/fake-forge.js`) that returns realistic failures such as 404 on missing issues and projects with only sub-task issue types.
