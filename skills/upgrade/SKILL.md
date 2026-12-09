---
name: upgrade
description: Upgrade this repo's remontoire files to the current templates, on a branch with a PR. Only when the user asks.
disable-model-invocation: true
---
Run `rmt upgrade` and show the plan. If it prints `Nothing to upgrade.`, stop.

- Exit 2 means the test command is ambiguous. Ask the user to pick it, then rerun with `rmt upgrade --test-command "<cmd>"` (add `--apply` once the plan looks right). `--apply` saves it as `goal.check`.
- Otherwise run `rmt upgrade --apply`. It prints the worktree it created.
- Exit 1 means the upgrade was applied but some files have conflicts. In the printed worktree, resolve each conflicted file by keeping the project's own rules and taking remontoire's new wording and rules, then `git add` the files and commit `chore: resolve remontoire template conflicts`.
- Exit 3 is an error. Show the cleanup hint it printed.

Then run `rmt land` from the worktree and follow its output. When `rmt land` opened a PR (`pr` or `gitflow` mode) it used `--fill`, so then set the body with `gh pr edit <pr> --body "..."`. The body lists the inferred settings, the merged files with their match detail, and any resolved conflicts. Never merge unless `rmt land` says merge is auto.

If `rmt` is not on PATH, run `node "<plugin-root>/bin/rmt"` (`../../bin/rmt` relative to this `SKILL.md`) with the same arguments.
