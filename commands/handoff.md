---
description: Write the session handoff into STATUS.md, sign off on the coord board and commit
argument-hint: (no arguments)
---
1. Write a handoff of at most 5 lines directly below line 1 of the status file (path from `state.status` in `.remontoire.json`, default `STATUS.md`), summarizing this session's work. Follow the handoff format in AGENTS.md.
2. Run `rmt coord bye` (if it needs COORD_WHO on a protected branch, set one as in `/coord`).
3. Commit the docs change.

If the current branch is protected, commit only when `git.allowOnProtected` in `.remontoire.json` covers the status file; otherwise stop and tell the user why.
