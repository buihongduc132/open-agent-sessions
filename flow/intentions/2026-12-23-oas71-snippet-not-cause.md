# Not a bug: `--with-snippet` cost (part of #71)
- Chain (a) union of code + live timing: snippet phase = 200 loads in 7 s; listing = 257.6 s.
- Chain (c): `--with-snippet` with a 200 cap is the designed index-sync behaviour (2026-12-07-index-sync plan, T2).
- Verdict: keep it. The slow part is the pi adapter listing.
