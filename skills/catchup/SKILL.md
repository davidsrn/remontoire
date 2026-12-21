---
name: catchup
description: Short start-of-session catch-up with what the last session did, where things stand and what is next
---
1. Run `rmt status --catchup` (if `rmt` is not on PATH, run `node "<plugin-root>/bin/rmt" status --catchup` — `../../bin/rmt` relative to this `SKILL.md`; only if that also fails, read `STATUS.md` and run `git status --short` directly and note "`rmt` not on PATH").
2. Print plain text, no tables, exactly these three labelled lines plus up to two extra Next items:
   `Last:` one sentence summarizing the newest handoff (do not paste it, or say "no handoff yet").
   `Now:` branch, uncommitted file count or "clean", goal, board.
   `Next:` one to three items from the handoff's "Next"; flag commits newer than the handoff that it does not mention; list unmerged branches or worktrees the handoff says can be removed.

Print nothing else: no usage, budget or autopilot (that is `status`).
