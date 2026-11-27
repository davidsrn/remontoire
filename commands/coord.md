---
description: Coordinate with other sessions (status, claim <res> "<why>", release <res>, wait <res>, clean)
argument-hint: [status | claim <res> "<why>" | release <res> | wait <res> | clean]
---
Run `rmt coord $ARGUMENTS` (default `status` when empty) and show its output. `clean` maps to `rmt coord prune` (drops stale sessions with their locks and tickets).

If the command refuses because you are on a protected branch and COORD_WHO is unset, derive a short unique label (for example `claude-<topic>`) or ask the user for one, then rerun with `COORD_WHO=<label>` set in the environment. Do not just report the failure.
