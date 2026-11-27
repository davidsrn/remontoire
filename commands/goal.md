---
description: Set, show, finish or clear this session's goal (set "<task>" [--check "<cmd>"], status, done, clear)
argument-hint: [set "<task>" [--check "<cmd>"] | status | done | clear]
---
Run `rmt goal $ARGUMENTS` and show its output. With no arguments run `rmt goal status`.

For `set` without `--check`: `.remontoire.json` has no test command key, so find the repo's test command (the gates in AGENTS.md, or the Test step in `.github/workflows/ci.yml`).
Ask the user with AskUserQuestion whether to use it as `--check "<cmd>"`, with "no check" as an option, then run `rmt goal set` with the chosen flag.
For `done`: after it succeeds, follow the steps it prints.
