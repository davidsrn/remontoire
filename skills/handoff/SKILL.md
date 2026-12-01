---
name: handoff
description: Write the session handoff into STATUS.md, sign off on the coord board and commit. Only when the user asks.
disable-model-invocation: true
---
1. Run `rmt coord wait status-md "handoff"` to take the status-file lock.
2. Write a handoff of at most 5 lines directly below line 1 of the status file (path from `state.status` in `.remontoire.json`, default `STATUS.md`), summarizing this session's work. Each line must start with `HANDOFF <session-name>:` (the coord name of this session). Follow the handoff format in AGENTS.md.
3. Stage only the status file by path (`git add <status file>`, never `-A`, `.` or `commit -a`; other sessions may have edits in progress) and commit it.
4. Run `rmt coord release status-md`, then `rmt coord bye` (if it needs COORD_WHO on a protected branch, set one as in the coord skill).

If the current branch is protected, commit only when `git.allowOnProtected` in `.remontoire.json` covers the status file; otherwise stop, release the lock and tell the user why.

If `rmt` is not on PATH, run `node "<plugin-root>/bin/rmt"` (`../../bin/rmt` relative to this `SKILL.md`) with the same arguments.
