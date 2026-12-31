# OAS-6 part 2 · spb-plan / superpower-writing-plans
Pinned /data/c4t/dev/worktrees/oas-usage-integrity · fix/usage-integrity · origin/main ce26a36.
Authority [U1,U4,U5] [dashboard intentions](https://github.com/buihongduc132/agent-project-usage-dashboard/blob/0644935/flow/intentions/2026-12-30_project-usage-dashboard.md), [independent audit](https://github.com/buihongduc132/agent-project-usage-dashboard/blob/0644935/flow/findings/2026-12-30_oas-audit-astra.md) and Slack OAS-6 2026-12-31 08:29 Bangkok (G1–7).
Done when seven reproductions pass, parser accepts both reports, merged tests and three identical installs, page matches captured refresh. Compare fixed cutoffs with raw and removed amounts. No public endpoint.

## Capability ledger and reuse table
Search origin/main and recent usage-dashboard and skill-perf branches. Keep one extractor pipeline, one dedupeEvents, one buildUsageReport, one projectOf. Replace shallow isPayload. Preserve fields and dashboard failedSources contract. No new collector or UI.
## Tasks and refactor plan
- [ ] T1 [U4] Separate RED agent commits failing fixtures in test/usage before GREEN. Test real adapters, controls, wrong windows, reserved labels, missing vs zero, duplicates vs distinct requests and deleted checkouts.
- [ ] T2 [U4 G1–3] Extend src/usage/{extract-core,extract-files,extract-db,claude,dedupe,types,rollup}.ts. Prefer stable provider IDs, identify copies via stable record evidence across stores. Never collapse solely by equal amounts. Flag ambiguity. Separate request and approximate session tokens, warn on boundaries and unknown counts. Named failed sources for unknown kept amounts. Preserve explicit zero.
- [ ] T3 [U1 G4,6,7] Extend src/stats/project and usage/rollup. Opaque Git identity from canonical remote or common directory, carry through owner resolution. Distinct display keys for collisions including unattributed. Use memory and verified path evidence for deleted checkout names, unresolved ticket checkouts go to no project. Preserve live Git names.
- [ ] T4 [U4 G5] Replace usage/collect.isPayload with validation before restamp or adoption. Check bounds, numeric fields, structures, source inventory and accounting. Invalid peer offline, preserve valid peers.
- [ ] T5 [U5] Independent review, pueue test group 4 cores, tsc, size ratchet, PR, merge, retest main, install via repo script, one private refresh and verify HTML, hosts, totals. On regression restore prior release from Git and refresh. Bound SSH and fleet calls with timeout.
## O(N) audit
Map per identity and source, memo per directory, no per-event Git spawn. Keep grouping linear before final sort.
## Blast radius
rg -l 'buildUsageReport|dedupeEvents|collectFleetUsage|projectOf|resolveProject|statsRowsToUsage' src test → 27 files. T2 usage extractors, CLI, dedupe/rollup tests. T3 stats and skills callers, project and mount tests. T4 CLI, collect and netdisk fixtures. T5 parser and rendering.
## Gold plating audit and post-plan steps
No-dodge, gotcha-coverage and cite-strip MINIMAL. Tasks map only to G1–7 and deployment. Existing shortcuts lose identity, time precision and missingness before grouping. This is the deepest root cause. Independent verdict required before code.
Independent @V audit2 approved before code. Preserve complete/failedSources equivalence and flag ambiguous copies.
