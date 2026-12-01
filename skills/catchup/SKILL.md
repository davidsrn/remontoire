---
name: catchup
description: Short start-of-session catch-up: what the last session did, where things stand, what is next
---
1. Read the status file (path from `state.status` in `.remontoire.json`, default `STATUS.md`). Take line 1 and the newest one or two lines starting with `HANDOFF` (directly below line 1). If there are none, say "no handoff yet".
2. Run `git status --short`, `git branch --show-current`, `git log --oneline --since="<date of the newest handoff> 00:00"` (skip the log if there is no handoff), `git branch --no-merged <git.base>` (from `.remontoire.json`, default `main`) and `git worktree list`.
3. Run `rmt goal status` and `rmt coord status` (if `rmt` is not on PATH, run `node "<plugin-root>/bin/rmt"` — `../../bin/rmt` relative to this `SKILL.md`; only if that also fails, skip both and note "`rmt` not on PATH").
4. Print plain text, no tables, exactly these three labelled lines plus up to two extra Next items:
   `Last:` one sentence summarizing the newest handoff (do not paste it).
   `Now:` branch, uncommitted file count or "clean", goal, board.
   `Next:` one to three items from the handoff's "Next"; flag commits newer than the handoff that it does not mention; list unmerged branches or worktrees the handoff says can be removed.

Print nothing else: no usage, budget or autopilot (that is `status`).
