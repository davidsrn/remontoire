---
name: broadcast
description: Broadcast a message or lifecycle command (byebye, pause, resume, report, sync, say, status) to every session in this repository.
---
Run `rmt broadcast` with the arguments from the user's request (`byebye [minutes]`, `pause`, `resume`, `report`, `sync`, `say <text>`, or `status`) and show its output in one line.

This session receives the broadcast too: follow it like every other session.
For `report`, wait about a minute after following it, then run `rmt broadcast status` and show the acks.
For `byebye`, after your own byebye steps 1-5 run `rmt broadcast status --wait` (it blocks until every session on the coord board has acked, or until the byebye deadline) and show its last line to the user, then do step 6.
Add `--all` to reach every opted-in repo on this machine instead of just this one (needs multi-repo mode on: `rmt coord multirepo on`); it is refused otherwise.
