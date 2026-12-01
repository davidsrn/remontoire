---
name: coord
description: Coordinate with other sessions (status, claim <res> "<why>", release <res>, wait <res>, with <res> ["<why>"] -- <cmd>, clean). Only when the user asks.
disable-model-invocation: true
---
Run `rmt coord` with the arguments (`status`, `claim <res> "<why>"`, `release <res>`, `wait <res>`, `with <res> ["<why>"] -- <cmd>`, `clean`) and show its output. If no arguments were passed, take them from the user's request. Default to `status` when there is none. `clean` maps to `rmt coord prune` (drops stale sessions with their locks and tickets). `with <res> ["<why>"] [--wait <s> | --no-wait] -- <cmd>` acquires the lock, keeps its heartbeat alive while `<cmd>` runs, and releases it on exit (`64` usage, `124` wait timeout, `125` held/blocked, otherwise the command's exit code or `128 + signal`).

If the command refuses because you are on a protected branch and COORD_WHO is unset, derive a short unique label (for example `claude-<topic>`) or ask the user for one, then rerun with `COORD_WHO=<label>` set in the environment. Do not just report the failure.

If `rmt` is not on PATH, run `node "<plugin-root>/bin/rmt"` (`../../bin/rmt` relative to this `SKILL.md`) with the same arguments.
