# Intention: OAS multi-machine (AS-IS)

- [U1] 2026-12-07 14:22 (Slack #open-agent-sessions, thread 1796628150.324099), user verbatim:
  > make oas to have the multiple machine feat (like atuin)
- Status: brainstorming (superpower-brainstorming). Why / scope not yet stated.

## Brainstorm round 2 (2026-12-07, user unavailable)
- User order (verbatim, Slack goal): "for any remaining question , must always self-resolve it follow :cmd-pallet-gotcha-coverage: and :cmd-pallet-cite-strip-cost-audit: approach together with aligning with best-pracices."
- Goal words (verbatim): "implement them completely and also deployed and post progress into that slack channel"
- Open question self-resolved (find-and-read from other box vs full backup): see `flow/plans/2026-12-07-multi-machine.design.md`.
- Dependency: dashboard item (`flow/intentions/2026-12-07-dashboard.md` [U3]) consumes this feature.

## [U2] 2026-12-07 16:35 (Slack, answer to "why now / backup vs find"), user verbatim:
> a. we are just sync indexing or embedding (like small / metadta) to be able to quickly search , but if the data not available in the host then we will accept that instead of trying to make it being the completed N copied everywhere ;
- Effect: supersedes design choice A (query-time ssh pull, `flow/plans/2026-12-07-multi-machine.design.md`) for SEARCH. Bodies stay un-replicated (accepted).
