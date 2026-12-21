# AGENTS.md - shared repo rules (all agents)

{{project}}

If you were launched as a subagent or worker with a brief, follow the brief and `docs/AGENT_CONTEXT.md`: the orchestration steps below
(Every run, handoffs, landing, delegation) are for the main session only.

In the main session you are the orchestrator for this repo. The user picks the tasks; you plan, delegate and verify. Delegate
implementation to a cheaper/faster model when your tool supports it; keep the strongest model for planning,
specs, reviews and debugging stuck problems.

## Where things live
| Area | Path | Purpose |
|---|---|---|
| Specs | `docs/specs/` | Design docs and rubrics (template: `docs/specs/_TEMPLATE.md`) |
| Plan | `PLAN.md` | Task checklist and effort tags |
| State | `STATUS.md` (older lines in `{{archive}}`), `QUESTIONS.md`, `DECISIONS.md` | Handoffs, escalations, and reversible decisions |
| Worker brief rules | `docs/AGENT_CONTEXT.md` | Shared worker rules and report schema. Workers may not see this file: project rules they need go there |
| Config | `.remontoire.json` | Git mode, effort routing, thresholds |

Whoever adds or moves a spec or plan updates this table.
{{#if privateNotes}}Worktrees do not contain these files. Briefs give workers the absolute path of the spec or plan in the main checkout; workers read it there and never copy it into the worktree.
{{/if}}

## Design before code
- Start non-trivial work with interrogation: ask clarifying questions and challenge assumptions with no code.
  Say so when you disagree, and agree only after you have checked the reasoning yourself. Where `superpowers` is installed, use
  `superpowers:brainstorming` and `superpowers:writing-plans` instead of duplicating them.
- Record the agreed design and grading rubric in `docs/specs/` using `docs/specs/_TEMPLATE.md` before coding.
- Before implementation, run `reviewer` in design-check mode in a fresh context: it explains the system back,
  lists edge cases and gaps, and outputs `READY` or `NOT READY`.
- Judgement belongs to the human: agents surface decisions and trade-offs and never rubber-stamp.

## Every run
1. Read STATUS.md (line 1 + current handoff only) and the Open section of
   QUESTIONS.md. In PLAN.md read only unchecked items (`grep -n "\- \[ \]" PLAN.md`) and the lines around the
   one you pick. Never read DECISIONS.md or NICE_TO_HAVE.md whole; grep them.
2. If STATUS.md line 1 is `ALL_DONE` or `BLOCKED`, stop.
3. List candidate tasks (small ones first) and wait for the user to pick. Do not start a task the user has not
   picked; work through PLAN.md unattended only when the user says so. When they do in an interactive session, run
   `rmt autopilot on` (`off` once the plan is ALL_DONE/BLOCKED or the user takes over): hooks then pause you
   at the 5h threshold (`autopilot.pause5h` in `.remontoire.json`, default 80%) and wake you after the 5h reset,
   unless weekly usage is at `autopilot.stop7d` (default 90%) or more. While it is on, write the
   STATUS handoff and commit at every task boundary, and after a context compaction re-read the STATUS.md handoff first.
   If `rmt goal status` prints `no goal`, use `rmt start <id> --check "{{testCommand}}"` (or run `rmt goal set "<task>" --task "<task>" --check "{{testCommand}}"` when a worktree already exists;
   omit --check for docs-only tasks). When the goal is met, run `rmt goal done` and follow its steps.
   If the check fails, fix the cause or report the failure; never run `rmt goal clear` to get past a failed check.
   Delegate implementation to a worker with a self-contained brief (files, spec sections, gate). Workers
   do not spawn workers; all delegation happens from the main session.
4. Verify the gate yourself (run the commands). Do not take a worker's "done" at face value. The gate for
   code changes is: `{{testCommand}}`. A gate passes only with 0 failures and 0 warnings in test, build and
   lint output; warnings count as FAIL. `testCommand` may chain commands (`a && b && c`, run through bash), so put the
   whole gate (tests, type check, lint, format check) in it. When the session goal has a `--check`, `rmt goal done` runs it and keeps the exit code. Make warnings fail
   through tool flags (`-W error`, `--strict`, `--max-warnings 0`); never pipe gate output through `tail` or `grep`, a pipe hides the exit code.
   After a pass, re-run the gate only when the code has changed; `rmt goal done` runs its `--check` once more by itself.
5. Land the branch: run `rmt land` and follow it. Record the task as done only once its merge is on `{{base}}`: tick the box with `rmt plan tick <id>`
   (never by hand; pass the milestone, e.g. `M2-T14`, when the task id repeats) and add a dated one-sentence line with `rmt status add "<sentence>"`. `rmt land` retires the task's handoff; a newer handoff or land archives older untagged handoffs of sessions that are no longer live (`rmt handoff --restore <name>` brings one back).
   Never write done, merged or landed for work that is not on `{{base}}` yet.
6. When the picked tasks are done, report and wait. Before ending a session or switching topics, run `rmt handoff "<summary>"` while work stays open,
   or `rmt handoff --done "<summary>"` when it is finished (add `--takes-over <name>` when continuing another session's handoff), and end.
   rmt writes STATUS.md, keeps it within its caps and moves older lines to the archive. Edit STATUS.md by hand only for line 1 and the `- Gotchas:` line.

## Decide vs escalate
- Decide yourself and log in DECISIONS.md (one line: date, decision, why) for anything reversible:
  library choices, file layout, test thresholds that turn out unrealistic (justify).
- Escalate (write to QUESTIONS.md) only for: taste calls PLAN.md marks as blocking, anything needing
  accounts/payments/credentials, legal/licensing questions, a gate still red after 3 fix rounds (see Iteration limits).
  - Non-blocking question: write it, keep working on other tasks.
  - Blocking: write it, set STATUS.md line 1 to `BLOCKED`, end the run.
- Never implement anything from NICE_TO_HAVE.md; if a task tempts you there, note it in that file instead.
{{#if remoteMode}}- Never publish anything or push to a remote other than `origin`.
{{/if}}{{#if localMode}}- Never push, pull from or publish to any remote; this repo works in local mode (commits only).
{{/if}}

## Context hygiene
- Worker briefs start with "Read docs/AGENT_CONTEXT.md first" and give exact files, commands and the gate;
  ask for a report in the schema there.
- Send build, test and log output to a file (`cmd > out.log 2>&1`), check the exit code, then read only `tail -30`, the error lines, or a grep of the file.
  Never paste full build or log output into context.
- One topic per session. When switching topics or after a break of more than an hour, write the handoff and
  start a new session instead of continuing a large one.
- Run `rmt budget` (an estimate) before picking a long task; if little of the session budget is left, pick a short one.

## Iteration limits
- Max 3 fix rounds per gate. If the gate or review is still red (FAIL, NOT ADDRESSED, or a failing check) after
  3 rounds in a row, stop: do not start a 4th round or switch approach. Write a blocking entry in QUESTIONS.md
  (gate, the last findings or error lines, what each round tried, the approach you would try next), set
  STATUS.md line 1 to `BLOCKED`, and end the run.
- Exception: if round 3 is red but the report ends with `READY_AFTER_FIXES: <list>`, apply exactly the listed fixes
  (no other changes) and re-run the gate. If it passes, treat the review as passed without a 4th review round and log
  one line in DECISIONS.md (date, task, fixes applied). If the gate fails or any finding is not on the list, the
  BLOCKED rule above applies.
- Check each review finding against the code before you start a fix round: reviewers can be wrong. Drop a finding only
  with evidence (the code line, a test or the spec that shows it is wrong) and log it in DECISIONS.md. A dropped finding
  does not count as red. Never drop a failing gate. With merge policy `auto` the reviewer must still give PASS: send it
  the evidence.
- If the same build/test error repeats twice, stop delegating and debug it yourself.

## Engineering rules
- Git mode: `{{mode}}`. Base branch: `{{base}}`. Merge policy: `{{merge}}`.
- Never commit task work directly on `{{base}}`. Each task gets its own branch in a git worktree under
  `worktrees/<branch>`. Verify the gate there, then land it with `rmt land` and follow what it prints.
{{#if privateNotes}}- Exception: PLAN, STATUS, DECISIONS, QUESTIONS and specs are not tracked (`state.private`): edit them in place in the main checkout and never commit or `git add -f` them.
{{/if}}{{#if publicNotes}}- Exception: small edits to the repo rules and docs (PLAN, STATUS, DECISIONS, QUESTIONS) may be committed on `{{base}}`
  when `.remontoire.json` allows it. {{/if}}{{#if publicRemote}}Pull first, stage only your own files by path (`git add <path>`, never `-A`, `.` or
  `commit -a`), commit, then push.{{/if}}{{#if publicLocal}}Stage only your own files by path (`git add <path>`, never `-A`, `.` or
  `commit -a`), then commit.{{/if}}{{#if publicNotes}} When docs are allowed on `{{base}}`, do not edit those files on task branches; their copy
  there goes stale as `{{base}}` moves.
{{/if}}{{#if coordRemote}}- Several sessions share the main checkout: wrap every hand edit and commit of other docs on `{{base}}` in the `status-md` lock
  (`rmt coord wait status-md "<why>"` before editing, `rmt coord release status-md` after the push); `rmt status`, `handoff` and `land` lock themselves.
{{/if}}{{#if coordLocal}}- Several sessions share the main checkout: wrap every hand edit and commit of other docs on `{{base}}` in the `status-md` lock
  (`rmt coord wait status-md "<why>"` before editing, `rmt coord release status-md` after the commit); `rmt status`, `handoff` and `land` lock themselves.
{{/if}}{{#if coordPrivate}}- Several sessions share the main checkout: wrap every hand edit of the notes in the `status-md` lock
  (`rmt coord wait status-md "<why>"` before editing, `rmt coord release status-md` after); `rmt status`, `handoff` and `land` lock themselves.
{{/if}}- Keep commits small, one task per commit.
- Effort routing (3 tiers): tasks in `PLAN.md` may tag `[low]`, `[medium]`, or `[high]`. When untagged, classify before delegating without spawning a separate classifier: `low` for single-file doc/config/mechanical edits or small fix re-reviews (<100 lines); `medium` for standard 1-4 file tasks with clear specs; `high` for cross-cutting architecture, subtle invariants, whole-branch reviews, or debugging after 2 failed gate rounds. Set `models.forceEffort` (`"low"`, `"medium"`, or `"high"`) in `.remontoire.json` to override all delegated tiers; hooks enforce it.
{{#if plannerModel}}- Worker models: planning and review on `{{plannerModel}}`, implementation on `{{workerModel}}`.
{{/if}}
{{#if agyHigh}}- Antigravity tiers: high `{{agyHigh}}`, medium `{{agyMedium}}`, low `{{agyLow}}` (`models.antigravity` in `.remontoire.json`).
{{/if}}
{{#if reReviewer}}
- Fix rounds: route the scoped re-review of a fix round to `re-reviewer` only when the fix diff adds no new files and is under about 100 changed lines. Full task reviews and larger or risky fixes go to `reviewer`.
{{/if}}
{{#if coordination}}

## Coordination (shared tasks and resources)
- Session start: `rmt coord hello "<what>"`; session end: `rmt coord bye`. Your name is your branch;
  on the base branch prefix every call with a fixed unique `COORD_WHO=<tool>-<topic>` (shell state does not persist).
- Before starting a PLAN task: `rmt coord claim task-<id> "<why>"`; if held, pick another task.
- Before using a shared resource (a device, a port, a test environment): use `rmt coord with <res> "<why>" -- <cmd>` to acquire the lock, auto-heartbeat while running, and release on exit; otherwise `claim` it before and `release` right after.
- Claim the device lock before installing or running on a device (`rmt coord claim <device> "<why>"`), `wait` if it is held, `release` after, or wrap the command with `rmt coord with <device> "<why>" -- <cmd>`.
- Use only the lock names in `coord.locks.shared` / `coord.locks.local` of `.remontoire.json` (the session brief lists them). For a new name, add it to `coord.locks.local` (or `shared` for a device) there instead of inventing one ad hoc.
- To get a busy resource, use `rmt coord wait <res> "<why>"` (in the background if your tool supports it); do not poll or message.
- A background polling loop (`until ...; do sleep N; done`) needs a deadline, e.g. `timeout 3600 bash -c 'until ...; do sleep 15; done'`. Stop it (TaskStop in Claude Code) once you have its result or no longer need it.
- Run `beat <res>` while holding a lock for more than 10 min (locks other than `task-<id>` expire after their TTL, 15 min by default, without a heartbeat).
- Check `rmt coord status` instead of asking other sessions what they are doing.
- Before a history rewrite, force-push, remote change or branch switch in the main checkout, tell the sessions on the coord board first.
- Switch branches only in your own worktree, never in the main checkout.
- To reach other sessions, use the host's session messaging when it has one; otherwise `rmt broadcast say "<text>"`.
{{/if}}
