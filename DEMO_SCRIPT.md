# Wordbound demo script (2 to 3 minutes, hard cap under 5:00)

The timed judge take (8 shots, 2:55) is the demo video packet in the
brain vault (`projects/wordbound-codegeist-demo-video-packet-2026-12-19.md`).
It drops the Rovo, MCP, issue-panel and create-your-own beats. Use this
script only for a longer cut, and take labels and card order from the
packet.

Rules: record only after RUNBOOK step 5 passes; show only surfaces you
verified live; demo data is fictional and labelled, so say so; captions
on; no prize mentions; never claim assignable/published unless seen.
Beats marked [bonus] are cut if that surface did not verify.

Pre-record setup: dev site open, demo dataset loaded, one real Jira
issue in a second tab with a commitment linked to it from that issue's
Wordbound panel (the demo DEMO-* keys are not on the site, so no issue
shows demo obligations until you link one). Link a commitment other than
the SSO row: linking the SSO row changes its linked keys, and approving
the seeded proposal then fails with "commitment changed since this
proposal; generate a new one". Rovo chat ready [bonus],
MCP client ready [bonus].

---

**0:00 · Hook (ledger on screen)**
"Every B2B company has signed promises scattered across contracts, SOWs
and SLA exhibits. The work to deliver them lives in Jira. Nothing
connects the two, so you usually learn a promise broke from the
customer. Wordbound starts from what you signed, not what someone said.
This is the obligations ledger: each signed commitment with its clause
reference, promised term, owner, and health, such as kept, at risk,
breached, unknown or fulfilled. Deliberately no aggregate score. This
dataset is fictional and labelled DEMO; the engine runs identically on your own data."

**0:35 · Drift verdicts (At-Risk Queue)**
*(Point at the second card, CRITICAL · DATE_BREACHED, then the third,
HIGH · DATE_AT_RISK. Read the day counts on screen: the SSO card reads
`2d left` on any load after 00:00 UTC, so never say "three days".)*
"Wordbound checks every commitment against delivery reality with
deterministic rules. No AI decides drift. This promise is a week past
its date, and nothing in Jira is linked to deliver it. This one is due
in two days, and its linked work is blocked. Every card shows the
evidence that triggered it. And when facts can't
be fetched, health shows UNKNOWN instead of a guessed verdict."

**1:05 · Issue panel (switch to linked Jira issue)**
"Engineers see it where they work: this issue carries the signed
obligations it delivers, with a conflict warning when the work and the
promise disagree."

**1:20 · Agent proposes [bonus: only if Rovo agent verified]**
"Ask the Wordbound agent: which signed commitments are drifting? It
answers with citations, and it can propose a corrective action, but a
proposal is all it can create. Nothing in Jira changes yet."
*(If agent not verified, skip to Approval Inbox and say: "Proposals
arrive here, from the drift queue or the agent.")*

**1:45 · Human approval + receipt (Approval Inbox → Audit Receipts)**
"The proposal's payload is frozen and hash-bound; the proposer cannot
approve their own proposal. I approve, and exactly that payload
executes, creating the Jira issue. The notice names the new issue key
and the receipt number. Every approval, rejection and failure writes a
hash-chained audit receipt. Verify the chain: verified. That's proof a
signed promise was watched, and who acted."

**2:15 · Your data, immediately (create commitment)**
"This isn't a hardcoded demo. Create your own commitment with a past
promised date and a clause reference, and drift fires instantly. Import a
whole contract register as CSV or JSON with dry-run validation. Purge
the demo data and your commitments remain."

**2:35 · Graph + MCP [bonus: only if verified]**
"Signed obligations are sent to the Teamwork Graph, metadata only,
with the Jira work that delivers them named in each object. And
the same tools are exposed over MCP for external clients: review and
propose, never execute without human approval."

**2:50 · Close (ledger)**
"Wordbound. Catch broken signed promises before customers do."

---

Cut order if over time: Graph/MCP beat first, then issue panel.
Never cut: clause-cited drift verdict, human approval, audit receipt,
create-your-own-commitment beat.
