---
name: doctor
description: Check the remontoire setup and offer to fix each failing check
---
Run `rmt doctor` and show its output.

For each FAIL line, ask the user whether to fix it (a plain-text question is fine if you cannot ask interactively), and apply the fix when they agree.

If `rmt` is not on PATH, run `node "<plugin-root>/bin/rmt"` (`../../bin/rmt` relative to this `SKILL.md`) with the same arguments.
