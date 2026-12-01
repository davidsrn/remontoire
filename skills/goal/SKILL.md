---
name: goal
description: Set, show, finish or clear this session's goal (set "<task>" [--task "<id>"] [--check "<cmd>"], status, done, clear). Only when the user asks.
disable-model-invocation: true
---
Run `rmt goal` with the arguments (`set "<task>" [--task "<id>"] [--check "<cmd>"]`, `status`, `done`, `clear`) and show its output. If no arguments were passed, take them from the user's request. With none, run `rmt goal status`.

For `set` without `--check`: `.remontoire.json` has no test command key, so find the repo's test command (the gates in AGENTS.md, or the Test step in `.github/workflows/ci.yml`).
Ask the user whether to use it as `--check "<cmd>"`, with "no check" as an option (a plain-text question is fine if you cannot ask interactively), then run `rmt goal set` with the chosen flag.
For `done`: after it succeeds, follow the steps it prints.

If `rmt` is not on PATH, run `node "<plugin-root>/bin/rmt"` (`../../bin/rmt` relative to this `SKILL.md`) with the same arguments.
