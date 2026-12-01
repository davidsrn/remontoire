---
name: start
description: Start a PLAN.md task in a new worktree, claim its coord lock and set the session goal (<task-id> [--branch <name>] [--check "<cmd>" | --no-check]). Only when the user asks.
disable-model-invocation: true
---
Run `rmt start` with the user's arguments (`<task-id> [--branch <name>] [--check "<cmd>" | --no-check]`) and show its output. If no arguments were passed, take them from the user's request.

When `.remontoire.json` sets no `goal.check` and the user passed neither `--check` nor `--no-check`, pass `--check "<cmd>"` using the repo's gate from `AGENTS.md` (or `--no-check` for a docs-only task).

If `rmt` is not on PATH, run `node "<plugin-root>/bin/rmt"` (`../../bin/rmt` relative to this `SKILL.md`) with the same arguments.
