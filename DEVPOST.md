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
- Deterministic drift detection. An hourly scan plus on-load checks run eight rules: date breached, date at risk with stalled or blocked work, promised deliverable with no linked work, missing or deactivated owner, an SLA breach forecast rule shown on the labelled demo dataset, renewal notice window with no decision recorded, linked work cancelled while the promise is active, and unverified source. Every finding cites the clause reference next to the fact that triggered it: a date, the owner or the observed Jira/JSM fact, depending on the rule. No AI model decides drift; when work facts cannot be fetched, health shows UNKNOWN instead of a guessed verdict.
- Wordbound proposes, a human approves. Every card in the At-Risk Queue can generate a corrective proposal. A proposal freezes its payload and hash; nothing in Jira changes until a human approves it in the Approval Inbox. The proposer cannot approve their own proposal, and a proposal expires after 72 hours. Approval issues a single-use token bound to the payload hash and executes exactly the frozen payload (creating a Jira issue or commenting on linked work; with no linked work, the correction is recorded in Wordbound).
- Hash-chained audit receipts. Approvals, rejections, expiries and failed executions each write a receipt into a SHA-256 hash chain, and the Audit Receipts tab verifies the whole chain in one click.
- Issue panel. Any Jira issue shows the signed obligations it delivers, with conflict warnings when the work and the promise disagree.
- Your data, immediately. Create a commitment by hand and drift checks run on it instantly, or import a contract register as CSV/JSON with per-row validation and a dry-run mode. A clearly labelled fictional demo dataset with relative dates is included for evaluation and purges in one click; the engine runs identically on demo, imported, and newly created data.

## How we built it
Atlassian Forge throughout: UI Kit native global page and issue panel, Forge KVS storage, a scheduled trigger for the hourly scan, and Jira REST for work facts and approved writes. The drift engine is pure deterministic JavaScript with tests covering every rule, the approval flow, receipt-chain tamper detection, visibility filtering, import validation, and approvals on a fresh judge site with no DEMO project (136 tests). The app makes no external network calls and stores data in Forge storage.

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

## Live evidence

On a live Jira Cloud site, loading the labelled demo dataset produced 9 commitments and 8 drift findings. Approving the generated proposal created Jira task CLSD-6 with receipt #3. Verify hash chain reported "Chain verified: 3 receipts".

## Try it / judge instructions
- Installation link: https://developer.atlassian.com/console/install/6ab85cf3-7ade-47d4-ab18-80817e927868?signature=AYABePXaytCj8iotXnQcLAGsXx0AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBbQzG9DF%2F3Ya3AX7mdMYLAQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDNidTCPqmDly%2FKf8QQIBEIA7A8HYzGWNo91AIL%2B6yNKQDmEn39e%2FM2L0OBOLfvjBq3eAK0RErNtusGMy%2BtkGfcOEavQ8yK2M8zw%2BU%2FcAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGHaswS6aFuT9yX9AL%2BbFxjAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMJAJ%2FBH9UhwCGPf6bAgEQgDue9VNCLKZz0pMVSaGyMy4LCyejgbcY8tufPNSrm%2B0lAN6yIYImWrKMLePvJ60g1ykAiuywHwoFx4ZYFgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAaCjmsJo3lc7rjMQXiwwTL4AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyN5vgskpvQtGs8SrQCARCAO6GtNKRUo5MMuNGcSc720pbh0%2Bj1ANeb7w2e8XOIZ74vzscOI%2BXH%2F2xwYtCqblvLPmbCp96Mw9vc8E8UAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJDb4gMC%2BE%2BYxzsl7joPNBv%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLDFC2H49wCix4G4Qzuyf1KUY%2BprmKy6uQhcAun2CpBsRwaaHDnidrGF6Hv09ESQ6K%2FFQaxHuPOZjWCk%2FqGE9XEGtY%3D&product=jira
- App ID: ari:cloud:ecosystem::app/6ab85cf3-7ade-47d4-ab18-80817e927868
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

Marketplace line for the Try it section: "Marketplace: packaged as a separate free Marketplace build, Wordbound for Jira." The second app, "Wordbound for Jira", is registered and deployed to production.
