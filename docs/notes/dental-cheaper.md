# Dental Inspection Watch: getting an edition to $2-3 (started 21 Dec 2026, not finished)

Measured on December's 113 saved reports against the hand-checked edition. Live code is unchanged.

- Haiku 5.5, medium effort, same prompts: $0.39 for the readings. Shortfalls 297 of 299 found, 47 extra before the last check. Good practice 135 of 235.
- Sonnet 5.5, low effort: $4.27 for the readings (24-report sample). Shortfalls 55 of 56, good practice 42 of 63.
- A wider Haiku search for good practice only adds $0.16 and lifts it to 150 of 235. Nearly all still missing are `adjust` and `lang`, where most wording is CQC stock.
- registry.js prices claude-sonnet-5 at $3/$15; the current price list says $2/$10 (confirm on the pricing page). If so, $13.60 was nearer $9.

- Against what the published edition actually counts: Haiku plus the wider search finds 140 of 150 good-practice findings, so the misses above were mostly stock wording the page never used. Go with Haiku plus the wider search ($0.55), then the last check on Sonnet 5.5.

Left: wire that in; run the last check (Sonnet 5.5) and compare the finished edition; add an effort option to think() in runtime.js and Haiku 5.5 and Sonnet 5.5 to PRICING; build; JB pushes. Due before Monday 4 January 2027.
Scripts: scripts/_dental-try.mjs and scripts/_dental-good.mjs (paths point at this session's scratchpad).
