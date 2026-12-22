# 3. Daily workflow

This page follows one session from start to finish, as the `AGENTS.md` that `/workflow-init` scaffolds defines it. Your copy of AGENTS.md is the authority for your repo; you can edit it. What follows describes the default.

## The shape of a session

1. Read the session brief and the state files.
2. Pick a task from PLAN.md.
3. Set a goal.
4. Design first, for anything non-trivial.
5. Delegate implementation, verify the gate, review.
6. Record the result and land the branch.
7. Report, and write a handoff before ending.

One topic per session. If you switch topics, or come back after a break of more than an hour, the rules say to write the handoff and start a fresh session instead of continuing a large one.

## 1. The session brief and the first reads

When a session starts, the `session-brief` hook prints a short brief into the agent's context: STATUS line 1, the model for each effort tier (and a warning if `forceEffort` is active), the latest handoffs, the coordination board (after pruning stale sessions and locks), the lock names, the last broadcast if one is still live, and, in `pr` and `gitflow` modes, worktrees whose pull request has merged.

The agent then reads, and only reads:

- STATUS.md line 1 and the current handoff.
- The Open section of QUESTIONS.md.
- The unchecked items of PLAN.md, and the lines around the one it picks.

It greps DECISIONS.md and NICE_TO_HAVE.md rather than reading them. If line 1 of STATUS.md is `ALL_DONE` or `BLOCKED`, it stops.

## 2. Picking a task

The agent lists candidate tasks, small ones first, and waits. It does not start a task you have not picked. If you want it to work through PLAN.md unattended, say so; in an interactive session it then runs `rmt autopilot on` (or you run `/rmt:autopilot on`), which paces it around usage limits. `/rmt:usage` shows the current 5h and 7d line; `/rmt:status` runs `rmt status` (showing usage, budget, the coord board, the goal, autopilot and STATUS.md line 1 in one command, skipping Claude-only lines when `claude` is omitted from `hosts`). At the start of a session, `/rmt:catchup` runs `rmt status --catchup` to give a short Last / Now / Next summary instead. See [Usage limits and autopilot](05-usage-and-autopilot.md).

Before a long task the agent runs `rmt budget` to see how much of the session budget is left, and picks a shorter task if little remains.

A PLAN.md entry looks like this:

```
## M2: billing
- [ ] M2.1 [medium]: add proration to the invoice builder; gate `npm test`
- [ ] M2.2 [high]: redesign the retry queue so jobs survive a restart

### M21.62: retries
  - [ ] T1: add backoff jitter
```

Top-level IDs (`M2.1`, `F7.1`), `Task 3`, and nested subtask IDs (`M21.62-T1`) are all understood by `rmt start` and `rmt goal`. The tag is the effort tier; untagged tasks are classified by the main session.

To start a picked task in one command, run:

```
rmt start M2.1
```

(or `/rmt:start M2.1`). It checks that the task exists and is unchecked in `PLAN.md`, claims `task-M2.1` when `coord.enabled` is true or another session is active on the board, creates the branch and worktree (`feat/<slug>` in `pr`/`local` modes, `feature/<slug>` in `gitflow`, or `git.branchPrefix` when set; override per call with `--branch <name>`), and sets the session goal using `goal.check` unless `--check <cmd>` or `--no-check` is passed.

## 3. The goal

Each session carries one goal. With none set, the `session-goal` hook nudges at session start. The agent sets it from the picked task:

```
rmt goal set "Add proration to the invoice builder" --task "M2.1" --check "npm test"
```

The `--check` command is the gate; leave it out for docs-only tasks. `/rmt:goal` does the same (`set`, `status`, `done`, `clear`), and for `set` without `--check` it offers the repo's test command as the check. On every prompt the hook shows `Session goal: ...` so the objective survives long sessions and compaction. When the work is done the agent runs:

```
rmt goal done
```

