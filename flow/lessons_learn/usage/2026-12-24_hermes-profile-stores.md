# Hermes profile DBs are separate usage stores
- Trigger: fleet usage rollup reported `complete` but missed 408M tokens on main4 and all 78M on main2.
- Cause: hermes writes per-profile sessions to `~/.hermes/profiles/<name>/state.db`; the adapter opened only `~/.hermes/state.db`.
- Fix: `discoverHermesStores` appends one source per profile DB (realpath dedup); factory honours `path`. Mirrored sessions dedupe by `hermes|sessionId`.
- Rule: for any agent, enumerate ALL its on-disk stores (claude `~/.claude*`, agy `~/.gemini/antigravity*`, hermes profiles) before claiming a total is complete; cross-check one day against an independent count.
