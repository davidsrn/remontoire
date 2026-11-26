---
description: Broadcast to every Claude session in this repo (byebye [min], pause, resume, report, sync, say <text>, status)
argument-hint: byebye [minutes] | pause | resume | report | sync | say <text> | status
---
Run `rmt broadcast $ARGUMENTS` and show its output in one line.

This session receives the broadcast too (on the hook after that command): follow it like every other session.
For `report`, wait about a minute after following it, then run `rmt broadcast status` and show the acks.
For `byebye`, after your own byebye steps 1-5 run `rmt broadcast status --wait` (it blocks until every session
on the coord board has acked, or until the byebye deadline) and show its last line to the user, then do step 6.
Add `--all` to reach every opted-in repo on this machine instead of just this one (needs multi-repo mode on: `rmt coord multirepo on`); it is refused otherwise.
