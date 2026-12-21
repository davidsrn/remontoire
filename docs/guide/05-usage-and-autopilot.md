# 5. Usage limits, session budget and autopilot

This page explains how remontoire knows how much of your Claude plan a session has used, what it does about it, and how autopilot lets a long run survive the 5-hour limit. The command syntax is in the [command reference](09-reference.md#rmt-autopilot); this page covers the behavior behind it.

Everything here applies to Claude Code on a claude.ai subscription. Antigravity gets no usage hooks and no autopilot hooks (see [06-hooks.md](06-hooks.md)). Under API billing, usage limits do not apply and autopilot refuses to start (see [Fail-closed on API billing](#fail-closed-on-api-billing)).

## Why the prompt cache matters

Every turn sends the whole conversation to the model again. Claude Code keeps that context in a prompt cache, and on a subscription the cache lives for about an hour after the last turn. What a turn costs depends on whether the cache is still warm:

- Warm cache: the context is read from the cache at about 0.1x the normal input price.
- Expired cache: the whole context is written to the cache again, at about 2x the normal input price.

So the first prompt after an hour away costs about 20 times what the same prompt would have cost a minute earlier. With a 150k-token context, a warm turn counts like about 15k input tokens and a cold one like about 300k. On a subscription you do not see this as money but as usage: one cold turn on a large context can take a visible bite out of your 5-hour window.

Several features exist because of this:

- [Cache keepalive](#cache-keepalive) wakes an idle session shortly before the hour is up. Each wake is one warm turn with a one-line reply, a small fraction of one cold turn.
- [Autopilot](#autopilot) pauses before the 5-hour limit. A pause usually outlasts the cache, so the resume pays one cold turn; writing the handoff and [compacting early](#context-checkpoints-and-compaction) keep the context that gets rewritten small.
- After a long break with a very large context, a fresh session started from the handoff is often cheaper than paying to rewrite or keep warm everything the old session carries.

Under API billing, Claude Code uses a 5-minute cache, so none of this applies: keeping a cache warm for 55 minutes would cost more than it saves, and the keepalive does not arm there.

## Where usage readings come from

There are two sources, and both feed the same cache.

1. The OAuth usage endpoint, `https://api.anthropic.com/api/oauth/usage`. remontoire reads your Claude Code login token from `~/.claude/.credentials.json`. On macOS, when that file is missing, it asks the Keychain instead (see [08-troubleshooting.md](08-troubleshooting.md#macos-keychain-prompt)). The endpoint returns the 5-hour and 7-day utilization and the time each window resets.
2. The status line. Claude Code passes `rate_limits` to the status line command on every refresh. When you use `rmt statusline` as the status line (or wrap your own with it), it writes that reading straight into the cache. With the status line installed, the endpoint is called only when the status line data is missing or older than 3 minutes.

Install the status line. It is the difference between a usage check that rarely touches the network and one that polls an endpoint that rate-limits bursts. Setup is in [02-setup.md](02-setup.md); the command is described in the [command reference](09-reference.md#rmt-statusline).

Check what remontoire sees at any time:

```
rmt usage
```

```
5h: 62% (resets 11-27 16:00)
7d: 34% (resets 12-02 09:00)
```

`rmt usage --json` prints the raw JSON. If you write your own scripts that need usage, call `rmt usage` rather than the endpoint. It goes through the cache.

## The cache and its timings

The cache is one JSON file, `rmt-usage-cache.json` in the OS temp directory (override with `RMT_USAGE_CACHE`). Every hook and CLI call shares it.

| Situation | Behavior |
|---|---|
| Reading under 3 minutes old, no failure recorded | Used as is, no request |
| Reading older than 3 minutes | One process refreshes it; others wait up to 2 seconds for its result |
| Endpoint failing, reading under 15 minutes old | The old reading is still used (marked stale) |
| Endpoint failing, reading 15 minutes or older | No usable reading |
| Request takes longer than 10 seconds | Counts as a failure |

The "one process fetches at a time" part is a `<cache>.lock` file. A lock older than 15 seconds is treated as abandoned and taken over. This matters because several sessions and many hook invocations can ask for usage at the same moment.

Each successful reading is also appended to `rmt-usage-history.jsonl` next to the cache. When it passes 1 MB, the older half is dropped. It is a plain log you can read to see how fast your windows fill.

`rmt usage` and the status line also use it for a forecast: `full about 14:20 at this pace` (`5h full ~14:20` in the status line). It compares the current reading with the oldest one of the last 30 minutes in the same window, and is shown only when those are at least 10 minutes apart and the window would fill before it resets. It is information only: no hook pauses or denies anything because of it.

## Rate-limit lockouts and the slow-down ladder

The usage endpoint rate-limits bursts. In a test on 2026-11-26, four quick calls worked and every call after that returned `429` with `Retry-After: 300`, while one call per minute never failed. remontoire handles this in two layers.

First, a failure blocks further requests for a while:

| Failure | Blocked for |
|---|---|
| `429` | Its `Retry-After` value, or 5 minutes if the header is missing |
| 5xx, timeout, network error, unreadable response | 60 seconds |

During the block, nothing calls the endpoint. Callers get the cached reading if it is under 15 minutes old.

Second, a temporary failure slows your session down instead of stopping it. The clock starts at the first failure, and the hooks react to how long it has lasted:

| Time since first failure | What the session is told |
|---|---|
| Under 5 minutes | Let dispatched subagents finish, launch only short (about 5 minute) tasks. Advice only. |
| 5 to 15 minutes | New `Agent` launches are denied. Running subagents finish. |
| 15 minutes or more, autopilot on | The session is told to pause: launch nothing new, let workers finish, commit, write the STATUS handoff, end the turn. A hook wakes it when the endpoint answers again. |
| 15 minutes or more, autopilot off | Same as the 5 to 15 minute step: launches denied. |

Autopilot stays on through all of this. When the endpoint answers again, the wake hook checks the reading and either resumes at once or waits for the 5-hour reset (below). The slow-down only applies in a repo with a `.remontoire.json`.

A temporary lockout is different from a permanent failure. API billing, a missing login token, and a `401` or `403` are permanent. They are not retried on a timer, and autopilot stops (below). `rmt doctor` tells the two apart on its `usage` line.

## Usage thresholds and what each does

All of these are in `.remontoire.json` ([07-configuration.md](07-configuration.md)). Percentages are 5-hour window utilization unless noted.

| Setting | Default | Effect |
|---|---|---|
| `usage.contextAt` | `[50, 80, 90]` | The second and third values are quoted in the usage text the session sees: above the second, hand off only short tasks; at or above the third, launch nothing new. With autopilot off, usage above the second value and below `usage.wrapUpAt` also adds a line telling the session to suggest a new session now (commit and push in-flight branches, STATUS handoff, continuation prompt). The second and third values, with `usage.wrapUpAt`, are also the points where a plain chat prompt gets the usage line once per 5-hour window. Nothing else is triggered. |
| `usage.denyAgentAt` | `90` | Autopilot off: `Agent` launches are denied at or above this percentage. |
| `usage.wrapUpAt` | `95` | Quoted as the "wrap up" level (commit, STATUS handoff, continuation prompt). Text only. |
| `autopilot.pause5h` | `80` | Autopilot on: replaces `denyAgentAt`. Launches are denied at or above it, the session is told to pause, and the Stop hook waits for the reset. |
| `autopilot.stop7d` | `90` | Weekly usage at or above this: autopilot does not resume. See [Weekly stop](#weekly-stop). |
| `autopilot.padSeconds` | `120` | Extra seconds waited after the 5-hour reset before waking the session. |

Every one of these takes any number. `100` means run to the limit.

What the session sees: on every `Agent` launch and `SendMessage`, and on prompts that carry a subagent hand-back, the `usage-context` hook adds a line like `Session usage 5h: 62% (resets 11-27 16:00).` plus the rules text. Past a deny threshold, an `Agent` launch is refused with that text as the reason; a `SendMessage` only gets the text, because the hook cannot tell a finished worker from a running one. Plain chat prompts get the line once each time 5-hour usage reaches `usage.contextAt[1]`, `usage.contextAt[2]` and `usage.wrapUpAt` (80, 90 and 95 by default) within a 5-hour window, and nothing below the first.

## Session budget

Separate from the account limits, you can cap what one session spends. The cap is an estimate, and it has two modes chosen automatically:

- `usd` mode applies under API billing (including an `apiKeyHelper`). Spend is Claude Code's own client-side estimate at list prices, taken from the status line. Limit: `usage.sessionUsd`, default `5`, `0` turns it off.
- `pct` mode applies on a subscription. Spend is how many points of the 5-hour window have been used since the session started, carried across window resets. Limit: `usage.sessionPct`, default `0`, which means no budget.

The pct number is account-wide, so a second session running in parallel also moves it. Treat it as a rough guard, not an accounting tool.

Check it:

```
rmt budget
```

```
budget: pct 7.5 pts/10 pts (75%) ok
Estimates: 5h percentage is account-wide: parallel sessions share it
```

Levels:

- `ok`: below `usage.budgetWarnAt` (default `0.8`) of the limit.
- `warn`: the session is told to finish the current task and launch only short tasks.
- `spent`: new `Agent` launches are denied with a wrap-up instruction (commit, STATUS handoff, `rmt autopilot off`, end). Autopilot will not resume a session whose budget is spent.
- `unmeasured`: a limit is set but no spend is known. In `usd` mode that nearly always means the status line is not installed. `rmt doctor` fails on this.

### rmt statusline set and wrap

The usd budget and the status-line usage readings both need `rmt statusline` as your Claude Code status line. Two ways to install it, both written to `.claude/settings.json` by `/workflow-init`:

- `set`: the status line is `rmt statusline`. It prints something like `rmt $0.42/$5.00 est.` (in pct mode, `rmt $0.42 est.`, since that limit is not in dollars).
- `wrap`: you already have a status line command. The wrapped form runs it and shows its output, while still recording the numbers:

```
rmt statusline -- '<your existing command>'
```

Pass the original command as one single-quoted argument so its pipes, quotes and `&&` survive. If the wrapped command fails or takes longer than 5 seconds, `rmt` prints its own line instead. An existing project `statusLine` is never overwritten; `/workflow-init` prints the wrap command for you to apply by hand. If `rmt` is not found when the status line runs, see [08-troubleshooting.md](08-troubleshooting.md#rmt-not-found-from-the-status-line).

## Autopilot

Autopilot is for runs where you tell the session to work through a plan unattended. It does not make the session work harder. It handles one problem: when the 5-hour limit gets close, the session stops cleanly and picks the work up again after the reset.

```
rmt autopilot on
rmt autopilot status
rmt autopilot off
rmt autopilot gate
```

- `on` sets a flag for this session only, keyed by its session id. It refuses if usage cannot be read (below), and prints a note and proceeds if the endpoint is only temporarily failing.
- `off` removes the flag.
- `status` prints the flag and the active limits, for example `autopilot on (pause at 5h >= 80%, no resume at 7d >= 90%)`, then three lines: `pause:` (kind and end time, or `none`), `next wake:` (the scheduled wake time, or `none`) and `last wake:` (when the last wake fired, or `none`).
- `gate` prints what the pacing logic would do right now: `0` (go ahead), a number of seconds to wait, or `stop`. It prints `stop` when the weekly limit is hit, the session budget is spent, the session goal is done, or usage is unreadable. During a lockout it prints the seconds until the lockout ends.

Setting `AUTOPILOT=1` in the environment forces autopilot on for every session that sees it.

In a repo set up by `/workflow-init`, AGENTS.md tells the session to run `rmt autopilot on` when you ask it to work through the plan unattended, and `off` when the plan is done or you take over.

### Pause and resume around the 5-hour reset

While autopilot is on, with 5-hour usage at or above `autopilot.pause5h`:

1. The next `Agent` launch is denied, and the session is told to pause: launch nothing new, let running workers finish, commit, write the STATUS handoff, send you a push notification saying when it will resume, and end the turn.
2. When the turn ends, the `autopilot-resume` Stop hook sees that usage is at or above the pause threshold, reads the reset time, and sleeps until the reset plus `padSeconds`.
3. At that point it reads usage again. If the weekly limit is not hit, the budget is not spent and the goal is not done, it wakes the session with a message telling it to check `git status` and running workers, re-read STATUS.md and PLAN.md, and continue from the handoff.

Two details worth knowing. The Stop hook only waits when usage is already at or above the threshold at the moment the turn ends. If you are at 60% and the session simply finishes, nothing is scheduled; autopilot does not keep an idle session running. And if you type a prompt while a wake is pending, the pending wake is cancelled, since you are driving again. A new one is scheduled at the next Stop.

The pause is also stored per session. While autopilot is on, every prompt you type gets the `Session usage 5h` line, and once the stored reset time has passed the next hook run tells the session whether the pause is over (usage back under the threshold), still holds, or has expired with usage unreadable, in which case it must run `rmt usage` before obeying the old pause text. This covers a wake that never arrived. The wake is logged in `<session>.wake` next to the flag, and `rmt autopilot status` shows it.

The Stop hook has a 5.5 hour timeout, which covers the longest possible wait for a 5-hour window.

### When a run makes no progress

A stuck session would otherwise be woken every 5 hours and spend usage on nothing. At each wake after a reset, remontoire compares the repo with how it was at the previous wake:

1. Nothing changed once: the session is still woken, and the wake message tells it to write down what blocks it.
2. Nothing changed twice in a row: it is not woken. `onNotify` runs with the reason `stalled`, and [`rmt report`](09-reference.md#rmt-report) shows it. Autopilot stays on; your next prompt starts the count again.

A change is any committed, uncommitted or untracked file in any worktree, or `PLAN.md`. `STATUS.md` and its archive do not count, because every pause writes a handoff there. Background tasks still running when the turn ended count as progress. Work that leaves no trace in the repo, such as two whole windows of only reading, is seen as no progress. Another session changing the same repo counts as progress for both.

### Claude Code's own limit wait

Since version 2.1.234, Claude Code itself waits when a usage limit stops it mid-task and continues after the reset ([Claude Code docs](https://code.claude.com/docs/en/interactive-mode.md)). It is on by default in interactive sessions with a claude.ai subscription (`autoContinueAtUsageLimit`), stops after three continuations in a row, and does not start by itself in Remote Control and agent team teammate sessions, or when the reset is more than 24 hours away.

It acts once the limit is hit. Autopilot acts before that: it pauses at `autopilot.pause5h` with a handoff written and work committed, and also stops for the weekly limit, the session budget and a finished goal. You can leave both on: when autopilot pauses in time, the limit is never reached and the built-in wait does not start. The one overlap is work that runs past the pause threshold up to the limit itself.

### Turns that end on an API error

When an API error ends a turn, Claude Code runs the `StopFailure` hooks instead of `Stop`, so autopilot schedules no wake and the session stays idle. remontoire records the error for `rmt report` and runs `onNotify` with the reason `error`, so you find out. It cannot restart the session: Claude Code ignores what this hook returns.

### Weekly stop

At 7-day usage at or above `autopilot.stop7d`, nothing resumes. The session is told to let workers finish, commit, write the handoff, run `rmt autopilot off`, notify you that autopilot stopped at the weekly limit, and end. `gate` prints `stop`. After the weekly window resets, start a session and turn autopilot on again.

### Fail-closed on API billing

Autopilot paces itself from subscription usage. If that cannot be read, it cannot pace, so it stops rather than guessing:

- `rmt autopilot on` refuses and prints why.
- `gate` prints `stop`.
- With autopilot already on, every `Agent` launch is denied with an instruction to hand off and run `rmt autopilot off`.

Unreadable here means permanent: `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX` or `CLAUDE_CODE_USE_FOUNDRY` set, an `apiKeyHelper` in your Claude settings (user, project or project-local), or no login token. `rmt doctor` names the variable it found. The session budget in `usd` mode still works under API billing; it does not need usage readings.

### Scenario: an autopilot session hits the 5-hour limit

You start a session at 13:05 and tell it to work through PLAN.md unattended. Defaults apply: `pause5h` 80, `stop7d` 90, `padSeconds` 120. The 5-hour window resets at 16:00.

```mermaid
sequenceDiagram
    participant S as Session
    participant H as Hooks
    Note over S,H: 13:05
    S->>H: rmt autopilot on
    H-->>S: autopilot on (pause at 5h >= 80%, no resume at 7d >= 90%)
    Note over S: 13:05 Goal set from the first task. Work begins, workers are dispatched.
    S->>H: 14:20 Agent launch
    H-->>S: "Session usage 5h: 58%". Normal.
    S->>H: 15:10 Agent launch
    H-->>S: "Session usage 5h: 76%". Normal.
    S->>H: 15:35 Agent launch
    H--xS: usage is 81%. The launch is denied: pause.
```

At 15:35 the session sees the deny reason. It lets the two running workers finish, commits, writes a STATUS handoff, sends you a notification that it paused until 16:00, and ends the turn.

```mermaid
sequenceDiagram
    participant S as Session
    participant H as Stop hook
    S->>H: 15:41 Turn ends
    Note over H: Reads 5h at 82%, reset at 16:00.<br/>Schedules a wake for 16:02 (reset plus 120 seconds).
    Note over H: 16:02 Reads usage again: 5h 3%, 7d 41%,<br/>budget ok, goal not done.
    H->>S: "The 5h usage window has reset. Continue the plan unattended..."
    Note over S: 16:02 Re-reads STATUS.md and PLAN.md, checks git status,<br/>and continues from the handoff.
```

Variations:

- At 16:02 the weekly usage reads 91%. The hook does nothing. The session stays ended, and you find the notification it sent at 15:35 and the handoff in STATUS.md.
- At 16:02 the endpoint is rate-limited. The hook cannot read usage, so it waits out the lockout and resumes once the endpoint answers (within its 5.5 hour limit).
- You come back at 15:50 and type a prompt. The scheduled wake is cancelled, you drive the session, and the next Stop schedules a fresh one if usage is still at or above 80%.

## Context checkpoints and compaction

Long autopilot runs fill the context window, and Claude Code compacts it automatically. remontoire makes sure the handoff is on disk before that happens. This applies to Claude Code, main session, autopilot on.

1. `rmt statusline` records the context-used percentage for the session each time the status line refreshes.
2. Once it reaches `autopilot.compactAt` (default `60`, `0` turns it off), the next hook run adds one message asking the session to write the STATUS handoff and commit at the next step boundary. It fires once per compaction cycle and never denies anything. The recorded value must be under 10 minutes old.
3. When compaction runs, the `autopilot-compact` hook steers the summary to keep the latest handoff line, current plan step, running workers, the goal and its check, standing instructions and the last commit.
4. Right after compaction, the same hook tells the session to re-read the handoff, run `rmt goal status` and `rmt coord status`, check running workers, and continue. It includes STATUS line 1 and the latest handoff line.

Compaction happens in place. Nothing runs `/clear`.

To make compaction happen earlier than Claude Code's default, set the `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` environment variable or `autoCompactWindow` in `.claude/settings.json`. That applies to every session in the repo, not just autopilot ones. Antigravity gets only an AGENTS.md rule (hand off and commit at task boundaries, re-read the handoff after compaction); set `AGY_CLI_AUTO_COMPACT_OVERRIDE` in your shell profile to compact earlier there.

## How the session goal interacts

The session goal ([03-daily-workflow.md](03-daily-workflow.md); reference in the [command reference](09-reference.md#rmt-goal)) is the one thing the session is working on. For autopilot it matters in one way: once `rmt goal done` has marked the goal done, autopilot treats the session as finished. `gate` prints `stop`, and the resume hook does not wake it. This stops an unattended run from resuming after its goal is complete and starting to improvise.

The reverse also holds: if the budget is spent or the weekly limit is hit, the goal is left unfinished, and the handoff should say so.

## Cache keepalive

Claude Code's prompt cache expires after about an hour of inactivity, and an expired cache makes the next turn expensive. If a session goes idle while background work (workers, background shells) is still running, the `cache-keepalive` Stop hook wakes it shortly before the cache would expire.

- It waits `keepalive.seconds` (default `3300`, 55 minutes) after the turn ends.
- The wake message lists up to 5 pending tasks, tells the agent to stop any it no longer needs with `TaskStop`, and asks it to reply with one short line and end the turn without starting new work.
- It wakes at most `keepalive.maxWakes` times in a row (default `3`; `0` turns off the pending-work wakes). Any prompt of yours resets the count.
- Opt-in idle wakes: with `keepalive.idleWakes` above `0` (default `0`, `KEEPALIVE_IDLE_WAKES`) the hook also wakes a session that has nothing pending, at most that many times in a row. The wake message says nothing is pending and asks for one short line. Idle wakes have their own counter, separate from `maxWakes`: a prompt of yours resets both, while a wake's own reply prompt resets neither, so the cap holds. `maxWakes: 0` does not turn idle wakes off; set `idleWakes` to `0` for that.
- Why bother: see [Why the prompt cache matters](#why-the-prompt-cache-matters). The cache stays warm for about an hour after the last wake, so idle wakes cover a break of up to about `idleWakes` x `seconds` + 1 hour: with the defaults, `idleWakes: 2` covers roughly 2 hours 50 minutes, enough for a lunch break or a long meeting. If you come back later than that, the wakes were spent for nothing. After a longer break, a fresh session started from a handoff is often cheaper than keeping a very large context warm.
- It only arms when background tasks or session crons are pending at the end of the turn (excluding live-update artifact monitors); every cron entry counts, whatever its status.
- It does not arm under API billing (detected as in [Fail-closed on API billing](#fail-closed-on-api-billing)), where the cache lasts 5 minutes, so a 55-minute wake would only cost money. Setting `keepalive.seconds` in the config file or `KEEPALIVE_SECONDS` turns it back on.
- The payload of the latest Stop event is kept in the session state file `claude-keepalive/<session>.json` under the OS temp dir (`last`), to check what the hook counted after an unexpected wake.

It runs even in a repo without `.remontoire.json`, with the default interval (except under API billing unless `KEEPALIVE_SECONDS` is set). `KEEPALIVE_SECONDS` overrides the interval and `KEEPALIVE_MAX_WAKES` the wake cap. The Stop hook is killed after 3600 seconds, so a larger value will not fire.

## Unattended notifications and stop hooks (onNotify / onStop)

Unlike usage limits and autopilot, `onNotify` and `onStop` run on both **Claude Code** and **Antigravity** whenever the `stop-notify` hook runs (or when `rmt broadcast status --wait` sees all sessions acknowledge a `byebye`). Instead of hard-coding OS power-off commands or detached watcher daemons into a shared repo config, remontoire lets each user configure two local shell commands:

1. **Resolution order** (never stored in committed `.remontoire.json`):
   - `onNotify`: `RMT_ON_NOTIFY` env > `<main checkout>/.remontoire.local.json` (`"onNotify"`) > `~/.remontoire/config.json` (`"onNotify"`).
   - `onStop`: `RMT_ON_STOP` env > `<main checkout>/.remontoire.local.json` (`"onStop"`) > `~/.remontoire/config.json` (`"onStop"`).
   - `<main checkout>/.remontoire.local.json` is ignored unless it is both untracked and git-ignored (`.gitignore` or `.git/info/exclude`), preventing cloned repos from running hooks; `rmt doctor` checks this under `local hooks`.
2. **Triggers (`RMT_STOP_REASON`) and independent deduplication:**
   - Session-scoped (`goal`, `budget`, `weekly`, with `budget` and `weekly` on Claude Code only): deduplicated per session under `$AUTOPILOT_DIR/<sid>.onnotify` and `.onstop`.
   - Also session-scoped, `onNotify` only, Claude Code only: `error` (a turn ended on an API error; `RMT_ERROR` holds the type, for example `server_error`; at most once an hour per type) and `stalled` (autopilot stopped waking the session, see [When a run makes no progress](#when-a-run-makes-no-progress)). They never run `onStop`.
   - Repo-scoped (`blocked`, `all_done`, `byebye`): deduplicated per repo under `.coord/onnotify.json` and `.coord/onstop.json` by reason and content/broadcast token. Because `onNotify` and `onStop` keep separate state files, an `onNotify` alert firing while unpushed or while another session is active never suppresses `onStop` later once everything is clean, pushed, and idle.
3. **`onNotify` (ungated notification hook):** fires once per trigger token in the main session (never in subagents) with no worker, session-count, or clean-tree gates. It passes `RMT_STOP_REASON`, `RMT_REPO`, `RMT_SESSION_ID`, `RMT_DIRTY` (`1` or `0`), and `RMT_OTHER_SESSIONS`.
4. **`onStop` (strictly gated action hook):** intended for heavy actions such as machine suspend/shutdown after an unattended run. Every command passes `RMT_STOP_REASON`, `RMT_REPO`, and `RMT_SESSION_ID`, and all 4 safety gates are unconditional regardless of whether the command came from env or config:
   - Not a subagent (`input.agent_id` unset).
   - No active background tasks or crons (`background_tasks` / `session_crons` on Claude Code; `fullyIdle !== false` on Antigravity).
   - Last active session (checks both the local/shared coord board and hook-tracked session state `busy` / autopilot on, even when `coord` is disabled; or `rmt broadcast status --wait` when all sessions acknowledged `byebye`).
   - Every existing worktree listed by `git worktree list --porcelain` has a clean working tree (`git status --porcelain` empty) and, when remote `origin` exists, 0 commits unpushed to `origin`.

Commands run via bash (Git Bash on Windows) with a 30-second per-command timeout (`RMT_NOTIFY_TIMEOUT_MS`, inside a 75-second Stop hook budget) and fail open so hook errors never block a session.
