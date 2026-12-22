# 6. Hooks

Hooks are small scripts the host runs at fixed points in a session. They are how remontoire acts without you asking: it adds a brief when a session starts, refuses a commit on a protected branch, tells the session about usage, and delivers broadcast messages. This page lists each hook and explains what it does for you.

Three properties hold for every hook:

- They fail open. Any error, bad input or missing file makes the hook do nothing: exit 0 with no output on Claude Code, an "allow" or `{}` reply on Antigravity. A broken hook never blocks your work.
- Most are silent in a repo without a `.remontoire.json` (see [below](#a-repo-without-remontoirejson)).
- Only two things can be denied: a `git commit` on a protected branch (by the agent-side hook, or by the git hook), and an `Agent` launch (Claude Code, never a `SendMessage`) when usage, a lockout, the budget or `models.forceEffort` says no. Everything else adds context or wakes the session.

## What "session sees" means

A hook can print text. On Claude Code, text from `SessionStart` and `UserPromptSubmit` hooks is added to the conversation as context. `PreToolUse` hooks can add context to the tool call or deny it with a reason the model reads. `PostToolUse` hooks add context after a tool ran. On Antigravity, the same effect is a `systemMessage` injected into the session. A deny always carries a reason, and the model sees it and adjusts, so you rarely see the deny yourself.

Hooks that wake a session (`cache-keepalive`, `autopilot-resume`, `broadcast-inbox` on Claude Code) are registered on the `Stop` event as background hooks. They wait, and when it is time they exit with code 2 and write a message; Claude Code treats that as a new message to the idle session.

## Claude Code

Registered in `hooks/hooks.json` of the plugin. Hook commands run with `node`.

| Event | Matcher | Hooks (in order) |
|---|---|---|
| `PreToolUse` | `Bash\|PowerShell` | `guard-protected-commit` |
| `PreToolUse` | `Agent`, `SendMessage` | `usage-context` |
| `UserPromptSubmit` | | `usage-context`, `cache-keepalive`, `autopilot-resume`, `broadcast-inbox`, `session-goal` |
| `Stop` | | `cache-keepalive`, `autopilot-resume`, `broadcast-inbox` (background, can wake the session), `stop-notify` (synchronous) |
| `StopFailure` | | `stop-notify` |
| `SessionStart` | | `broadcast-inbox`, `session-brief`, `session-goal`, `autopilot-compact` |
| `SessionEnd` | | `session-end` |
| `PreCompact` | | `autopilot-compact` |
| `PostToolUse` | | `broadcast-inbox` |

### guard-protected-commit

Fires before every Bash or PowerShell tool call that contains a `git commit`. It looks at the current branch (honoring `git -C <dir>`). If the branch is listed in `git.protected`, it lists the staged files and denies if any is not allowed. A commit with `-a` or `--all` is denied while tracked files have unstaged changes, because in a shared checkout they may be another session's edits in progress; the agent is told to stage its own files with `git add <path>`.

The same hook denies `python -` (a python interpreter reading its script from stdin, as in `python - <<EOF`, also when it is run through a variable such as `$PY -` or with options such as `python -I -`; any variable followed by a bare `-` is denied, and `$(a; b) x -` is not caught), in any repo; the agent is told to write the script to a file and run that.

A file is allowed when it matches a glob in `git.allowOnProtected`. In a commit whose message contains `chore(release)`, files matching `git.releaseFiles` are allowed too. The session sees something like:

```
Task work is not committed on main (protected in .remontoire.json). Disallowed files: src/app.js.
Use a worktree under worktrees/main and land it with rmt land.
```

A merge in progress (a `MERGE_HEAD` exists) is always allowed, so resolving a merge on `main` is not blocked. The agent-side hook only reads the command text, while the git `commit-msg` hook enforces the same rule in your own terminal (see [The git commit-msg hook](#the-git-commit-msg-hook)).

`/workflow-init` sets `git.protected` to your base branch and, in `local` mode or when you answer yes to docs-only commits, allows docs and config files on it. See [07-configuration.md](07-configuration.md#git).

### usage-context

Fires before an `Agent` (subagent) launch, before a `SendMessage`, and on every prompt. The `web-fetch` agent is skipped. What it does, in order:

1. If `models.forceEffort` (or `RMT_FORCE_EFFORT`) is set, denies the launch unless it passes the model for that tier, and tells the session which model to pass.
2. Reads usage ([05-usage-and-autopilot.md](05-usage-and-autopilot.md)) and adds `Session usage 5h: ...`, plus the usage rules text when a config exists.
3. Applies the lockout ladder, the session budget warning or stop, and the context checkpoint message.
4. Denies the launch if 5-hour usage is at or above `usage.denyAgentAt` (or `autopilot.pause5h` while autopilot is on), if a lockout has lasted over 5 minutes, if the budget is spent, or if autopilot is on and usage is permanently unreadable.

On a prompt the same text is only added, never denied. A prompt that carries a `<task-notification>` or `Subagent hand-back` (a worker reporting back), any prompt while autopilot is on, and a prompt in a session with a pause record get the full text every time. Any other prompt gets only the usage line, and only the first time 5-hour usage reaches each of `usage.contextAt[1]`, `usage.contextAt[2]` and `usage.wrapUpAt` (80, 90 and 95 by default) in the current 5-hour window; below the first it stays silent. The thresholds already shown are kept in `<session>.usage-shown` in the autopilot directory.

`SendMessage` to a subagent can resume a finished worker, which costs as much as a launch, so it gets the same text. The hook cannot tell a finished worker from a running one, and a correction or stop message to a running worker must always get through, so a `SendMessage` is never denied: what would deny an `Agent` launch is only added as context, and `models.forceEffort` is not checked. A `SendMessage` to another session (`to` starting with `local_`) starts no worker here and gets nothing.

### cache-keepalive

On `Stop`, if background tasks or session crons are still pending (excluding live-update artifact monitors), waits `keepalive.seconds` (default 3300) and then wakes the idle session with the pending list (suggesting `TaskStop` for unneeded ones) and a request for a one-line reply, so the prompt cache stays warm. At most `keepalive.maxWakes` wakes in a row (default 3, `0` = no pending-work wakes); a prompt of yours resets the count. With `keepalive.idleWakes` above 0 (default 0) it also wakes a session with nothing pending, at most that many times in a row, with a separate counter that your prompts reset; an expired cache makes the next prompt rewrite the whole context, so a few short wakes are cheaper if you return in time, while after a long break a fresh session from a handoff is often cheaper (see [Why the prompt cache matters](05-usage-and-autopilot.md#why-the-prompt-cache-matters)). Under API billing it does not wake unless the interval is set explicitly (`KEEPALIVE_SECONDS` or `keepalive.seconds` in the config file), because the cache TTL there is 5 minutes. The latest Stop payload is saved as `last` in `claude-keepalive/<session>.json` under the OS temp dir. Runs without a config too (except under API billing unless `KEEPALIVE_SECONDS` is set). See [05-usage-and-autopilot.md](05-usage-and-autopilot.md#cache-keepalive).

### autopilot-resume

Only when autopilot is on in the main session. On `Stop`, if 5-hour usage is at or above the pause threshold, sleeps until the 5-hour reset and wakes the session to continue. It does not wake a session whose weekly limit is hit, whose budget is spent, or whose goal is done. On `UserPromptSubmit` it clears a "paused by lockout" marker when you type a real prompt. Subagents are ignored.

### broadcast-inbox

Delivers messages sent with `rmt broadcast` or `/broadcast` ([04-coordination.md](04-coordination.md)).

- `SessionStart`: records the newest message as already seen, so a new session is not told to act on an old `byebye`.
- `UserPromptSubmit` and `PostToolUse`: delivers any unseen message to the main session, as prompt text or tool context.
- `UserPromptSubmit` and `PostToolUse` also refresh the session's entry on the coordination board, at most once a minute.
- `Stop`: polls every 5 seconds (`BROADCAST_POLL_SECONDS`) while the session is idle, and wakes it when a message arrives. Not in `claude -p`, which would not exit while the hook waits.
- Subagents get their own seen-state and receive only `byebye`, `pause` and `say`, told to stop at the next safe point and report.

Messages expire: `byebye` after its minutes plus 30, everything else after 60 minutes.

### session-brief

On `SessionStart`, in the main session only, prints a brief taken from the main checkout: STATUS.md line 1, the models per tier (and an override warning if `forceEffort` is set), up to four recent `HANDOFF` lines, the coordination board, the lock names, the last broadcast if it is recent, and, in `pr` and `gitflow` modes, merged PRs whose worktrees can be cleaned with `rmt land --cleanup`. That merged-PR check makes one `gh pr list` call limited to 4 seconds; if it is slow, offline or fails, the rest of the brief is still printed with one `Merged-worktree check skipped (<reason>)` line. It also adds one `Missed work: ...` line with the count of unticked PLAN items with merged work and of branches idle for `git.idleBranchDays` days or more, only when a count is above zero (see `rmt status missed` in the [reference](09-reference.md#rmt-status)). For that count the lookup also runs when no worktree needs it, if `origin` exists and the plan has an open box or a branch is idle; the brief still makes at most one `gh` call. If no worktree needed the lookup and it times out, the line `Missed-work check skipped (<reason>); run rmt status missed to check` is printed instead of the PLAN count; if `gh` is missing or fails there, the PLAN count is left out without a line, and `rmt status missed` gives the reason. In `local` mode only the idle count is shown. Before reading the board it runs `rmt coord prune` and adds a `Pruned from coord board ...` line naming the sessions and locks it removed (see [04-coordination.md](04-coordination.md#stale-sessions)). With `usage.sessionPct` set it also records the session's pct-budget baseline, waiting at most 3 seconds for usage. If STATUS.md does not exist, it prints nothing.

### session-end

On `SessionEnd`, in the main session only, reads the name this session pinned with `rmt coord hello` (by session id) and runs `rmt coord bye` as that name, which drops its board entry, locks and queue tickets. It does nothing without a pin (it never falls back to the branch name, which another session may share) and nothing when the session ends through `/clear` or `/resume`. It prints nothing. Crashed sessions are left to the `prune` that `session-brief` runs.

### session-goal

On `SessionStart` and `UserPromptSubmit`, prints the session goal. With a goal: `Session goal: ... Stay on it; for unrelated requests, suggest a new session.` With a finished goal: a wrap-up instruction. With no goal, only at session start: a nudge to run `rmt goal set`. It never refuses a request. See [03-daily-workflow.md](03-daily-workflow.md).

### autopilot-compact

Only for the main session with autopilot on. On `PreCompact`, prints instructions for the compaction summary (keep the latest handoff, plan step, running workers, goal, last commit). On `SessionStart` after a compaction, prints a reload prompt with STATUS line 1 and the latest handoff, and clears the checkpoint marker so the next context fill can trigger a new checkpoint.

### stop-notify

Synchronous `Stop` hook for the main session (subagents are ignored). When local `onNotify` or `onStop` commands are configured (env, `.remontoire.local.json`, or `~/.remontoire/config.json`) and a stop reason (`goal`, `budget`, `weekly`, `blocked`, or `all_done`; `byebye` fires from `rmt broadcast status --wait` instead) matches, runs `onNotify` once per token and runs `onStop` once per token only when all 4 safety gates hold (no subagents, no pending background tasks/crons, last live session, and every worktree clean and pushed). See [05-usage-and-autopilot.md](05-usage-and-autopilot.md#unattended-notifications-and-stop-hooks-onnotify--onstop).

On `StopFailure` (a turn that ended on an API error, Claude Code only) it records the error for `rmt report` and runs `onNotify` with the reason `error`. It never runs `onStop` there.

## Antigravity

Registered in the root `hooks.json` of the plugin; each command passes `--antigravity` so the hook reads and writes Antigravity's JSON shapes. Antigravity has fewer events, and only a subset of the hooks apply.

| Event | Matcher | Hooks |
|---|---|---|
| `PreToolUse` | `run_command` | `guard-protected-commit` |
| `PreToolUse` | `invoke_subagent` | `effort-override` |
| `SessionStart` | | `broadcast-inbox`, `session-brief`, `session-goal` |
| `PreInvocation` | | `broadcast-inbox`, `session-goal` |
| `Stop` | | `broadcast-inbox`, `stop-notify` |

- `guard-protected-commit` works as on Claude Code. A denial is `{"decision":"deny","reason":...}`; anything else is `{"decision":"allow"}`.
- `effort-override` does not deny. When `models.forceEffort` (or `RMT_FORCE_EFFORT`) is set, it rewrites the `Model` argument of a subagent launch to the Antigravity model for that tier (`models.antigravity.*`), so the session cannot pick a different one.
- `session-brief` and `session-goal` print the same text as on Claude Code, injected as a system message. The brief does not record a pct-budget baseline. On `PreInvocation`, `session-goal` injects only on the first model call of a turn (`invocationNum === 0`).
- `broadcast-inbox` delivers messages at `PreInvocation` (before each model call). At `Stop` it runs synchronously: if a message is waiting, it answers `continue` with the message as the reason, so the session does not end. It does not poll for later arrivals, so an idle Antigravity session gets a message at its next invocation, not before.
- `stop-notify` runs on `Stop` synchronously as well: it checks `input.fullyIdle !== false` for background-work gating and triggers local `onNotify` / `onStop` on `goal`, `blocked`, and `all_done` (skipping Claude-only `budget` and `weekly`).

There is no usage, autopilot, keepalive or compaction hook on Antigravity. Those features are Claude Code only; Antigravity gets an AGENTS.md rule instead for handoff and compaction (see [05-usage-and-autopilot.md](05-usage-and-autopilot.md#context-checkpoints-and-compaction)).

## Codex, Cursor and Copilot CLI (experimental)

These harnesses get only part of the hook set.

| Harness | Registered in | Hooks |
|---|---|---|
| Codex | `hooks/hooks-codex.json` | `SessionStart`: `session-brief`, `session-goal` |
| Cursor | `hooks/hooks-cursor.json` | `sessionStart`: `session-brief`, `session-goal` |
| Copilot CLI | `hooks/hooks.json` (the Claude file, through `.plugin/plugin.json`) | `guard-protected-commit`, `session-brief`, `session-goal`; the Claude-only hooks and broadcast delivery do nothing there |

Each adapter in `hooks/_io.js` reads that harness's input and writes its output shape. `session-brief` prints the brief without the `Models:` and override lines, since these harnesses have no model table, and `session-goal` shows the goal at session start. Codex needs a one-time trust of the hooks in `/hooks`. Everything else on the Claude Code and Antigravity tables above (agent-side guard on Codex and Cursor, broadcast delivery, effort override, usage, autopilot, keepalive, budget) is absent here. These three harnesses are experimental (built from documentation, not run against the real thing); Codex `${PLUGIN_ROOT}` under Windows PowerShell and Copilot on Windows are unverified.

## The git commit-msg hook

The agent-side guard only sees commands the agent runs, and only on harnesses with a hook for it. The git `commit-msg` hook covers every harness, and commits you type yourself. `rmt init --apply` installs it (in the repo's hooks directory, honoring `core.hooksPath` and worktrees); it runs `rmt guard-commit --msg-file "$1"`, with the same rule as `guard-protected-commit`: allowed while a merge is in progress, otherwise every staged path must match `git.allowOnProtected` (or `git.releaseFiles` when the message contains `chore(release)`). There is no environment variable to bypass it. It is a `commit-msg` hook, not `pre-commit`, because only `commit-msg` sees the message.

- On every branch, it also refuses a commit that adds a key with a known format (`guard.secrets`, on by default; see [07-configuration.md](07-configuration.md#guard)). A merge in progress is not scanned; `rmt land` scans the whole branch.
- It never overwrites a hook that is already there. `rmt init` prints the line to add to your own hook: `rmt guard-commit --msg-file "$1"; [ $? -ne 2 ] || exit 1`.
- It fails open: the installed script exits 0 when `rmt` is not on the PATH, and `rmt guard-commit` exits 0 on any error.
- `rmt doctor` has a `git hook` check ([08-troubleshooting.md](08-troubleshooting.md#git-hook)).

## Duplicate hooks

The plugin registers its hooks itself. If a repo's own `.claude/settings.json` also lists one of the same scripts (for example from an earlier copy of the scripts into the repo), that hook runs twice per event: its context text appears twice and a deny is issued twice. `rmt init` detects these entries (a hook command naming a plugin hook script, or a `guard-*-commit.js`), prints them under `Duplicates of plugin pieces` together with repo copies of `/broadcast` and `/welcome` (`.claude/commands/broadcast.md`, `.claude/commands/welcome.md`), and `/workflow-init` offers to remove each one ([02-setup.md](02-setup.md#duplicates)). The check is skipped when `claude` is not in `hosts`.

## A repo without .remontoire.json

The config file is how a repo opts in. Without it (or with a file that is not valid JSON, which counts as missing):

| Hook | Behavior |
|---|---|
| `guard-protected-commit` | Allows everything |
| `session-brief` | Does nothing |
| `session-goal` | Does nothing |
| `broadcast-inbox` | Does nothing |
| `autopilot-resume`, `autopilot-compact` | Do nothing |
| `effort-override` | Does nothing |
| `stop-notify` | Does nothing |
| `session-end` | Still says `bye` for a session that pinned its name with `rmt coord hello` |
| `usage-context` | Still adds the plain `Session usage 5h: ...` line on `Agent` launches and `SendMessage`, and on prompts as described above. No rules text, no `forceEffort`, no budget, no lockout ladder, no checkpoint, no denies from thresholds. If usage cannot be read, it stays silent. |
| `cache-keepalive` | Still runs, with the default interval (quiet under API billing unless `KEEPALIVE_SECONDS` is set) |

So installing the plugin does not change how other repos behave, apart from the usage line and the keepalive. To opt a repo in, run `/workflow-init` ([02-setup.md](02-setup.md)).

One related point: the config is read from the checkout the session is running in. A worktree reads the copy of `.remontoire.json` committed on its branch, so a config that was never committed will not be seen from a task worktree.
