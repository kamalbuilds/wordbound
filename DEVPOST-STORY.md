**Wordbound is a Jira app that checks the promises in signed customer contracts against the Jira work meant to deliver them, and warns the account team when that work will miss a promise.**

**Who it is for:** customer success, account and delivery managers at B2B companies that sell custom commitments: a feature by a date, a response time, a renewal notice window.

**The problem:** the promise lives in a contract. The work lives in a Jira ticket. When an engineer moves the ticket's due date, nothing compares it with the contract, so the customer is often the first to notice.

## One promise, from contract to receipt

This is the demo account, Northwind, followed end to end.

1. **The promise.** Statement of work SOW-2026-114, section 3.2, promises single sign-on by December 25. Wordbound stores the date, the clause, the contract value and the linked Jira issue, CLSD-8.
2. **The slip.** Someone moves CLSD-8 to January 1. The Jira edit triggers a check.
3. **The warning.** Wordbound comments on the issue: "Promised 25 Dec in SOW-2026-114 §3.2 (demo). Linked work CLSD-8 is now due 1 Jan 2027: 7 days late." The At-Risk Queue shows the money attached to that promise.
4. **The decision.** Wordbound drafts a correction and suggests an approver from the Teamwork Graph. The person who proposed it cannot approve it.
5. **The change.** After approval, Wordbound carries out exactly the version that was approved.
6. **The proof.** Each decision writes a receipt linked to the one before it by a SHA-256 hash. One click verifies the whole chain.

## What decides that a promise is in trouble

Nine fixed rules in plain JavaScript, with no AI model in the verdict. They cover missed dates, stalled or blocked work, promises with no linked work, missing owners, SLA breach forecasts, renewal windows, cancelled work, work scheduled after the promised date, and unverified sources. When Jira facts are unavailable, the result reads UNKNOWN.

## How each Atlassian technology is used

- **Forge and UI Kit:** a Jira global page for the ledger, queue, approvals and receipts, plus a panel on every Jira issue.
- **Forge triggers:** one runs when an issue is updated, and one scans every hour.
- **Forge storage:** holds commitments, proposals and receipts. The app makes no external network calls.
- **Teamwork Graph:** a connector publishes commitments as graph objects, and a graph query finds the suggested approver. Contract excerpts are kept out of the graph.
- **Rovo agent:** answers "Which commitments are drifting?" and cites the clauses.
- **Atlassian MCP:** three tools (list-drift, get-commitment, propose-correction) let an outside AI client read drift and propose a fix. A person still approves it in Jira.
- **Jira REST API:** reads work facts and writes approved changes.

## Getting contracts in

Paste contract text, pick a Jira attachment, import CSV or JSON, or type a commitment by hand. A rule-based extractor turns contract text into drafts that quote the original wording, and a person confirms each one.

## Architecture

![Wordbound architecture](https://raw.githubusercontent.com/kamalbuilds/wordbound/main/docs/architecture.png)

Signals enter on the left: confirmed contract clauses, Jira edits and an hourly scan. The rules engine compares them. A finding becomes a Jira comment, then a proposal whose exact payload is hashed before review. The approval is a single-use token tied to that hash and that approver, so nothing can be swapped after approval.

## The Rovo agent, inside the workflow

Ask the **Wordbound Obligations** agent "Which commitments are drifting?" and it answers with the promise, the clause and the linked Jira work. It has one skill and three actions: list drift, read a commitment, and propose a correction. The rules engine decides what is drifting, the agent explains it and files the proposal, and a different person approves it. That split lets a team use an agent on contract work without letting it change Jira by itself.

## What has been tested

187 automated tests cover every drift rule, the approval flow, receipt tampering, visibility and import. On a live Jira Cloud site, the demo data created seven real Jira issues, a due-date edit produced the comment quoted above, and the receipt chain verified.

## Try it in three minutes

1. Install the app and open **Wordbound Obligations** in Jira.
2. Choose **Import & Demo**, then **Load demo dataset**. The data is fictional and labelled DEMO.
3. Open the linked single sign-on issue and move its due date past the promised date. Watch for the comment.
4. Approve the correction in the **Approval Inbox**, then open **Audit Receipts** and verify the chain.

Source code: https://github.com/kamalbuilds/wordbound
