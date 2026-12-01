---
name: status
description: One combined view of usage, budget, coord board, goal, autopilot and the STATUS.md headline
---
Run these and present the results compactly, one short block each, no extra commentary:
`rmt usage`, `rmt budget`, `rmt coord status` (keep stale marks exactly as printed), `rmt goal status`, `rmt autopilot status`. When `.remontoire.json` sets `hosts` without `claude`, skip `rmt usage`, `rmt budget` and `rmt autopilot status`; if `rmt usage` exits non-zero, print its one-line reason and continue with the remaining commands.
Then show line 1 of the status file (path from `state.status` in `.remontoire.json`, default `STATUS.md`).

If `rmt` is not on PATH, run `node "<plugin-root>/bin/rmt"` (`../../bin/rmt` relative to this `SKILL.md`) with the same arguments.
