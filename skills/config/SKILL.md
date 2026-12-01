---
name: config
description: Show and change remontoire settings with rmt config (show, get <key>, set <key> <value>, unset <key>). Only when the user asks.
disable-model-invocation: true
---
If no arguments were passed, take them from the user's request. If that gives arguments (`show`, `get <key>`, `set <key> <value>`, `unset <key>`), run `rmt config` with them and show its output, then stop.

Otherwise:
1. Run `rmt config show` and show the result.
2. Ask the user to pick changes, grouped by section (git, usage, autopilot, coord, models, and so on). Ask at most 4 questions at a time, one per section, and list the current value first in each question's options. Let the user skip a section. If you cannot ask interactive questions, list the sections as plain text and ask the user to reply.
3. Apply each chosen change with `rmt config set <key> <value>`. If `rmt config` exits 2, show its message and ask again.
4. Remind the user that `.remontoire.json` is tracked and needs a commit. On a protected branch, commit only when `git.allowOnProtected` covers it; otherwise tell the user why you did not.

If `rmt` is not on PATH, run `node "<plugin-root>/bin/rmt"` (`../../bin/rmt` relative to this `SKILL.md`) with the same arguments.
