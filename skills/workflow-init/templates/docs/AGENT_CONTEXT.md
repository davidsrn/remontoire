# Agent context

{{project}}

Read this first. Then read only the files named in your brief.

## Where things live
- Specs: `docs/specs/` (template: `docs/specs/_TEMPLATE.md`)
- Plan and state: `PLAN.md`, `STATUS.md`, `QUESTIONS.md`, `DECISIONS.md`
- Config: `.remontoire.json`
{{#if privateNotes}}- Worktrees do not contain these files. Your brief gives the absolute path of the spec or plan in the main checkout; read it there and never copy it into the worktree.
{{/if}}

## Rules
- Do the one task in your brief. If you notice other work worth doing, list it under Concerns and leave it alone. Do not spawn subagents.
- Test command: `{{testCommand}}` (gate passes only with 0 failures and 0 warnings; warnings count as FAIL). It may chain several commands with `&&`; run all of it.
- Make warnings fail through tool flags (`-W error`, `--strict`, `--max-warnings 0`); never pipe gate output through `tail` or `grep`, a pipe hides the exit code.
- Send long output to a file (`cmd > out.log 2>&1`), check the exit code, then report only the tail or the error lines.
- While you work, run only the tests for what you changed. Run the full test command once at the end, on the code you commit; after it passes, run it again only if the code changes. Do not benchmark or compare old and new unless the brief asks. For a bug that is hard to reproduce or a risky change such as a migration, check as much as you need.
- You may not be able to run skills (such as humanizer). If docs prose needs a skill pass, say so in Concerns for the orchestrator.
{{#if stackPython}}- A shared venv with an editable install (`pip install -e .`) imports the main checkout in a worktree, so tests there check the wrong code. Set `PYTHONPATH=$PWD/src` (or the package dir) for the gate, or use a per-worktree venv.
{{/if}}- Commit only on your task branch, never on `{{base}}`.
- Every shell command must set its description (the `description` parameter on Claude Code's Bash tool; `toolSummary` on Antigravity's `run_command` when it offers that field): a short plain-words line saying what the command does (5-10 words), never the command text itself. The orchestrator and the user follow your progress by it.
- Never start an interpreter that reads stdin (`python -`, a bare `python` or `node`); write the script to a file and run that.
- Never rebase, amend or force-push a branch you have already pushed.

## Report schema
Reply with these fields only, one or two lines each:
- Status: DONE | DONE_WITH_CONCERNS | BLOCKED | NEEDS_CONTEXT
- Commits: short SHA and subject
- Gate: the command you ran and the one-line result
- Concerns: anything you doubt, and other work you noticed (that alone does not make it DONE_WITH_CONCERNS)
