# 9. Command reference

The slash commands and every `rmt` subcommand, with flags and exit codes. The other pages explain when and why to use them; this page is the lookup. `rmt help` lists the subcommands.

## Slash commands

The commands are skills, so every harness gets them (on Claude Code they stay namespaced `/rmt:<name>`). On Antigravity, `/goal` is a built-in host command, so invoke the session-goal skill as `/rmt:goal` (or ask to run `rmt goal ...`). Each runs the matching `rmt` command and shows the result. Skills with side effects (`start`, `goal`, `autopilot`, `broadcast`, `coord`, `config`, `effort`, `handoff`, `land`, `welcome`) are user-invoked only: `disable-model-invocation` where the harness honours it, `agents/openai.yaml` on Codex.

- `/workflow-init [auto]`: scaffolds the workflow into the current repo; see [Setup](02-setup.md#run-workflow-init)
- `/rmt:start <task-id> [--branch <name>] [--check "<cmd>" | --no-check]`: creates the task worktree from `PLAN.md`, claims `task-<id>` when coordination is active, and sets the session goal
- `/rmt:goal [set "<task>" [--task <t>] [--check "<cmd>"] | status | done | clear]`: `set` without `--check` offers the repo's test command as the check; after `done` it follows the printed wrap-up steps
- `/rmt:status`: runs `rmt status` for one view of usage, budget, coord board, goal, autopilot and STATUS.md line 1 (skipping Claude-only lines when `claude` is not in `hosts`)
- `/rmt:catchup`: runs `rmt status --catchup` for a short Last / Now / Next recap at the start of a session (newest handoff, git since then, goal, board); lighter than `/rmt:status`
- `/rmt:autopilot [on|off|status]`
- `/rmt:coord [status | claim <res> "<why>" | release <res> | wait <res> | with <res> ["<why>"] [--wait <s> | --no-wait] -- <cmd...> | clean]`: `clean` is `rmt coord prune`; `with` acquires (FIFO wait default 900s), auto-heartbeats, runs `<cmd...>` and releases on exit; on a protected branch it sets `COORD_WHO` when the command refuses without it
- `/rmt:land [--cleanup]`: never passes `--run`, merges or tags
- `/rmt:upgrade`: runs `rmt upgrade`, resolves ambiguous values and merge conflicts with you, then `rmt land`; see [rmt upgrade](#rmt-upgrade)
- `/rmt:doctor`: runs `rmt doctor` and offers to fix each FAIL
- `/rmt:usage`: the 5h/7d line
- `/rmt:handoff`: runs `rmt handoff "<summary>"` (takes the `status-md` lock, writes up to 5 `HANDOFF <who> <YYYY-MM-DD>:` lines under line 1, replaces prior handoffs for `<who>` and moves handoffs and dated lines past `state.maxHandoffs` / `state.maxDated` to `state.archive`, commits when allowed, releases the lock, and runs `rmt coord bye`)
- `/rmt:config [show | get <key> | set <key> <value> | unset <key>]`: with no arguments, walks through the settings by section
- `/rmt:effort [low|medium|high|off]`: sets or unsets `models.forceEffort`; with no arguments shows it

`/broadcast` and `/welcome` are described under [rmt broadcast](#rmt-broadcast).

## Hooks

The Claude Code hooks live in `hooks/hooks.json`; each script is named in `hooks.disabled` by its base name (for example `cache-keepalive`).

- `guard-protected-commit` (PreToolUse on `Bash` and `PowerShell`): in a repo with a `.remontoire.json`, denies `git commit` on a protected branch that stages task work or uses `-a` (see `git.protected`), also when a `git add` or `git rm` in the same command does the staging. On every branch it also denies bypassing git hooks: `git commit --no-verify` or `-n` (including `-nm`), `git push --no-verify`, `git -c core.hooksPath=...`, `git config core.hooksPath ...` and `GIT_CONFIG_KEY_<n>=core.hooksPath`. It sees through leading `VAR=val` assignments, `env`, `command`, `time`, `timeout`, `exec`, `nice`, `nohup`, `sudo` and `xargs` wrappers, `sh -c`, `bash -c`, `eval` and `pwsh -Command` (up to 4 levels deep), a leading `cd <dir>`, any git global option before the subcommand, abbreviated `--no-veri...`, quoted separators and line continuations; PowerShell commands are tokenized with PowerShell quoting (backtick escapes, backslash literal); reading or unsetting `core.hooksPath` is allowed. Known gaps: a command inside backticks or `$(...)`, in a script file, or built from variables is not inspected; and unsetting `core.hooksPath` switches off hooks that a repo runs through it (husky, lefthook). The reason tells the agent to fix what the hook reports. It also denies a python interpreter that reads its script from stdin (`python -`, `python3 - <<EOF`, `python.exe -`), in any repo; the reason tells the agent to write the script to a file.
- `guard-config` (PreToolUse on `Edit`, `Write`, `MultiEdit` and `NotebookEdit`): off unless `guard.protectConfigs` is set. Denies edits to an existing lint or format config file so a failing check is fixed in the code instead of by weakening the config. Creating a new file is allowed. Claude Code only.
- Off-switch: a script listed in `hooks.disabled` (or in the comma-separated `RMT_DISABLED_HOOKS` env var, merged with the config list) exits at once with no output, or the harmless no-op its event needs.

## rmt commands

`rmt <command> [args]`; commands: `usage`, `coord`, `autopilot`, `broadcast`, `land`, `init`, `doctor`, `statusline`, `budget`, `goal`, `config`, `guard-commit`, `start`, `status`, `handoff`, `plan`, `upgrade`, `report`, `agy`, `help`.

`rmt --version` (or `-v`) prints the installed version. The `commit-msg` hook probes it and skips the guard with one stderr line when `rmt` is on PATH but does not run. `rmt init` and `rmt upgrade --apply` rewrite an outdated hook of ours.

### rmt start

`rmt start <task-id> [--branch <name>] [--check "<cmd>" | --no-check]`: starts a task from `state.plan` in the main checkout's working tree.

- Parses top-level IDs (`F7.1`, `M21.53`), nested subtasks (`M21.62-T1`, `M21.62 T10`), and `Task 3` items (`lib/plan.js`), and refuses with exit 1 if missing or already ticked.
- Creates a git worktree under `git.worktreeDir` from `git.base` on `<prefix><slug>` (default prefix: `feature/` in `gitflow` mode, `feat/` in `pr`/`local` modes; override with `git.branchPrefix` or `--branch <name>`).
- When `coord.enabled` is true or non-stale sessions exist on the board, ensures session identity (`hello` if unpinned on a protected branch) and claims `task-<id>` before creating the worktree (rolling back the lock on git failure).
- Sets the session goal when a session id is present (`--check` overrides `goal.check`; `--no-check` omits the check). Exit codes: `0` success, `1` task/git/lock error, `2` usage, `3` outside git repo.

### rmt status

`rmt status [--json] [--catchup]`: gathers session and repo state in a single Node invocation.

- Default: prints `STATUS.md` line 1, `usage`, `budget`, `goal`, `autopilot`, and `coord` (skips Claude-only `usage`, `budget`, and `autopilot` when `hosts` omits `claude`).
- `--catchup` also prints `conflicts:` with the task branches (the first 8 worktrees) that conflict with the base or each other, committed work only.
- `--catchup`: prints `STATUS.md` line 1, newest 2 `HANDOFF` lines (collected across the main checkout and active worktrees so feature-branch handoffs appear immediately), current branch, dirty files, commits since the newest handoff date, unmerged branches vs `git.base`, `git worktree list`, `goal`, and `coord`. `--json` prints structured JSON in either mode.

`rmt status add "<text>" [--no-commit]`: adds one dated line (`<YYYY-MM-DD>: <text>`, one line of text) to `STATUS.md` under the `status-md` lock, moves dated lines past `state.maxDated` to `state.archive`, and commits `docs(status): add dated line` (committing is skipped in the same cases as `rmt handoff`).

`rmt status tidy [--dry-run] [--no-commit]`: rewrites `STATUS.md` in canonical shape and moves handoffs past `state.maxHandoffs` and dated lines past `state.maxDated` to `state.archive`; commits `docs(status): tidy`. `--dry-run` prints the lines it would move and writes nothing. Prints `nothing to tidy` when the file is already in shape.

`rmt status missed`: read-only report of work that was merged or left behind without being recorded. It never ticks, deletes, commits or fetches, and runs git with `GIT_OPTIONAL_LOCKS=0` so `git status` does not rewrite an index. The exit code is always 0. Empty sections are left out, and an empty report prints `nothing missed`. Any extra argument is a usage error (exit 2). Sections:
- `PLAN items with merged work, not ticked`: the task's line in `state.plan` is still `- [ ]` for a merged branch. A task with several parts can be listed while parts are left, unless they are boxes of their own in the plan. Several branches for one line give one entry.
- `Merged branches with no PLAN line`: the branch names a subtask that has no line in the plan.
- `Waiting for a manual check`: the line is unticked but carries the marker `(merged <date> PR #N; open: <what is left>)`. The parenthesis must start with `merged` and contain `; open: <text>`, and it may stand anywhere in the line. Without an `open:` part the line counts as missed. The marker also stops the `PLAN TICK MISSING` reminder of `rmt land --cleanup` and `rmt land --run`.
- `Unmerged branches idle for N+ days`: local branches not merged into `git.base`, not in `git.protected`, whose last commit is older than `git.idleBranchDays` and which are not the head of a merged PR. A branch with no commits of its own looks the same as base and is not listed.
- `Handoffs for merged branches`: handoffs tagged with a branch that a merged PR proves merged (the local branch tip equals the PR head or is its ancestor, or, when the branch is gone, the PR merged on or after the handoff's date). `rmt land --cleanup` retires them.
- `Merged worktrees that cleanup keeps`: merged worktrees that `rmt land --cleanup` will not remove because they are locked or have uncommitted or untracked files. Up to 5 files are named, then `+N more`. A worktree whose status cannot be read shows `git status failed`.

Merged branches come from one `gh pr list --state merged` call, so only the 200 most recent merged PRs are checked (the report says so when the limit is reached). When GitHub cannot be reached, in `local` mode, or without an `origin` remote, the report starts with `Partial list (<reason>)` and checks only branches that git proves merged; the idle section can then include branches that were squash-merged. A task that was reopened after its merge is reported until its line has the marker or gets a new id.

### rmt handoff

`rmt handoff "<text>" [--who <name>] [--keep-coord] [--no-commit]`: deterministically writes the session handoff (1–5 non-empty lines) and rotates `STATUS.md`.
`rmt handoff --done "<summary>" [--takes-over <name>]... [--who <name>] [--keep-coord] [--no-commit]`: closes the session's handoff instead (one-line summary, not combined with text).
`rmt handoff --restore <name> [--who <name>] [--no-commit]`: moves the newest archived handoff block of that session back into `STATUS.md`. It cannot be combined with text, `--done` or `--takes-over`, does not run `rmt coord bye` and does not supersede other handoffs.

- Normalizes each line to `HANDOFF <who> <YYYY-MM-DD>: <text>`, adding ` [<branch>]` after the date on a task branch, replaces any prior `HANDOFF <who>` lines (archiving them), and moves handoffs past `state.maxHandoffs` and dated lines past `state.maxDated` into `state.archive` under the `status-md` lock.
- `--done`: moves this session's handoff to `state.archive` and adds `<summary>` as a dated line. `--takes-over <name>` (repeatable) moves the handoff of `<name>` to `state.archive` too, for a session that continues it; it prints `no handoff for <name>` when there is none.
- Commits `docs(status): handoff <who>` staging only the touched state files by path, or skips committing with a note when `--no-commit`, when `state.status` is git-ignored (e.g. `.git/info/exclude`), or when on a protected branch without `git.allowOnProtected`.
- Superseding: in the same write, untagged handoffs of other sessions that are not live (no fresh file under `<coord dir>/sessions/`) move to `state.archive`; they are recorded in `<coord dir>/handoffs.json`, together with the handoffs that were restored. A live session's handoff stays and that session gets one `ask` broadcast. `state.supersedeHandoffs: false` turns this off.
- Signs off with `rmt coord bye` unless `--keep-coord` is passed. Exit codes: `0` success, `2` usage / >5 lines / missing identity on protected branch / lock timeout, `3` outside git repo.

### rmt plan

`rmt plan tick <id> [--note "<text>"] [--no-commit]`: ticks exactly one open `- [ ]` line in `state.plan`. `<id>` is anything `rmt start` accepts (`F10.3`, `T30`, `M21.62-T30`, `M21.62 T30`, or a branch name such as `feature/M21.62-T30-slug`) and matches the same lines as the PLAN tick reminder. One open match: the box becomes `- [x]`, `--note` appends ` (<text>)`, and it prints `ticked <line>`. Only already-ticked matches: prints `already ticked: <line>` (exit 0). No match: `no open PLAN line for <id>` (exit 1). A parent that still has open subtasks: prints `PLAN OPEN: <id> has <n> open subtask(s); tick them first` with their line numbers and exits 1. More than one open match, for example `T14` in two milestones: lists each candidate with its line number, asks for the milestone (`rmt plan tick M21.62-T30`), exits 1 and changes nothing. The write runs under the `plan-md` coord lock and commits `docs(plan): tick <id>` on the main checkout, skipped (and said so) when `state.plan` is git-ignored, on a protected branch not in `git.allowOnProtected`, or with `--no-commit`.

### rmt guard-commit

`rmt guard-commit --msg-file <file>`: the check the `commit-msg` git hook runs. Exit 2 with the reason on stderr when the commit is not allowed on a protected branch or, on any branch, adds a secret (`guard.secrets`), otherwise 0; any error exits 0.

### rmt usage

Prints `5h: ...` and `7d: ...` session usage, with `full about HH:MM at this pace` when the 5-hour window would fill before it resets. `--json` prints the raw JSON. Exits 1 with a message on failure. During a lockout with no reading under 15 min old it prints `HTTP 429: rate-limited until HH:MM` (or the other error) and `last reading N min old: ...`, and exits 1.

### rmt coord

Multi-session coordination board. State lives in `$COORD_DIR` or `<main checkout>/.coord`. The session name is `$COORD_WHO`, else the name this session said `hello` with (pinned to the session id, so it stays the same across worktrees and the main checkout), else the branch name (characters outside `[A-Za-z0-9._-]` become `-`); `rmt broadcast ack` uses the same name; on `main`, `master` or a detached HEAD, `hello`, `bye`, `claim`, `beat`, `release`, `wait` and `with` require `$COORD_WHO`.

- `hello "<what>"`: register this session
- `bye`: drop this session, its locks and tickets
- `claim <res> "<why>"`: take a lock (exit 1 if held; refused with `queued ...; use wait` while others are queued)
- `beat <res>`: heartbeat (also refreshes this session's own entry, as `claim`, `wait` and `with` do)
- `release <res> [--force]`: release (`--force` only for `task-*`)
- `wait <res> "<why>" [s]`: FIFO queue, prints `claimed` when acquired, exit 2 on timeout
- `with <res> ["<why>"] [--wait <s> | --no-wait] -- <cmd...>`: acquire `<res>` (FIFO wait default 900 s; `--no-wait` fails immediately if held), auto-heartbeat at `ttl/3` (refreshing the session's board entry too, and printing a one-time `[rmt coord with] warning:` on heartbeat failure), run `<cmd...>` in bash (Git Bash on Windows) and release on exit or signal (on Unix, `SIGTERM` is forwarded while `SIGINT` relies on the shared foreground process group before the grace-period tree kill); diagnostics go to stderr with `[rmt coord with]`; exit codes: `64` usage, `124` wait timeout, `125` held/queued under `--no-wait`, missing `COORD_WHO`, or spawn error, otherwise the child exit code (or `128 + signal`)
- `status`: sessions, LOCK and QUEUE lines; a session with no activity for `coord.staleHours` ends its line with `[STALE <N>h]`, and so does a LOCK line whose owner's session is stale (owner's hours) or has no session and no `claim` or `beat` for `coord.staleHours` (lock's hours); a lock past its own expiry shows `[STALE]`
- `prune`: remove stale sessions (local and, when the shared dir exists, every repo's) with their locks and queue tickets, then locks whose owner has no session and that had no `claim` or `beat` for `coord.staleHours`; prints `pruned <who>` per session, `pruned lock <res> (<owner>)` per lock, or `pruned nothing`. `session-brief` runs it at every session start
- `multirepo on|off|status`: switch multi-repo mode for this repo (writes only `coord.multiRepo` in the main checkout's config)

Resources: `task-<M>` never expires; `phone`, `watch`, `emu-<port>` expire after 15 minutes without a heartbeat. `coord.locks.ttl` overrides this per lock name (see [Configuration](07-configuration.md#coord)).

Multi-repo mode (`coord.multiRepo`, default off) lets repos on this machine share device locks. With it on, the lock names listed in `coord.locks.shared` (globs, default `phone`, `watch`, `emu-*`) live in a shared directory (`~/.remontoire/coord`, override `RMT_SHARED_DIR`) and all other locks stay per repo; `task-*` and `status-md` are never shared, and `coord.locks.local` lists repo-only lock names for agents to use; the session brief lists these names so every agent uses the same ones. A claim in one opted-in repo blocks the others and `wait` queues across them. `status` and the session brief also list the shared locks and the other repos' sessions as `<repo>/<who>`. Repos with the mode off keep their own board, as before. Switch it with `/workflow-init`, `rmt coord multirepo on|off` or by editing the config; locks held at the switch stay where they were taken until released.

### rmt autopilot

- `on`, `off`, `status`: per-session flag, keyed by `RMT_SESSION_ID`, `CLAUDE_CODE_SESSION_ID`, or `ANTIGRAVITY_CONVERSATION_ID`
- `gate`: print the current usage gate result

While on, the Claude Code Stop hook pauses at 5h usage >= `autopilot.pause5h` and wakes the session after the 5h reset, unless 7d usage is >= `autopilot.stop7d`.

Context checkpoints (Claude Code): `rmt statusline` records `context_window.used_percentage` per session. Once it reaches `autopilot.compactAt`, `usage-context` adds one context message asking the main session to write the STATUS handoff and commit at the next step boundary (once per compaction, never a deny). The `autopilot-compact` hook then steers the compaction summary and, after it, tells the session to re-read the handoff, `rmt goal status` and `rmt coord status` before continuing. Compaction happens in place; nothing runs `/clear`. To compact earlier than Claude Code's default, set the `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` env var or `autoCompactWindow` in `.claude/settings.json` (this applies to every session of the repo, not only autopilot). Antigravity gets only the AGENTS.md rule (handoff and commit at task boundaries, re-read the handoff after compaction); set `AGY_CLI_AUTO_COMPACT_OVERRIDE` (for example `60%`) in the shell profile to compact earlier.

Usage comes from the Claude subscription (OAuth) endpoint. When it cannot be read (API billing via `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, an `apiKeyHelper` in Claude settings, Bedrock, Vertex or Foundry, or no credentials), autopilot fails closed: `on` refuses to start, `gate` prints `stop`, and an active autopilot session has `Agent` launches denied with an instruction to hand off and run `rmt autopilot off`. `rmt doctor` names the API billing variable it finds. Readings are cached (`RMT_USAGE_CACHE`, default in the OS temp dir): one under 3 min old is reused without a request, and while the endpoint fails one under 15 min old is used. Only one process fetches at a time (a `<cache>.lock` file; others wait up to 2 s for its result). A `429` blocks every request until its `Retry-After` (300 s when missing), a 5xx, timeout or network error for 60 s. Each successful reading is appended to `rmt-usage-history.jsonl` next to the cache, trimmed to its newer half past 1 MB. With `rmt statusline` installed, readings come from Claude Code's status line data (subscribers) and refresh this cache, so the endpoint is called only when that is missing or older than 3 min.

The endpoint rate-limits bursts: in a test on 2026-11-26, four quick calls succeeded and every call after that got `429` with `Retry-After: 300` (a 5 min lockout), while one call per minute never did. Scripts of your own that check usage should call `rmt usage`, which goes through the cache, instead of the endpoint. A lockout or other temporary error slows work down instead of stopping it. Counted from the first failure: under 5 min the hooks advise launching only short tasks; from 5 to 15 min new `Agent` launches are denied; from 15 min an autopilot session is told to pause (finish, commit, STATUS handoff, end the turn) and the Stop hook wakes it once the endpoint answers again. Autopilot stays on, `rmt autopilot on` accepts a temporary lockout (it prints a note), the wake after the 5h reset waits out a lockout the same way, `rmt doctor` reports the lockout on its `usage` line, and `gate` prints the seconds until the lockout ends. Permanent failures (API billing, no token, 401 or 403) still stop autopilot as above.

### rmt goal

- `set "<text>" [--task <t>] [--check "<command>"]`: set the session goal, replacing any existing one
- `status`: print the goal, or `no goal`
- `done`: with a check, run it in the worktree the goal belongs to, also when you are in another checkout: the one `rmt start` created or `rmt goal set` ran in, else the only worktree whose branch matches `--task`. Without one (or after it was removed) it runs from the current repo root, and outside a repo in the current directory. When it runs elsewhere, it prints `running the check in <path>`. The check is killed with its child processes after `goal.checkTimeoutSeconds` (default 600). Exit 0 marks the goal done and prints the wrap-up steps: commit, a dated STATUS line, the handoff, then, when the goal's `--task` matches an unticked PLAN line, a step naming that line, then a ready-to-paste `rmt goal set ...` for the next unchecked PLAN.md task. On failure it prints `goal check failed (exit N): <check>`, then the check's last lines, and exits 1. Without a check it marks the goal done and prints the steps. The check runs in bash: on Windows, Git Bash (`CLAUDE_CODE_GIT_BASH_PATH`, else `C:\Program Files\Git\bin\bash.exe` or the `(x86)` path), falling back to `cmd.exe` only when none exists. A dirty tree does not block it; the steps start with the commit.
- `clear`: remove the goal

`rmt goal done` and `nextTask` use the unified `PLAN.md` subtask parser (`lib/plan.js`) to match and suggest leaf subtasks such as `M21.62-T1`. The goal is per session (same session id variables as autopilot) and lives in the autopilot directory as `<sid>.goal.json`. A hook on both hosts shows `Session goal: ...` on every prompt, tells the session to wrap up once the goal is done, and at session start without a goal nudges to set one. A request outside the goal gets a suggestion to start a new session, never a refusal. Autopilot (`gate` and the resume hook) treats a done goal as stop, so a finished session is not resumed. The printed `rmt goal set ...` line uses POSIX shell quoting (`'...'`); in PowerShell, adapt the quotes before pasting.

### rmt broadcast

Messages to every session in the repo. Also available via `/broadcast`; `/welcome` runs `welcome`.

- `byebye [minutes]`, `pause`, `resume`, `report`, `sync`, `say [--to <session>] <text>`: send
- `status [id] [--wait [s]]`: show acks
- `ack <id> "<note>"`: acknowledge
- `welcome`: after a byebye, print one start prompt per signed-off session
- `halted`: exit 0 if the latest byebye or pause is not followed by resume

A broadcast expires after 60 minutes, a byebye after its minutes plus 30. `status --wait` exits 2 at its deadline (the byebye minutes, else 300 s, or the seconds given); when a `byebye` reaches 0 pending sessions, `status --wait` fires any configured `onNotify` and (when all worktrees are clean and pushed) `onStop` hook with `RMT_STOP_REASON=byebye`.

Add `--all` to a send (for example `/broadcast --all byebye`) to reach every repo on this machine with multi-repo mode on; from a repo with the mode off it is refused. `status`, `--wait` and `welcome` then cover the sessions of all those repos.

### rmt land

Run from a task branch worktree (`--cleanup` works from any checkout).

- `pr` and `gitflow` modes: pushes the branch and runs `gh pr create --base <base> --fill` (or reports the existing PR). With `git.merge` set to `auto` it prints the reviewer and merge steps; it does not merge.
- `local` mode: prints the `git merge --no-ff` and worktree-remove steps; `--run` executes them, under the `land` lock when the coordination directory exists (waiting up to 300 seconds). It exits 1 without merging when the branch conflicts with the base, naming the files, and aborts a merge that fails for another reason. It never pushes.
- All modes, before pushing or merging: exit 1 when a commit on the branch adds a secret (`guard.secrets`); print `CONFLICTS:`, `BEHIND BASE:`, `TESTS SKIPPED:` and `FEWER TESTS:` when they apply. `pr` and `gitflow` modes fetch the base from `origin` first and compare with that. The conflict check needs git 2.38 and says so when it is skipped.
- `--cleanup`: also retires handoffs tagged with a merged branch that has no worktree left (same PR proof as `rmt status missed`). Removes worktrees and branches already merged into `git.base` — in `pr` and `gitflow` modes checking local strict git ancestry first, then one batched `gh pr list --state merged` (200 most recent merged PRs; the worktree's branch tip must equal the PR's head) for squash/remote merges. When that lookup is skipped (gh missing, failing or slow), it prints `GitHub check skipped (<reason>)` and removes only worktrees git proves merged. In `local` mode it uses strict git ancestry only (requiring real commits or cherry-picks in the branch reflog, skipping 0-commit and fast-forward-only branches). Also runs `git worktree prune` and removes empty or dead-pointer orphan directories under `git.worktreeDir` while preserving non-empty unregistered directories. For each merged branch it prints `PLAN TICK MISSING: ...` when the task's line in `state.plan` (read from `git.base` and `origin/<base>`, matched by the task id in the branch name such as `M21.62-T1` or `task-3`) is still unticked and has no `(merged ...; open: ...)` marker (see `rmt status missed`); the exit code stays 0. Subtask ids such as `T3d`, `T6b1` and `T25.2a` are matched, flat or nested under the parent. When the branch names only a parent that still has open subtasks it prints `PLAN OPEN: ...` instead (leave the parent unticked), and when it names a subtask with no line in the plan it prints `PLAN LINE MISSING: ...` (add the line or fix the id; the parent is not ticked for it). Local `--run` prints the same reminder after the merge.
- When the task has landed (`--cleanup` removing a merged worktree, local `--run`), it retires the handoffs of the landed branch into `state.archive` and adds a dated `<branch> landed: <summary>` line (the merged PR title, else the branch's last commit subject, cut to 120 characters; one `Landed: a (summary), b (summary)` line when one call lands several branches), and in the same write archives older untagged handoffs of sessions that are not live, committing `docs(status): retire landed handoffs` where committing is allowed; otherwise it prints how to close them with `rmt handoff --done`.
- With `git.merge` `auto`, when `.claude/agents/reviewer.md` exists on the branch but not on the base (the init PR is not merged yet), the printed reviewer step says to delegate the review to a general-purpose agent whose prompt is the body of that file.

### rmt init

`rmt init <answers.json> [--apply | --render <dir>]`: dry run or apply the scaffold described in [Setup](02-setup.md#run-workflow-init); `--render <dir>` writes the rendered template of each conflicting file into `<dir>` without touching the repo. The dry run and `--apply` also print `Duplicates of plugin pieces` when found. On a repo that already has `.remontoire.json` it prints `Already initialised`, lists missing template files and `Drift from current templates` (existing files that differ from the current templates; `--render` renders those), and `--apply` only creates the missing files; config keys it would write but the existing config lacks are listed too. Only real changes are reported. Used by `/workflow-init`.

### rmt upgrade

`rmt upgrade [--apply] [--test-command <cmd>]`: brings the remontoire files of a repo up to the current templates. It rebuilds the answers recorded by `rmt init` (`state.templates`), merges each template file three-way from the bundled template history, and lists inferred settings. Without `--apply` it prints the plan only. With `--apply` it creates a worktree and branch from `git.base`, writes the merged files and commits them; run `rmt land` from that worktree (`/rmt:upgrade` does this).

Exit codes: 0 done, or `Nothing to upgrade.`; 1 applied but some files are left with conflicts in the worktree; 2 the test command is ambiguous, rerun with `--test-command <cmd>` (`--apply` saves it as `goal.check`); 3 error, with a cleanup hint, or the repo's templates are from a newer plugin version. A missing `commit-msg` hook is installed in place and is not an upgrade by itself. Templates removed from remontoire before a repo's first upgrade are not reported; only files with a recorded hash are.

### rmt config

`rmt config [show | get <key> | set <key> <value> | unset <key>]` reads and edits `.remontoire.json` (`.claude/remontoire.json` when only that exists) from the repo root. Keys are dotted paths such as `usage.sessionUsd`.

- `show` (default): every key with its effective value and whether it comes from the `file` or the `default`
- `get <key>`: print the effective value as JSON
- `set <key> <value>`: the value is parsed as JSON, otherwise taken as a string (`rmt config set git.protected '["main","dev"]'`). It must match the type of the default; unknown keys are refused, except under the free-form `coord.locks.ttl`. `models.forceEffort` must be `""`, `low`, `medium` or `high`, `hosts` a comma list of host ids, `host` one of `both`, `claude`, `antigravity`
- `unset <key>`: remove it from the file (empty parent objects go too) and print the effective value

The file is rewritten with 2-space indentation. Bad usage or an invalid value exits 2, a directory outside a git repository exits 3. The file is tracked, so a change needs a commit.

### rmt statusline
`rmt statusline` reads Claude Code's status line JSON on stdin, records `cost.total_cost_usd` for the session and prints `rmt $<spend>/$<limit> est.` (in `pct` mode, `rmt $<spend> est.`, since that limit is not in dollars). `rmt statusline -- '<cmd>'` runs your existing status line command and prints its output instead, so the spend is still recorded. Pass the command as one single-quoted argument (as `rmt init` writes it) so its quoting, pipes and `&&` survive; several arguments are joined with spaces. On Windows the wrapped command runs under Git Bash, like Claude Code does (`CLAUDE_CODE_GIT_BASH_PATH`, else the default Git install path). With the status line installed, usage readings also come from Claude Code's status line data (`rate_limits`, claude.ai subscribers), so the endpoint is called only when that is missing or older than 3 min.

### rmt budget

`rmt budget [--json]` shows the session budget: mode, spend, limit and level. All numbers are estimates.

- `usd` mode applies under API billing (including `apiKeyHelper`): the spend is Claude Code's client-side list-price estimate, limited by `usage.sessionUsd` (default 5, `0` = off).
- `pct` mode applies otherwise: the share of the 5h window used since the session started (the baseline is recorded by `session-brief` at session start, Claude Code only, when `usage.sessionPct` > 0), limited by `usage.sessionPct` (default 0 = no budget). The percentage is account-wide, so other sessions count too.

Hooks warn at `usage.budgetWarnAt` (default 0.8) of the limit and deny new `Agent` launches at the limit with a wrap-up instruction; autopilot does not resume a session that has spent its budget. `rmt doctor` has a `budget` line.

### rmt agy

`rmt agy install`: copies the plugin's runtime files (`plugin.json`, `hooks.json`, `package.json`, `hooks/`, `lib/`, `bin/`, `skills/`, `assets/`) from the running `rmt` package root into `~/.gemini/config/plugins/rmt` as a real folder (staged and renamed atomically), replacing any existing symlink or directory junction without touching its target, and prints the installed version. Re-running refreshes the copy. Exit codes: `0` success, `1` install error, `2` usage.

### rmt report

`rmt report [--since <12h | 2d | date>]` shows what happened in this repo while you were away, 24 hours by default (`m`, `h` and `d` work, or a date such as `2026-12-20`). It only reads:

- STATUS line 1.
- Session events: autopilot pauses and wakes, `STALLED`, turns that ended on an API error, and the reasons `onNotify` ran for. They are stored per session in `<session>.events.jsonl` in the autopilot directory (OS temp dir), so clearing that directory loses them. Recorded on Claude Code; Antigravity records only the `onNotify` ones.
- Commits on all local and already fetched remote branches, without merges, newest 20.
- PLAN entries ticked since then, open entries, and open questions. With `state.private` the plan has no history, so only the open count is shown.
- 5-hour usage, when it can be read.

### rmt doctor

Prints `OK` or `FAIL` lines for: node version, git repo, config, base branch exists locally or on `origin`, usage readability (skipped when `claude` is not in the hosts), `gh` auth (`pr` and `gitflow` modes), coord dir writability, multi-repo mode (off, or on with the shared dir), `budget` (spend against the session limit; `FAIL` when a limit is set but the spend is unmeasured, for example no status line under API billing; skipped when `claude` is not in the hosts), `status file` (`FAIL` with the findings when `STATUS.md` is over the caps or off its canonical shape; run `rmt status tidy`), `AGENTS.md handoff text` (`FAIL` when AGENTS.md still has the old hand-edit STATUS rules; `rmt doctor --agents-text` prints the replacement, or run `/rmt:upgrade`), `templates` (the template version recorded by `rmt init`: `current`, a hint to run `/rmt:upgrade`, or a hint to update the plugin when the repo is newer; never fails), plugin version, plugin id (`FAIL` when Claude Code settings or `installed_plugins.json` still name the old `remontoire@` id or `remontoire:` commands; skipped when `claude` is not in the hosts), antigravity plugin (`FAIL` when `~/.gemini/config/plugins/rmt` is a symlink/junction or its version differs from `rmt`'s own; skipped when `antigravity` is not in `hosts` or the folder is absent), git hook (`FAIL` when the `commit-msg` hook is missing, or is another hook that does not call `rmt guard-commit`; also when our hook is outdated, or `rmt` is on PATH but `rmt --version` does not run, for example a dangling shim; run `rmt init` or reinstall), and `onNotify` / `onStop` (appended only when configured, showing the source). Exits 1 if any check fails.
