# Devpost submission: Wordbound (Codegeist 2026)

Category: Apps for Business Teams

## Project name
Wordbound: signed obligations bound to Jira work

## Tagline
Wordbound catches broken signed promises before customers do.

## Inspiration
Every B2B company has signed promises scattered across contracts, SOWs and SLA exhibits: a feature by a date, a response time, a renewal notice window. The work to deliver them lives in Jira and JSM. Nothing connects the two, so teams usually learn a promise broke from the customer, at an escalation, or at renewal. Existing tools track what someone said in a reply or a meeting note. We start from what the company signed.

## What it does
Wordbound is a Forge app for Jira/JSM that keeps a ledger of signed customer obligations and continuously checks them against delivery reality.

- Obligations Ledger. Each commitment records the account, the promised term (date, SLA target, notice window), the owner, the linked Jira/JSM work, and the signed source: contract/SOW/SLA type plus clause reference. Health is derived per commitment: an active commitment reads kept, at risk, breached or unknown, and a closed one shows its status (fulfilled, superseded, waived, expired or voided). There is deliberately no aggregate score.
- Deterministic drift detection. An hourly scan plus on-load checks run eight rules: date breached, date at risk with stalled or blocked work, promised deliverable with no linked work, missing or deactivated owner, SLA forecast breach, renewal notice window with no decision recorded, linked work cancelled while the promise is active, and unverified source. Every finding cites the clause reference next to the fact that triggered it: a date, the owner or the observed Jira/JSM fact, depending on the rule. No AI model decides drift; when work facts cannot be fetched, health shows UNKNOWN instead of a guessed verdict.
- Wordbound proposes, a human approves. Every card in the At-Risk Queue can generate a corrective proposal. A proposal freezes its payload and hash; nothing in Jira changes until a human approves it in the Approval Inbox. The proposer cannot approve their own proposal, and a proposal expires after 72 hours. Approval issues a single-use token bound to the payload hash and executes exactly the frozen payload (creating a Jira issue or commenting on linked work; with no linked work, the correction is recorded in Wordbound).
- Hash-chained audit receipts. Approvals, rejections, expiries and failed executions each write a receipt into a SHA-256 hash chain, and the Audit Receipts tab verifies the whole chain in one click.
- Issue panel. Any Jira issue shows the signed obligations it delivers, with conflict warnings when the work and the promise disagree.
- Your data, immediately. Create a commitment by hand and drift checks run on it instantly, or import a contract register as CSV/JSON with per-row validation and a dry-run mode. A clearly labelled fictional demo dataset with relative dates is included for evaluation and purges in one click; the engine runs identically on demo, imported, and newly created data.

## How we built it
Atlassian Forge throughout: UI Kit native global page and issue panel, Forge KVS storage, a scheduled trigger for the hourly scan, and Jira REST for work facts and approved writes. The drift engine is pure deterministic JavaScript with tests covering every rule, the approval flow, receipt-chain tamper detection, visibility filtering, import validation, and approvals on a fresh judge site with no DEMO project ([TEST_COUNT] tests). The app makes no external network calls and stores data in Forge storage.

## Challenges we ran into
- Keeping verdicts trustworthy: separating deterministic rules from language generation, and making UNKNOWN a first-class state when permissions or configuration block a check.
- Approval integrity: freezing the exact payload a human approves, binding a single-use token to its hash, and receipting failures as carefully as successes.
- Fresh-site approvals: a new Jira site rarely has the seeded DEMO project, so approval picks a project the approver can write to and an issue type that project offers (Task, then Story, then the first non-subtask type).

## Accomplishments that we're proud of
- A complete loop, from signed clause to drift verdict with citations to proposal to human approval to Jira change to verifiable audit receipt, inside the products teams already use.
- Graceful degradation everywhere: unverified sources and missing work facts show up as exactly that, in the verdict itself.

## What we learned
- Forge KVS queries return at most 100 rows per page, so every ledger read walks the cursor to the last page.
- Binding a proposal to its commitment's hash means any edit to the commitment invalidates the pending proposal, which then asks for a new one instead of executing a stale fix.
- An averaged score hides the one breached SLA among nine healthy commitments, so Wordbound shows health per commitment.

## What's next
- More obligation kinds and business-calendar SLA maths.
- Approval routing by account team and role.

## Built with
Atlassian Forge, UI Kit, Forge KVS, Jira REST API, Jira Service Management, JavaScript

## Try it / judge instructions
- Installation link: [INSTALL_LINK]
- App ID: [APP_ID]
- Demo video: [YOUTUBE_URL]
- Five-minute test script:
  1. Open Wordbound Obligations. If the ledger is empty, Import & Demo, then Load demo dataset (fictional, labelled DEMO, relative dates).
  2. At-Risk Queue: read the SSO (SAML) card (HIGH · DATE_AT_RISK): the clause citation next to the linked-work fact. Its proposal is already waiting in the Approval Inbox; Generate proposal on that card returns the same one.
  3. Approval Inbox: Approve and execute. Wordbound creates a Jira issue and the notice reads "Approved and executed. Receipt #<n> · jira:<KEY>-<n>". Then Audit Receipts, Verify hash chain.
  4. Create your own commitment with a past promised date and a clause reference; drift fires immediately. Purge the demo dataset and confirm your commitment remains.
- Admin setup: the core app needs no configuration.

## Bonus surfaces
Delete any item below that is not shown working live. Also remove the matching bonus category selection and the matching line in Built with.

Bonus categories: Best Agents (Rovo agents), Best app with Atlassian MCP, Best apps with Teamwork Graph integration, Best Marketplace published app.

Paste into What it does:
- Rovo agent. The Wordbound Rovo agent, with a reusable skill, lists drift, explains a commitment with citations, and proposes a corrective action. Verdicts stay with the deterministic engine and approval stays with a person.
- Same tools via MCP. The list-drift, get-commitment and propose-correction tools are exposed as Rovo actions and through the app's MCP server, so external MCP clients can review obligation drift and file proposals. Execution goes through the Approval Inbox.
- Teamwork Graph connector. Signed obligations are sent to the Teamwork Graph as metadata-only document objects that name the Jira work delivering them, so Rovo Search and Chat find them next to the work. Ingest carries title, account, kind, clause reference, promised term, status and linked work. Clause excerpts and source links stay in Forge storage, and a test fails if either reaches the ingest payload. Restricted commitments are excluded.

Paste into How we built it: "a Rovo agent plus skill and actions, an MCP server module, and a Teamwork Graph connector, with a test for the connector metadata guard."

Paste into Challenges: "Connector privacy: ingested graph data is workspace-visible, so the ingest path sends metadata only and a test fails if the clause excerpt text appears in the payload."

Append to Built with: Rovo agents, Rovo skills, Atlassian MCP, Teamwork Graph

Append to test script: "5. Ask the Wordbound Rovo agent 'Which signed commitments are drifting?' and call list-drift from an MCP client."

Marketplace line for the Try it section: "Marketplace: [paste listing or review-ticket link]". Wordbound is submitted as a free Marketplace listing.
