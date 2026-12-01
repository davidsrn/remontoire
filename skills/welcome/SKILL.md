---
name: welcome
description: After a byebye, print one ready-to-paste start prompt per session that signed off. Only when the user asks.
disable-model-invocation: true
---
Run `rmt broadcast welcome` and show its output verbatim (the user pastes each block into a new session).
Then suggest which sessions to restart first: device or blocking work before docs.

If `rmt` is not on PATH, run `node "<plugin-root>/bin/rmt"` (`../../bin/rmt` relative to this `SKILL.md`) with the same arguments.
