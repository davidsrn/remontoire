---
description: Turn autopilot on or off for this session, or show its state (on, off, status)
argument-hint: [on | off | status]
---
Run `rmt autopilot $ARGUMENTS` (default `status` when empty) and show its output in one line.

After `on`, remind the user that autopilot pauses at `autopilot.pause5h` % of 5h usage (read it from `.remontoire.json`, default 80) and resumes after the reset.
