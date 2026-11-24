# Agent context

{{project}}

Read this first. Then read only the files named in your brief.

## Rules
- Do the one task in your brief. Do not spawn subagents.
- Test command: `{{testCommand}}`
- Send long output to a file; report only the tail or the error lines.
- Commit only on your task branch, never on `{{base}}`.

## Report schema
Reply with at most ~15 lines:
- Status: DONE | DONE_WITH_CONCERNS | BLOCKED | NEEDS_CONTEXT
- Commits: short SHA and subject
- Gate: the command you ran and the one-line result
- Concerns: anything you doubt
