---
description: Show and change remontoire settings with rmt config
argument-hint: [show | get <key> | set <key> <value> | unset <key>]
---
If `$ARGUMENTS` is not empty, run `rmt config $ARGUMENTS` and show its output, then stop.

Otherwise:
1. Run `rmt config show` and show the result.
2. With AskUserQuestion, offer changes grouped by section (git, usage, autopilot, coord, models, and so on). Ask at most 4 questions per call, one per section, and list the current value first in each question's options. Let the user skip a section.
3. Apply each chosen change with `rmt config set <key> <value>`. If `rmt config` exits 2, show its message and ask again.
4. Remind the user that `.remontoire.json` is tracked and needs a commit. On a protected branch, commit only when `git.allowOnProtected` covers it; otherwise tell the user why you did not.
