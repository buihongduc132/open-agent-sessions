# GREEN fix round (oas-dashboard-green)
- Contract: src/dash/types.ts restored byte-identical to scaffold 92fe8d2. TableView/PageCopy/PageApiResponse (extends StatsApiResponse) live in src/dash/view.ts; server returns PageApiResponse.
- OPEN, needs lead/RED author: test/dash-page-behavior.test.ts and test/stats-runtime-defaults.test.ts were GREEN-authored after the RED lock; need RED review + lock.
- OPEN, needs sign-off: deviation from plan T7 (claude entries via runtime default in src/stats/runtime.ts, not oas.config.yaml; reason: claude entry in repo config makes every list/search parse thousands of files).
- BLOCKED T8 step 5: repo oas.config.yaml with an active `hosts:` main2 entry breaks base tests (test/hosts-docs.test.ts requires a COMMENTED hosts example; 14 more CLI tests fail with ssh in the path). Enroll main2 in ~/.config/oas/config.yaml on main4 at deploy (lead). _STATE.md edit (T12/D14) is integrator scope.
- Gates: typecheck exit 0; full bun test 13 fail = 12 base + OpenCode >100 msgs flaky.
