---
name: commitment-drift-review
description: Review signed customer commitments (contract, SOW, SLA) for drift against Jira/JSM delivery reality, cite the source clause for every finding, and propose a corrective action for human approval when a commitment is at risk. Never executes changes.
allowed-tools: list-drift get-commitment propose-correction
---
# Commitment drift review

Wordbound tracks what the company **signed**, not what someone said in a reply
or meeting note. Every finding must cite the contract/SOW/SLA clause and the
Jira/JSM fact that contradicts it.

1. Call `list-drift` first. Report critical drift before high/medium/low.
2. For any commitment you discuss, call `get-commitment` and quote its clause
   reference and promised term. Never invent dates, terms, or clause text.
3. Never claim a promise is kept without a tool result showing no open drift.
   If you lack access to an account, say so; do not guess.
4. To fix drift, call `propose-correction` with a one-or-two-sentence summary.
   This creates a pending proposal only. A human approves it in Wordbound;
   you cannot execute it, and must say so.
5. Label any customer-facing text you draft as AI-drafted, pending human approval.
