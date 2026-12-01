---
name: broadcast
description: Broadcast to every session in this repo (byebye [min], pause, resume, report, sync, say <text>, status). Only when the user asks.
disable-model-invocation: true
---
Run `rmt broadcast` with the arguments (`byebye [minutes]`, `pause`, `resume`, `report`, `sync`, `say <text>`, or `status`) and show its output in one line. If no arguments were passed, take them from the user's request.

This session receives the broadcast too (on the hook after that command): follow it like every other session.
For `report`, wait about a minute after following it, then run `rmt broadcast status` and show the acks.
For `byebye`, after your own byebye steps 1-5 run `rmt broadcast status --wait` (it blocks until every session on the coord board has acked, or until the byebye deadline) and show its last line to the user, then do step 6.
Add `--all` to reach every opted-in repo on this machine instead of just this one (needs multi-repo mode on: `rmt coord multirepo on`); it is refused otherwise.

If `rmt` is not on PATH, run `node "<plugin-root>/bin/rmt"` (`../../bin/rmt` relative to this `SKILL.md`) with the same arguments.
