# Devpost submission: Wordbound (Codegeist 2026)

Category: Apps for Business Teams

## Project name
Wordbound: signed obligations bound to Jira work

## Tagline
Catches the Jira work that will miss a signed customer promise, and shows what it costs.

## The pitch
A promised SSO date slips past the contract. Wordbound shows the clause that is now breached and the money at stake, then fixes it the only way it can: Jira changes only through a correction a human approved and a receipt can prove.

## Inspiration
Every B2B company has signed promises scattered across contracts, SOWs and SLA exhibits: a feature by a date, a response time, a renewal notice window. The work to deliver them lives in Jira and JSM. Nothing connects the two, so teams usually learn a promise broke from the customer, at an escalation, or at renewal. Existing tools track what someone said in a reply or a meeting note. We start from what the company signed.

## What it does
Wordbound is a Forge app for Jira/JSM that keeps a ledger of signed customer obligations and continuously checks them against delivery reality.

- Obligations Ledger. Each commitment records the account, the promised term (date, SLA target, notice window), the owner, the linked Jira/JSM work, and the signed source: contract/SOW/SLA type plus clause reference. Health is derived per commitment: an active commitment reads kept, at risk, breached or unknown, and a closed one shows its status (fulfilled, superseded, waived, expired or voided). There is deliberately no aggregate score.
- Deterministic drift detection. An hourly scan, on-load checks and a trigger on every Jira issue edit run nine rules: date breached, date at risk with stalled or blocked work, promised deliverable with no linked work, missing or deactivated owner, an SLA breach forecast rule shown on the labelled demo dataset, renewal notice window with no decision recorded, linked work cancelled while the promise is active, linked work scheduled after the promised date, and unverified source. Guardrails stop work that breaks a promise; Wordbound catches the work that fails to deliver one. Every finding reads as a plain sentence that cites the clause next to the fact that triggered it, for example "Promised 15 Jan in MSA 7.2. Linked work PLAT-12 is now due 22 Jan: 7 days late." No AI model decides drift; when work facts cannot be fetched, health shows UNKNOWN instead of a guessed verdict.
- Wordbound proposes, a human approves. Every card in the At-Risk Queue can generate a corrective proposal. A proposal freezes its payload and hash; nothing in Jira changes until a human approves it in the Approval Inbox. The proposer cannot approve their own proposal, and a proposal expires after 72 hours. Approval issues a single-use token bound to the payload hash and executes exactly the frozen payload (creating a Jira issue or commenting on linked work; with no linked work, the correction is recorded in Wordbound).
- Real-time drift. Editing a linked Jira issue re-evaluates its commitments at once. When the edit makes a promise late, Wordbound posts one comment on the issue that cites the clause, deduped so it never posts twice.
- Value at risk. Every finding carries the contract value it puts at risk, and the page totals it (USD 1,430,000 on the demo dataset).
- Suggested approver. Each finding names who should approve the correction, read from the Teamwork Graph through a persisted graph query, or "Suggested from recent assignees" when the graph returns nobody.
- Contract import. Pick an attachment on a Jira issue or paste contract text, and a deterministic extractor (no AI, no egress) produces draft commitments, each with its verbatim quote and section reference. A human confirms each draft before it enters the ledger. The demo MSA yields 12 drafts.
- Rovo agent. The "Wordbound Obligations" agent answers "Which commitments are drifting?" citing clauses, and is selectable as an agent on work items. Verdicts stay with the engine and approval stays with a person.
- MCP server. The list-drift, get-commitment and propose-correction tools are reached through Atlassian OAuth from a real MCP client. list-drift returned 8 events. Execution goes through the Approval Inbox.
- Teamwork Graph connector. Commitments sync into the Teamwork Graph as graph objects (9 accepted live) with a manual Sync button. Ingest carries metadata only; clause excerpts and source links stay in Forge storage, and a test fails if either reaches the ingest payload. Restricted commitments are excluded.
- Hash-chained audit receipts. Approvals, rejections, expiries and failed executions each write a receipt into a SHA-256 hash chain, and the Audit Receipts tab verifies the whole chain in one click.
- Issue panel. Any Jira issue shows the signed obligations it delivers, with conflict warnings when the work and the promise disagree.
- Your data, immediately. Create a commitment by hand and drift checks run on it instantly, or import a contract register as CSV/JSON with per-row validation and a dry-run mode. A clearly labelled fictional demo dataset with relative dates is included for evaluation: it creates its own labelled Jira issues, so editing a linked issue's due date triggers a real clause-citing comment, and it never duplicates on reload. It purges in one click, and any single commitment can be removed with its receipts kept; the engine runs identically on demo, imported, and newly created data.

