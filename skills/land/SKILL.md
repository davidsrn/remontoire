---
name: land
description: Land the current worktree branch with rmt land (or --cleanup merged worktrees). Only when the user asks.
disable-model-invocation: true
---
Run `rmt land` (from a task branch worktree, or with `--cleanup` from any checkout) using the user's arguments and show its output, including the PR URL when one is created.

When `--cleanup` reports `PLAN TICK MISSING:` lines, list them so the user can tick `PLAN.md` on the base branch. `PLAN OPEN:` means leave the parent unticked, and `PLAN LINE MISSING:` means the plan needs a line or the branch id is wrong; never tick the parent for those. When the command prints that merge is auto, offer to start the reviewer step it describes. Never pass `--run`, never merge into the base branch, never tag.

If `rmt` is not on PATH, run `node "<plugin-root>/bin/rmt"` (`../../bin/rmt` relative to this `SKILL.md`) with the same arguments.
