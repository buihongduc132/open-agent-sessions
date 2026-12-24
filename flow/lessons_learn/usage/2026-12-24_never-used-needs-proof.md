# "Never used" needs an independent count and a proven start of evidence
- Trigger: the first `oas skills` run passed all 196 tests but missed 925 of 6,112 real uses on main4 and counted about 160 copies as uses (BN-141).
- Cause 1: agents load skills in shell loops (`for s in a b; do cat …/$s/SKILL.md; done`); test fixtures had only single reads.
- Cause 2: codex sub-agent rollouts and forked claude sessions start with a copy of the parent records.
- Cause 3: "oldest record" is no proof of cover. `history.jsonl` (typed prompts only) and one old group of transcripts made a store look complete since July; agent loads were kept only since 2026-11-21.
- Fix: amendments A2 and A3 of `flow/plans/2026-12-24-cmd-skill-use.md` (loop reader, copy rules, `oldest` = start of the unbroken run of transcript days).
- Rule: before a report says "never", (a) a second agent writes its own counter without reading the code, every difference gets a cause; (b) the evidence date comes from the same record kind that carries the use.