With a check, it runs the command in the task's worktree, also when called from the main checkout, killed after `goal.checkTimeoutSeconds` (600 by default). If the check passes, it marks the goal done and prints the wrap-up steps: commit, a dated STATUS line, the handoff, a reminder naming the goal's own PLAN line when `--task` matches an unticked `- [ ]` entry (including nested subtasks such as `M21.62-T1` and `Task 3`), and a ready-to-paste `rmt goal set ...` line for the next unchecked PLAN task. Step 4 tells the session to start a new session for the next task and give you a self-contained continuation prompt. Local `rmt land --run` and `rmt land --cleanup` (when it removes a merged worktree) print a one-line reminder to write the STATUS handoff and suggest a new session. On failure it prints `goal check failed (exit N): <check>` and the last lines of its output, and exits 1. The check runs in bash (Git Bash on Windows), so `scripts/test.sh` or `./gradlew test` work as written. A request outside the goal gets a suggestion to start a new session, never a refusal. See the [command reference](09-reference.md#rmt-goal).

## 4. Specs and design review

For anything non-trivial the agent starts by interrogating the design with you: clarifying questions and challenged assumptions, no code. Where superpowers is installed it uses `superpowers:brainstorming` and `superpowers:writing-plans` for this.

The agreed design goes into `docs/specs/<name>.md`, using the template: intent, design, rubric, edge cases, open questions. The rubric matters most. It states, before any code exists, what "done" means: exact commands, edge cases that need tests, and the gate passing with no failures and no warnings.

Then the `reviewer` agent runs in design-check mode in a fresh context. It explains the system back, lists gaps and edge cases, and answers `READY` or `NOT READY`. Fix the spec until it is `READY`. Judgement stays with you: agents surface decisions and trade-offs and do not rubber-stamp.

Small, clear tasks skip the spec.

## 5. Delegating to workers

The main session keeps the strongest model for planning, specs, reviews and debugging stuck problems, and sends implementation to a cheaper worker. It picks the tier like this:

- `low`: single-file doc, config or mechanical edits, and small fix re-reviews under about 100 lines.
- `medium`: standard tasks touching one to four files with a clear spec.
- `high`: cross-cutting architecture, subtle invariants, whole-branch reviews, and debugging after two failed gate rounds.

A tag in PLAN.md wins; otherwise the main session classifies without spawning a separate classifier. `models.forceEffort` overrides all of it; `/rmt:effort low|medium|high` sets it and `/rmt:effort off` clears it. Which model a tier maps to is in `.remontoire.json`.

A good brief is self-contained. It starts with "Read docs/AGENT_CONTEXT.md first", names the exact files and spec sections, gives the gate command, and asks for a report in the schema in AGENT_CONTEXT.md. The worker's report has a fixed shape: Status (`DONE`, `DONE_WITH_CONCERNS`, `BLOCKED` or `NEEDS_CONTEXT`), commits, the gate command and its one-line result, and concerns.

Workers run only the tests for what they changed while they work, and the full test command once at the end. They list other work they notice under concerns instead of doing it.

Do not take `DONE` at face value. The main session runs the gate itself. A gate passes only with 0 failures and 0 warnings in test, build and lint output; a warning counts as a failure. Then the `reviewer` reviews the diff in code-review mode and answers `PASS` or `FAIL` with findings, most serious first.

If you enabled the optional `re-reviewer`, a small fix round (a diff under about 100 lines with no new files) goes to it instead. It marks each open finding `ADDRESSED` or `NOT ADDRESSED`. Larger or riskier fixes go back to the `reviewer`.

Limits that keep this from looping:

- At most 3 fix rounds per gate. If the gate or review is still red after 3 rounds in a row, the session stops instead of trying another round or a new approach. It writes a blocking entry in QUESTIONS.md with the gate, the last findings, what each round tried and the approach it would try next, sets STATUS.md to `BLOCKED`, and ends the run.
- Exception: a reviewer may end a FAIL report with `READY_AFTER_FIXES: <list>`, but only when every blocking finding is mechanical and its exact fix is fully specified. If round 3 is red with that line, the session applies exactly the listed fixes, re-runs the gate and, if it passes, treats the review as passed without a 4th review round, logging one line in DECISIONS.md. If the gate fails or any finding is not on the list, the rule above applies.
- A review finding that is wrong can be dropped, but only with evidence and a line in DECISIONS.md; it then does not count as red. A failing gate can never be dropped, and with merge policy `auto` the reviewer must still give `PASS`.
- If the same build or test error repeats twice, stop delegating and debug it in the main session.

To save context, workers send build and test output to a file and bring back only the tail or the error lines.

## 6. Branches and worktrees

Task work never goes directly on the base branch. Each task gets its own branch in a git worktree under `worktrees/<branch>`, so several tasks (or several sessions) can proceed without trampling each other's working tree. `rmt start M2.1` creates this worktree automatically (using `git.branchPrefix`, or `feat/` / `feature/` by mode), or you can create one manually:

```
git worktree add worktrees/m2-1-proration -b m2-1-proration main
```

The worker commits there, and the main session verifies the gate there too. The `worktrees/` directory is in `.gitignore`.

### The protected-branch guard

The `guard-protected-commit` hook watches the agent's shell commands. When it sees a `git commit` while the current branch is in `git.protected`, it denies the call if the commit includes files not matched by `git.allowOnProtected`, and tells the agent to use a worktree and `rmt land`. It checks staged files. A commit with `-a` or `--all` is denied outright while tracked files have unstaged changes: the main checkout is shared, and `-a` would pick up another session's edits in progress, so the agent stages its own files by path instead. It lets a merge in progress through. In a `chore(release)` commit, files matching `git.releaseFiles` are also allowed.

By default `allowOnProtected` is empty, so nothing is allowed on the protected branch in `pr` and `gitflow` modes. If you answered yes to `docsOnProtected`, or you use `local` mode, it allows Markdown files, `docs/`, the config file and the host folders. That is why small edits to PLAN, STATUS, DECISIONS and QUESTIONS can go straight on the base branch while code cannot.

Those docs commits follow a fixed order so the base branch never claims more than it has: the PLAN tick and the STATUS line for a task are written only after its merge is on the base branch, under the `status-md` lock (`rmt coord wait status-md`, pull, edit, `git add <path>`, commit, push, release). Task branches leave those files alone, because their copy goes stale as the base branch moves. Without docs on the base branch, the tick is committed on the task branch right before landing, so it merges together with the code.

`guard-protected-commit` covers commands the agent runs; the `commit-msg` git hook installed by `rmt init` (`rmt guard-commit`) enforces the same rule on commits you type in your own terminal. Pair it with branch protection on the remote.

## Landing work

Run `rmt land` (or `/rmt:land`) from the task branch worktree and follow what it prints. It behaves by `git.mode`. The [command reference](09-reference.md#rmt-land) has the details.

Before it pushes or merges anything, it checks the branch:

- **Secrets.** If any commit on the branch adds something that looks like a key, landing stops, even if a later commit removes it: the old commit would still be pushed or merged. See `guard.secrets` in [Configuration](07-configuration.md#guard).
- **Conflicts.** It asks git which files would conflict with the base, without touching a checkout (git 2.38 or later). In `local` mode it stops; in `pr` and `gitflow` modes it prints `CONFLICTS: ...` and still pushes.
- **A base that moved on.** `BEHIND BASE: ...` means two green branches could still break each other: merge the base in and run the checks again.
- **Tests that went away.** `TESTS SKIPPED: ...` and `FEWER TESTS: ...` point at new skip or only markers and at branches that remove more tests than they add. They are heuristics and never stop a landing.

`rmt status --catchup` lists task branches that conflict with the base or with each other (`conflicts:`), so you can see it before landing.

### pr

`rmt land` pushes the branch and runs `gh pr create --base <base> --fill`, or reports the existing PR. It needs an `origin` remote and an authenticated `gh`; without them it prints the manual commands.

With `merge` set to `human` (the default), you review and merge the PR. With `merge` set to `auto`, `rmt land` prints the next steps and does not merge: a delegated reviewer posts `PASS` or `FAIL` as a PR comment, and on `PASS` plus green checks the main session runs `gh pr merge --merge --delete-branch <pr>`, then `rmt land --cleanup`. While the init PR is still unmerged, `.claude/agents/reviewer.md` is on the branch but not on the base; `rmt land` then says to delegate the review to a general-purpose agent whose prompt is the body of that file.

### gitflow

The same as `pr`, with the base set to your integration branch (`develop` or `dev`). When the base is not `main`, `/workflow-init` protects `main` as well.

### local

For repos with no pull request flow. `rmt land` prints the steps:

```
git -C <main checkout> merge --no-ff <branch>
git -C <main checkout> worktree remove <worktree>
```

`local` mode never pushes. Run `rmt land --run` to execute them (and print `PLAN TICK MISSING: ...` if the merged task's line in `state.plan` on `git.base` is still `- [ ]`; `PLAN OPEN: ...` when the parent still has open subtasks, `PLAN LINE MISSING: ...` when a named subtask has no line). The main checkout must be on the base branch first, or it refuses. If the branch conflicts, it lists the files and merges nothing: merge the base into the task branch, fix the conflict there and run it again. A merge that fails for another reason (a hook, for example) is aborted, so the main checkout is left as it was. When the coordination board is in use, `--run` holds the `land` lock, so two sessions never merge at the same time.

### Cleaning up

```
rmt land --cleanup
```

removes worktrees and branches whose work is already on `git.base`: in `pr` and `gitflow` modes via strict git ancestry first, then one `gh pr list --state merged` lookup (the 200 most recent merged PRs) for squash/remote merges: a worktree counts only when its branch tip equals the merged PR's head, so a reused branch name is not enough. If that lookup fails or times out (20 s), it prints `GitHub check skipped (...)` and removes only the worktrees git proves merged, so offline cleanup still works. In `local` mode it uses strict git ancestry only (requiring real commits or cherry-picks in the branch reflog, skipping 0-commit and fast-forward-only branches). It also runs `git worktree prune`, removes empty or dead-pointer orphan directories under `git.worktreeDir` while preserving non-empty unregistered directories, and prints `PLAN TICK MISSING: ...` (exit 0) for any merged task still unticked in `state.plan` on `git.base` / `origin/<base>` (or `PLAN OPEN: ...` / `PLAN LINE MISSING: ...`, see the reference). The session brief reminds you when there are merged worktrees to clean up in `pr` and `gitflow` modes; it gives that check 4 seconds and, if it is skipped, adds a `Merged-worktree check skipped (...)` line.

### Finding missed work

```
rmt status missed
```

The PLAN reminder only runs while a worktree is landed or cleaned up. If you miss it, or remove the worktree by hand, nothing reports it again. `rmt status missed` lists merged branches whose PLAN line is still unticked, merged branches with no PLAN line, unmerged branches idle for `git.idleBranchDays` days (default 7), handoffs tagged with a merged branch (`rmt land --cleanup` retires them, also when the worktree is gone), and merged worktrees that cleanup keeps, with the files that block them. It only reads. A merged PR counts for a tagged handoff when the local branch tip equals the PR head or is its ancestor, or, when the branch is gone, when the PR merged on or after the handoff's date. The session brief shows a one-line count when there is something to report, for example `Missed work: 7 PLAN items with merged work, not ticked, 19 branches idle 7+ days; run rmt status missed`. In `local` mode the brief shows only the idle count.

A listed PLAN item is not always forgotten: a task with several parts stays unticked until its last branch is merged, and the report cannot tell when its parts are not boxes of their own in the plan.

If a task is merged but still needs a manual check, or has parts left, leave the box unticked and add a marker to the line:

```
- [ ] T2 (merged 2026-12-02 PR #12; open: check on a real device) Pairing screen
```

The line is then listed under `Waiting for a manual check`, is not counted in the brief, and `rmt land --cleanup` no longer prints `PLAN TICK MISSING` for it. Tick the box when the check is done. Only the 200 most recent merged PRs are checked. When GitHub cannot be reached the list is partial, and the idle section can include branches that were squash-merged. A task reopened after its merge is reported until its line has the marker or a new id.

## 7. Recording the result

After the gate passes, the review is `PASS` and the branch has landed:

1. If docs are disallowed on `git.base`, commit the PLAN tick and dated STATUS line on the task branch right before landing.
2. Otherwise, once the merge is on `git.base`, take `status-md` (`rmt coord wait status-md`), pull, tick the box in PLAN.md, stage it by path, commit, push, and release `status-md`. Then run `rmt status add "<sentence>"` for the dated one-sentence line and push. It takes the lock and commits by itself, so never run it inside your own `status-md` hold.

`rmt status add` keeps STATUS.md within `state.maxDated` dated lines, moving the oldest to `docs/STATUS_ARCHIVE.md` in the same write. Line 1 and the handoffs stay. `rmt land` retires the landed task's handoff and adds a dated line for it. `rmt status tidy` repairs a STATUS.md that drifted (see the [reference](09-reference.md#rmt-status)).

## 8. Questions, decisions and ideas

Agents decide reversible things themselves and log them in DECISIONS.md, one line each: date, decision, why. Library choices, file layout and test thresholds that turn out to be unrealistic all fall here.

They escalate to you, through QUESTIONS.md, only for taste calls PLAN.md marks as blocking, anything needing accounts, payments or credentials, and legal or licensing questions.

- A non-blocking question: the agent writes it and keeps working on other tasks.
- A blocking one: it writes it, sets STATUS.md line 1 to `BLOCKED`, and ends the run.

To unblock, answer in QUESTIONS.md (move it to Answered) and set line 1 back to `IN_PROGRESS`.

If a task tempts an agent toward something not in the plan, it notes the idea in NICE_TO_HAVE.md instead. Agents never implement from that file, and never publish anything or push to a remote other than `origin`.

## 9. The handoff

Before ending a session or switching topics, the agent runs `rmt handoff "<summary>"` while work stays open, or `rmt handoff --done "<summary>"` when it is finished: a handoff of at most five lines at the top of STATUS.md, below line 1, giving the branch or worktree, its state, anything uncommitted or unverified, and the next step. STATUS.md is edited by hand only for line 1 and the `- Gotchas:` line.

The next session reads exactly this, and so does the session after a context compaction. Autopilot sessions write one at every task boundary.

When a handoff or `rmt land` is written, handoffs of other sessions that carry no branch tag and whose session is no longer live (no fresh file under `<coord dir>/sessions/`, judged by `coord.staleHours`) are moved to `state.archive` in the same write, and the move is noted in `<coord dir>/handoffs.json`. Nothing is deleted. Tagged handoffs, the writing session's own and those of live sessions stay. Set `state.supersedeHandoffs` to `false` to turn this off.

One detail worth knowing: the session brief and `/welcome` pick out handoff lines that begin with `HANDOFF`, and match a session to its handoff by its name. `rmt handoff "<summary>"` (run by `/rmt:handoff`, with optional `--done`, `--takes-over <name>`, `--restore <name>` (moves that session's newest archived handoff back into `STATUS.md`), `--who <name>`, `--keep-coord`, `--no-commit`) automates the whole sequence: it acquires `status-md`, normalizes each of up to 5 lines to `HANDOFF <who> <YYYY-MM-DD> [<branch>]: ...` (the tag appears on a task branch), moves any earlier `HANDOFF <who>` lines, handoffs past `state.maxHandoffs` and dated lines past `state.maxDated` into `state.archive`, skips committing cleanly when `STATUS.md` is git-ignored/excluded or disallowed on a protected branch (otherwise staging only the modified state files and committing `docs(status): handoff <who>`), releases `status-md`, and runs `rmt coord bye` unless `--keep-coord` is passed.

```
IN_PROGRESS
HANDOFF m2-1-proration: worktrees/m2-1-proration, gate green, review pending. Next: run reviewer on the diff, then rmt land.
```

## Context hygiene

The rules that keep sessions cheap:

- Worker briefs are self-contained and ask for short reports.
- Build and test output goes to a file; only the tail or the errors come back.
- Run `rmt budget` before a long task.
- One topic per session; hand off and restart rather than grow a huge context.

Next: [Coordination](04-coordination.md).
