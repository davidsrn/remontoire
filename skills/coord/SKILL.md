---
name: coord
description: Coordinate with other sessions (status, claim <res> "<why>", release <res>, wait <res>, clean). Only when the user asks.
disable-model-invocation: true
---
Run `rmt coord` with the arguments (`status`, `claim <res> "<why>"`, `release <res>`, `wait <res>`, `clean`) and show its output. If no arguments were passed, take them from the user's request. Default to `status` when there is none. `clean` maps to `rmt coord prune` (drops stale sessions with their locks and tickets).

If the command refuses because you are on a protected branch and COORD_WHO is unset, derive a short unique label (for example `claude-<topic>`) or ask the user for one, then rerun with `COORD_WHO=<label>` set in the environment. Do not just report the failure.
