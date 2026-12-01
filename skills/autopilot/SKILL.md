---
name: autopilot
description: Turn autopilot on or off for this session, or show its state (on, off, status). Only when the user asks.
disable-model-invocation: true
---
Run `rmt autopilot` with the argument `on`, `off` or `status` and show its output in one line. If no arguments were passed, take them from the user's request. Default to `status` when there is none.

After `on`, remind the user that autopilot pauses at `autopilot.pause5h` % of 5h usage (read it from `.remontoire.json`, default 80) and resumes after the reset.

If `rmt` is not on PATH, run `node "<plugin-root>/bin/rmt"` (`../../bin/rmt` relative to this `SKILL.md`) with the same arguments.