## How we built it
Atlassian Forge throughout: UI Kit native global page and issue panel, Forge KVS storage, a scheduled trigger for the hourly scan, a Jira issue-updated trigger for real-time drift, a Rovo agent with skill and actions, an MCP server module, a Teamwork Graph connector, and Jira REST for work facts and approved writes. The drift engine is pure deterministic JavaScript with tests covering every rule, the approval flow, receipt-chain tamper detection, visibility filtering, import validation, and approvals on a fresh judge site with no DEMO project (187 tests). The app makes no external network calls and stores data in Forge storage.

## Challenges we ran into
- Connector privacy: ingested graph data is workspace-visible, so the ingest path sends metadata only and a test fails if the clause excerpt text appears in the payload.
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
Atlassian Forge, UI Kit, Forge KVS, Jira REST API, Jira Service Management, Rovo agents, Rovo skills, Atlassian MCP, Teamwork Graph, JavaScript

## Live evidence

On a live Jira Cloud site, Load demo dataset created seven real Jira issues (CLSD-8 to CLSD-14) and seven commitments, with header, queue and panel all reading 5 open findings and USD 1,430,000 at risk. Moving the due date of the linked SSO issue to 1 Jan 2027 with one REST call posted this comment on it within seconds: "Promised 25 Dec in SOW-2026-114 §3.2 (demo). Linked work CLSD-8 is now due 1 Jan 2027: 7 days late." Loading the dataset a second time created no new issues. The suggested approver on the SSO proposal read "Alana Grant (project lead of CLSD). Source: Teamwork Graph", and Verify hash chain reported "Chain verified: 29 receipts". The demo MSA import yields 12 drafts, the Rovo agent answered "Which commitments are drifting?" with clause citations, and an MCP client's list-drift call returned events.

## Try it / judge instructions
- Installation link: https://developer.atlassian.com/console/install/6ab85cf3-7ade-47d4-ab18-80817e927868?signature=AYABePXaytCj8iotXnQcLAGsXx0AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBbQzG9DF%2F3Ya3AX7mdMYLAQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDNidTCPqmDly%2FKf8QQIBEIA7A8HYzGWNo91AIL%2B6yNKQDmEn39e%2FM2L0OBOLfvjBq3eAK0RErNtusGMy%2BtkGfcOEavQ8yK2M8zw%2BU%2FcAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGHaswS6aFuT9yX9AL%2BbFxjAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMJAJ%2FBH9UhwCGPf6bAgEQgDue9VNCLKZz0pMVSaGyMy4LCyejgbcY8tufPNSrm%2B0lAN6yIYImWrKMLePvJ60g1ykAiuywHwoFx4ZYFgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAaCjmsJo3lc7rjMQXiwwTL4AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyN5vgskpvQtGs8SrQCARCAO6GtNKRUo5MMuNGcSc720pbh0%2Bj1ANeb7w2e8XOIZ74vzscOI%2BXH%2F2xwYtCqblvLPmbCp96Mw9vc8E8UAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJDb4gMC%2BE%2BYxzsl7joPNBv%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLDFC2H49wCix4G4Qzuyf1KUY%2BprmKy6uQhcAun2CpBsRwaaHDnidrGF6Hv09ESQ6K%2FFQaxHuPOZjWCk%2FqGE9XEGtY%3D&product=jira
- App ID: ari:cloud:ecosystem::app/6ab85cf3-7ade-47d4-ab18-80817e927868
- Demo video: https://www.youtube.com/watch?v=A9fL3t_sf1w
- Five-minute test script:
  1. Open Wordbound Obligations. If the ledger is empty, Import & Demo, then Load demo dataset (fictional, labelled DEMO, relative dates).
  2. At-Risk Queue: read the SSO (SAML) card (HIGH · DATE_AT_RISK): the clause citation next to the linked-work fact. Its proposal is already waiting in the Approval Inbox; Generate proposal on that card returns the same one. Then open the linked Jira issue, move its due date past the promised date, and a Wordbound comment citing the clause lands on it within seconds.
  3. Approval Inbox: Approve and execute. Wordbound creates a Jira issue and the notice reads "Approved and executed. Receipt #<n> · jira:<KEY>-<n>". Then Audit Receipts, Verify hash chain.
  4. Create your own commitment with a past promised date and a clause reference; drift fires immediately. Purge the demo dataset and confirm your commitment remains.
  5. Ask the Wordbound Obligations Rovo agent "Which commitments are drifting?", or import the demo MSA excerpt and confirm a draft.
- Admin setup: the core app needs no configuration.

## Bonus categories
Best Agents (Rovo agents), Best app with Atlassian MCP, Best apps with Teamwork Graph integration.
