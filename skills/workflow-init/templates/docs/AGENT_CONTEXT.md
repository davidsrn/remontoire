# Agent context

{{project}}

Read this first. Then read only the files named in your brief.

## Where things live
- Specs: `docs/specs/` (template: `docs/specs/_TEMPLATE.md`)
- Plan and state: `PLAN.md`, `STATUS.md`, `QUESTIONS.md`, `DECISIONS.md`
- Config: `.remontoire.json`

## Rules
- Do the one task in your brief. Do not spawn subagents.
- Test command: `{{testCommand}}` (gate passes only with 0 failures and 0 warnings; warnings count as FAIL).
- Send long output to a file; report only the tail or the error lines.
- Commit only on your task branch, never on `{{base}}`.
- Give every shell command a short description of what it does (the `description` field on Claude Code's Bash tool, `toolSummary` on Antigravity's `run_command`); the orchestrator and the user follow your progress by it.
- Never start an interpreter that reads stdin (`python -`, a bare `python` or `node`); write the script to a file and run that.
- Never rebase, amend or force-push a branch you have already pushed.

## Report schema
Reply with these fields only, one or two lines each:
- Status: DONE | DONE_WITH_CONCERNS | BLOCKED | NEEDS_CONTEXT
- Commits: short SHA and subject
- Gate: the command you ran and the one-line result
- Concerns: anything you doubt
