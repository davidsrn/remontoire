---
name: workflow-init
description: Scaffold the remontoire agent workflow (AGENTS.md, STATUS/PLAN files, worker agents, config, optional CI) into the current repo. Use when the user asks to set up or initialise the workflow in a repository.
---

# workflow-init

Interview the user one question at a time, then scaffold the repo with `rmt init`. Never overwrite an existing file.

## Questions (one per message, in this order)

1. `project`: one-line description of the project.
2. `testCommand`: the command that runs the tests or build (used in AGENTS.md gates and CI).
3. `mode`: `pr`, `local` or `gitflow`. Default `pr`.
4. `base`: base branch. Default `main`.
5. `merge`: `human` or `auto`. Default `human`. With `auto` a delegated reviewer posts PASS/FAIL on the PR and the main session merges on PASS plus green checks.
6. `coordination`: do several sessions run in parallel in this repo (include the Coordination section)? Default `false`.
7. `plannerModel`: model for planning and review. Default `opus`.
8. `workerModel`: model for implementation. Default `sonnet`.
9. `reReviewer`: add a Haiku re-reviewer for small fix re-reviews? Default `false`.
10. `ci`: write `.github/workflows/ci.yml` running the test command on pull requests? Default `true`.
11. `docsOnProtected`: allow docs-only commits directly on the protected branch (always true for `local` mode)? Default `false`.

## Steps

1. Write the answers as JSON to the scratchpad, for example:
   `{"project":"...","testCommand":"...","mode":"pr","base":"main","merge":"human","coordination":false,"plannerModel":"opus","workerModel":"sonnet","ci":true,"docsOnProtected":false}`
2. Run `rmt init <file>` from the repo root. Show the user the create list, the conflicts and the settings merge.
3. For each conflict, show a diff between the existing file and what the template would render, and ask the user per file what to do. Conflicting files are never touched by `rmt init`; apply any agreed edits by hand.
4. Run `rmt init <file> --apply`.
5. Print the manual steps:
   - Enable branch protection for the base branch on GitHub. With `merge` set to `auto` it must not require approving reviews.
   - Run `gh auth login` if `gh` is not authenticated.
   - Install the superpowers plugin if `claude plugin list` does not show it.
6. Run `rmt doctor` and show the user its output. Fix any `FAIL` line before finishing.
