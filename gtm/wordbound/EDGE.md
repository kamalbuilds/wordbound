# wordbound: tools that put us ahead

swept: 2026-12-22

What shipped recently (SDKs, protocol features, precompiles, papers, APIs, models) that teams on the
default stack are not using. Each entry ends adopted, spiked, rejected with a reason, or candidate.

### Forge rovo:mcp module (Preview)
https://www.oneteem.com/blog/teem360-16/teem360-19-aec-trust-rovo-mcp-for-external-ai-and-forge-agent-skills-41
released: 2026-10-02
edge: the same three actions serve Rovo Studio agents and external MCP clients (Claude Desktop, Codex, Cursor), so an outside agent can read drift and file a proposal that still needs a human approval.
competitors: Release Management for Jira shipped Forge MCP on 2026-11-03 (https://releasemanagement.atlassian.net/wiki/spaces/RMC/pages/4497309697); no contract or SLA obligation app found with the query "rovo:mcp contract obligations".
status: adopted manifest.yml

### Teamwork Graph connector built on Forge (graph:connector)
https://www.atlassian.com/blog/context/building-teamwork-graph-connectors-forge
released: 2026-06-25
edge: obligations become graph documents next to the Jira work that delivers them, found by Rovo Search and Chat, with metadata only so clause text never leaves Forge storage.
competitors: none found for signed obligations; query "Forge Teamwork Graph connector contract obligations".
status: adopted src/core/graph.js

### Forge rovo:agent with rovo:skill
https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-index
released: 2026-10-02
edge: a Rovo agent plus reusable skill answers "Which signed commitments are drifting?" with clause citations while verdicts stay with the deterministic engine.
competitors: Juro shipped a Claude MCP in June 2026 (https://juro.com/product-updates/june-2026) but runs outside Jira.
status: adopted manifest.yml

### app.rovo manifest metadata for rovo:mcp and rovo:skill apps
https://developer.atlassian.com/platform/forge/changelog?x=1130
released: 2026-11-27
edge: a tag, description and keywords let agents discover Wordbound's tools progressively; enforcement starts 2027-01-05, so adopting early keeps deployments unblocked.
competitors: none found; query "app.rovo tag keywords manifest".
status: candidate

### Teamwork Graph API (Preview)
https://developer.atlassian.com/platform/teamwork-graph/changelog
released: 2026-10-15
edge: relationship-first queries across Jira and connected tools would let a commitment resolve its delivering work through the graph instead of stored issue keys.
competitors: none found; query "Teamwork Graph API contract".
status: candidate

### requestTeamworkGraph from Forge frontends (EAP)
https://developer.atlassian.com/platform/teamwork-graph/changelog
released: 2026-08-06
edge: the commitment panel could read graph context client side with lower latency.
competitors: none found.
status: rejected the EAP requires enrolment and the panel already reads Jira facts through its resolver

### Orchestration for Forge connectors
https://developer.atlassian.com/platform/teamwork-graph/changelog
released: 2026-06-17
edge: platform-scheduled fan-out ingestion without an external cron.
competitors: none found.
status: rejected ingest is a single metadata-only batch of at most 100 objects per call, so fan-out adds no value

### Execution-grounded service-level completion contracts
https://arxiv.org/abs/2611.04182
released: 2026-11-03
edge: a deadline-bound predicate observed independently of the actor's own report, the same stance as drift computed from Jira facts with UNKNOWN when facts cannot be read.
competitors: none found; query "execution-grounded service-level agreements" returned only the paper.
status: candidate

### EURO-5K reporting obligation extraction benchmark
https://arxiv.org/abs/2606.02971
released: 2026-06-02
edge: a measured F1 of 0.89 for sentence-level obligation extraction would size an import assistant for clauses.
competitors: Ironclad Extract Obligations with Ironclad AI (https://support.ironcladapp.com/en-us/articles/18171199-extract-obligations-with-ironclad-ai).
status: rejected Wordbound deliberately takes signed clauses as human-entered or imported input and lets no model decide drift

## Sweep log

- exa "Atlassian Forge Rovo agent MCP server module release changelog 2026" -> 8 hits, surfaced rovo:mcp Preview docs and the oneteem roundup dating it 2026-10-02
- exa "Forge Teamwork Graph connector graph:connector changelog 2026" -> 8 hits, surfaced the 2026-06-25 Atlassian post and the Teamwork Graph changelog
- exa "Forge changelog Rovo MCP module preview announcement rovo:mcp 2026" -> 6 hits, surfaced the 2026-11-27 app.rovo entry and the Release Management MCP launch
- arxiv "contractual obligation" -> 8 hits, surfaced SLA compliance monitoring and 2611.04182
- arxiv "obligation extraction" -> 2 hits, surfaced EURO-5K 2606.02971
- arxiv "service level agreement contract LLM" -> 1 hit, 2611.04182
- exa "Ironclad Juro SpotDraft obligation tracking" -> 18 hits, all three ship obligation tracking outside Jira
- parallel "site:news.ycombinator.com contract obligations tracking after signing missed renewal notice" -> 5 hits, surfaced the Lexray and renewal-clause threads (exa throttled, keyless fallback)
- social "obligations tracking" -> 4 relevant hits, surfaced Copilot for Legal obligations tracking
