# 4. Coordination

One session in a repo needs none of this. When two or more sessions work in the same repo at once, they need a way to say who is doing what, to take turns on shared things like a phone or an emulator, and to be told "wrap up" all at once. remontoire provides three tools for that: the coordination board (`rmt coord`), broadcasts (`rmt broadcast`, `/broadcast`, `/welcome`) and an optional multi-repo mode.

To turn it on, answer yes to `coordination` in `/workflow-init`. That adds a Coordination section to AGENTS.md that tells agents to register, claim and release. The commands work either way.

## The coordination board

State lives in the `.coord/` directory of the main checkout (or in `$COORD_DIR`). All worktrees of the repo share it. `/workflow-init` adds `.coord/` to `.gitignore`. The full command list is in the [command reference](09-reference.md#rmt-coord). `/rmt:coord` runs the same commands (`status`, `claim`, `release`, `wait`, `with`, and `clean` for `rmt coord prune`); on a protected branch it picks a `COORD_WHO` label when the command refuses without one.

### Who is a session

Every command acts as a name:

- `$COORD_WHO` if set.
- Otherwise the name this session gave `rmt coord hello`. `hello` pins that name to the session id (`RMT_SESSION_ID`, `CLAUDE_CODE_SESSION_ID`, or `ANTIGRAVITY_CONVERSATION_ID`) in `.coord/sids/`, so a session that moves between worktrees or into the main checkout keeps one name for its locks, beats and broadcast acks. Subagents share their parent's session id, so they act under the parent's name unless they set `COORD_WHO`; a later `hello` does not replace a pin whose session is still on the board, and `bye` removes the pin only for the name that set it.
- Otherwise the current branch name, with any character other than letters, digits, `.`, `_` and `-` replaced by `-`. A session working in `worktrees/feat-invoices` on branch `feat-invoices` is `feat-invoices`.

On `main` or `master` (or a detached HEAD) there is no useful name, so `hello`, `claim`, `beat`, `release`, `wait`, `with` and `bye` refuse to run there unless `COORD_WHO` is set. Pick a fixed unique name such as `claude-docs` and prefix every call, because shell state does not persist between an agent's commands:

```
COORD_WHO=claude-docs rmt coord hello "rewriting the README"
```

### Registering

```
rmt coord hello "invoice proration"
```

writes a line for this session on the board with what it is doing. A session should run `hello` at the start and `rmt coord bye` at the end. `bye` removes the session, every lock it holds and its place in every queue.

### Locks

A lock is a named resource only one session holds at a time.

```
rmt coord claim task-M2.1 "proration"
rmt coord release task-M2.1
```

`claim` prints `claimed <name>`, or exits 1 with `held <name> by <who> for <time> (<why>)`. Claiming a lock you already hold counts as a heartbeat. `release` frees it and only works for the holder.

Lock names may contain letters, digits, `.`, `_` and `-`.

Two kinds of names are common:

- `task-<id>`: one per PLAN.md task, claimed before starting it, so two sessions never take the same task. `rmt start <task-id>` claims this lock automatically when `coord.enabled` is true or another live session is on the board. These never expire.
- Device and environment names such as `phone`, `watch`, `emu-5554`: claimed before installing to or running on that device, released right after.

Use only the names listed in `coord.locks.shared` and `coord.locks.local` in `.remontoire.json`. The session brief prints them as a `Lock names:` line. If a new shared resource appears, add its name to the config instead of inventing one on the fly, so every agent uses the same one.

### Waiting for a busy lock

```
rmt coord wait phone "run UI tests" 600
```

`wait` joins a first-in, first-out queue. It prints `claimed phone` when it is your turn and exits 0. The third argument is a timeout in seconds; on timeout it exits 2. Leave it out to wait indefinitely. While it waits it checks every 10 seconds (`COORD_POLL`, clamped to the remaining timeout so short timeouts return promptly at the deadline). A plain `claim` on a lock that has a queue is refused with `queued <name>: <who...>; use wait`, so nobody jumps the line. Agents are told to run `wait` in the background when their tool supports it, and not to poll or message other sessions.

### Heartbeats and lock TTLs

Locks other than `task-*` expire after 15 minutes without a heartbeat. For long device or resource commands, prefer `rmt coord with` (`rmt coord with <res> ["<why>"] [--wait <s> | --no-wait] -- <cmd...>`):

```
rmt coord with phone "run UI tests" -- ./scripts/device-tests.sh
```

It waits in the FIFO queue if held (default 900 seconds; pass `--wait <s>` or `--no-wait`), auto-heartbeats the lock and refreshes the session's board entry at `ttl/3` while the command runs (printing a one-time `[rmt coord with] warning:` to stderr if heartbeat fails), runs the command in bash (Git Bash on Windows), and releases it on exit or signal (on Unix, `SIGTERM` is forwarded while `SIGINT` relies on the shared foreground process group before the grace-period tree kill). Wrapper messages go to stderr with `[rmt coord with]`, and wrapper errors use exit codes `64` (usage), `124` (wait timeout), or `125` (held/queued under `--no-wait`, missing `COORD_WHO`, or spawn error); otherwise it exits with the child command's exit code (or `128 + signal` if terminated by a signal).

When holding a lock across separate shell calls instead of a single command, refresh it manually:

```
rmt coord beat phone
```

An expired lock can be taken over: the next `claim` that finds it stale replaces it and prints `(took over stale lock from <who>)`. The board marks such a lock `[STALE]`. A lock whose owner is gone is marked `[STALE <N>h]` (see [Stale sessions](#stale-sessions)).

You can change expiry per lock name with `coord.locks.ttl`, a map of glob patterns to seconds, where `0` means never expires and the first matching key wins:

```
"coord": { "locks": { "ttl": { "db-*": 0, "emu-*": 60 } } }
```

The value is fixed when the lock is claimed, from the claimant's config, and stored in the lock. Without a match, `task-*` never expires and everything else uses `COORD_TTL` or 900 seconds.

If a `task-*` lock is stuck because its owner is gone, `rmt coord release task-M2.1 --force` removes it and records the forced release in a log. `--force` works on `task-*` locks only.

### Reading the board

```
rmt coord status
```

prints each session as `<who> | <what> | <working directory> | <time>`, then one `LOCK <name> <holder> <held for> <since last heartbeat> <why>` line per lock, then a `QUEUE <name>: ...` line for each lock with a queue. It prints `empty` when nothing is registered. Check it instead of asking other sessions what they are doing.

### When to tell other sessions

Locks do not cover changes that affect everyone, so AGENTS.md asks a session to tell the sessions on the board before a history rewrite, a force-push, a remote change or a branch switch in the main checkout. Each session switches branches only in its own worktree. Use the host's session messaging when it has one; otherwise `rmt broadcast say "<text>"` reaches every session in the repo.

### Stale sessions

On Claude Code, the `session-end` hook runs `bye` when a session that pinned its name with `hello` exits, so a normal exit leaves nothing behind. It skips `/clear` and `/resume`, where you keep working in the same terminal.

A session that crashed, was closed on a host without that hook, or never said `hello` stays on the board. After `coord.staleHours` (default 12; `0` turns this off) with no activity, its line gets a `[STALE <N>h]` suffix, `rmt broadcast status` lists it as `stale` instead of pending, and broadcasts stop waiting for it. Activity is `hello`, `claim`, `wait`, `with` or `beat`. On Claude Code and Antigravity the `broadcast-inbox` hook also refreshes the entry on every prompt and tool call (at most once a minute, subagents included), so a session that said `hello` and is working never looks stale. The hook does not refresh device locks: those still need `beat` or `with`.

Locks follow their owner. A LOCK line gets `[STALE <N>h]` when its owner's session is stale, or when the owner has no session at all (it claimed without `hello`, or said `bye` under another name) and the lock had no `claim` or `beat` for `coord.staleHours`. A lock without a session that is younger than that is left alone, since `claim` does not require `hello`.

Remove ghosts with:

```
rmt coord prune
```

It deletes every stale session along with its locks and queue tickets, then every lock that has no session and is older than `coord.staleHours`, and prints `pruned <who>` or `pruned lock <res> (<owner>)` for each, or `pruned nothing`. `/rmt:coord clean` runs it, and so does the `session-brief` hook at every session start, which lists what it removed.

## Broadcasts

A broadcast is a message from you to every session in the repo. Send one from any session with the slash command or the CLI:

```
/broadcast say use the new retry helper from now on
rmt broadcast say "use the new retry helper from now on"
```

| Command | What sessions are told |
|---|---|
| `byebye [minutes]` | You are shutting down in that many minutes (default 10). Wrap up and leave everything resumable. |
| `pause` | Launch nothing new, let workers finish, commit work in progress, turn autopilot off, acknowledge, and wait. |
| `resume` | Carry on with what you paused. |
| `report` | Acknowledge with `<task> \| <branch> \| <state> \| <blockers>`, then carry on. |
| `sync` | The base branch (`git.base`) moved on origin: `git pull --ff-only` on it (left out in `local` mode), merge it into your task branch, rerun the gate if the merge touched your files. |
| `say [--to <session>] <text>` | A free-form message. With `--to <session>` (the name on the coord board) only that session gets it; a name not on the board prints a warning and is still sent. |

Delivery is by hook. A running session sees the message at its next tool call or prompt; an idle one is woken by the Stop hook. A session that starts after a broadcast does not receive it, but its session brief notes that a recent one exists. Broadcasts expire after 60 minutes, and a byebye after its minutes plus 30. Running workers (subagents) get a shorter version: stop at the next safe point, commit what you have, end with a report listing what is unfinished.

Every message ends with a request to acknowledge, which sessions do with `rmt broadcast ack <id> "<note>"`. See who has:

```
rmt broadcast status
rmt broadcast status --wait
```

`status` lists each session as `acked`, `pending` or `stale`. With `--wait` it blocks until every non-stale session on the coord board has acked, then prints `All sessions on the coord board have acked.` If a deadline passes first it names the missing sessions and exits 2. The deadline is the byebye minutes, or 300 seconds for other messages, or the number of seconds you pass.

Every broadcast records who sent it. The sending session does not receive its own `say`; it still receives its own `byebye`, `pause`, `resume`, `report` and `sync` and follows them. A `say` sent from inside an agent session reaches the others as `Message from session <name> (another agent, not the user)`, which they treat as a peer's request and not as your instruction or approval; only a `say` run from a plain terminal reads `Message from the user`. `rmt broadcast status` shows a direct message as `to <session>` and counts only that session as pending. The sender is read from the session id in the environment, so a process that clears it is shown as the user, and a terminal that inherits a session id is shown as an agent. A direct message also reaches the target session's own subagents, as `say` does.

When `rmt handoff` or `rmt land` finds an older handoff of a session that is still live, it sends that session a direct broadcast once (it expires after 24 hours): finish it with `rmt handoff --done "<summary>" --keep-coord` (without `--keep-coord` the session would sign off the board and release its locks) or answer `rmt broadcast ack <id> keep`. A handoff that gets `keep` is not archived.

After `report`, the sending session waits about a minute and then runs `rmt broadcast status` to show you the acknowledgements.

### The byebye flow, end to end

You are about to shut down the machine, with several sessions in flight.

1. In any session, run `/broadcast byebye 10`. This calls `rmt broadcast byebye 10`.
2. Every session picks it up. Each one is told to do the following, in order:
   - Wait briefly for running workers' reports and record what they say, without verifying gates.
   - Commit work in progress on its task branch (a WIP commit is fine, never on the base branch) and push the branch to `origin`.
   - Run `rmt autopilot off`.
   - Write the handoff with `rmt handoff "<summary>"` (or `rmt handoff --done "<summary>"` when the work is finished), naming its branch and worktree, its state, anything uncommitted and the next step, then push the branch rmt committed to. rmt takes the `status-md` lock itself, so two sessions never edit STATUS.md at once. `/rmt:handoff` does the same for a single session without a broadcast.
   - Acknowledge with `rmt broadcast ack <id> "handoff written, branch pushed"`.
   - Run `rmt coord bye`, then end the turn without asking you anything.
3. The session you typed `/broadcast` in does the same, then runs `rmt broadcast status --wait` and shows you the last line.
4. When it says `All sessions on the coord board have acked: safe to shut down.`, shut down. If local `onNotify` or `onStop` hooks are configured, `rmt broadcast status --wait` also fires `onNotify` and (when every worktree is clean and pushed) `onStop` with `RMT_STOP_REASON=byebye`. If it says the deadline was reached and names missing sessions, look at those sessions before you power off.

Later, when you are back:

5. In any session, run `/welcome`. It runs `rmt broadcast welcome`, which prints one block per session that acknowledged the last byebye. Each block names the session, its worktree if it still exists, and the start of its handoff line.
6. Open one new session per block and paste the prompt. Each tells the new session to follow AGENTS.md "Every run", check `git status` in the worktree, run `rmt coord status`, and continue that work.
7. `/welcome` also suggests the order: sessions with device or blocking work first, docs last.

Only sessions that acknowledged appear in the welcome output. If nobody acknowledged, it tells you to read the handoff lines at the top of STATUS.md.

## Multi-repo mode

By default, each repo has its own board. If several repos on your machine share physical resources, such as one phone or one emulator, they can share those locks.

Switch it on in a repo:

```
rmt coord multirepo on
rmt coord multirepo status
rmt coord multirepo off
```

or answer the `multiRepo` question in `/workflow-init`, or set `coord.multiRepo` to `true` in `.remontoire.json`. Do it in each repo that should take part.

With the mode on:

- Lock names matching `coord.locks.shared` (default `phone`, `watch`, `emu-*`) live in a shared directory, `~/.remontoire/coord` (override with `RMT_SHARED_DIR`). A claim in one opted-in repo blocks the others, and `wait` queues across them.
- All other locks stay per repo. `task-*` and `status-md` are never shared. `rmt goal done` also takes a per-repo `gate` lock around the goal check so parallel workers run their test suites one at a time (`gate.parallel: true` turns this off). `coord.locks.local` lists repo-only names for agents to use.
- `rmt coord status` and the session brief also list shared locks and the sessions of other repos as `<repo>/<who>`.
- `rmt broadcast <cmd> --all` reaches every opted-in repo. For example `/broadcast --all byebye`. From a repo with the mode off, `--all` is refused. `status`, `--wait` and `/welcome` then cover all those repos, and welcome prints each block with its repo path.

Locks held at the moment you switch stay where they were taken until released. The command prints a warning listing them. `rmt doctor` has a `multi-repo` line.

## Worked example: two sessions

The repo is `acme-api`. You have two sessions open: one adds invoice proration on branch `feat-invoices`, the other fixes an auth timeout on branch `fix-auth-timeout`. Each has its own worktree under `worktrees/`. Both run mobile UI tests against one emulator, so the config has `emu-*` in `coord.locks.shared`.

Session A starts:

```
$ rmt coord hello "invoice proration"
hello feat-invoices
$ rmt coord claim task-M2.1 "proration"
claimed task-M2.1
```

Session B starts:

```
$ rmt coord hello "auth timeout fix"
hello fix-auth-timeout
$ rmt coord claim task-M2.1 "auth"
held task-M2.1 by feat-invoices for 45s (proration)
```

B sees that M2.1 is taken and picks M2.2 instead. It claims `task-M2.2` and carries on.

Both reach the UI test stage. A needs the emulator first:

```
$ rmt coord claim emu-5554 "UI tests"
claimed emu-5554
```

B tries and finds it held, so it queues in the background:

```
$ rmt coord wait emu-5554 "UI tests" 1800
```

While A's tests run for 20 minutes, A beats the lock every few minutes so it does not expire after 15:

```
$ rmt coord beat emu-5554
```

Anyone can look at the board:

```
$ rmt coord status
feat-invoices | invoice proration | /work/acme-api/worktrees/feat-invoices | 2026-11-27 09:02
fix-auth-timeout | auth timeout fix | /work/acme-api/worktrees/fix-auth-timeout | 2026-11-27 09:04
LOCK task-M2.1 feat-invoices 12m 12m proration
LOCK task-M2.2 fix-auth-timeout 11m 11m auth
LOCK emu-5554 feat-invoices 8m 1m UI tests
QUEUE emu-5554: fix-auth-timeout
```

When A finishes:

```
$ rmt coord release emu-5554
released emu-5554
```

B's `wait` returns `claimed emu-5554` within a poll interval and its tests start. When B is done it releases the emulator. Neither session asked the other anything. (For single commands, `rmt coord with emu-5554 "UI tests" -- <cmd>` wraps `wait`, auto-heartbeat and `release` into one call.)

Later you decide to stop for the day. In either session:

```
/broadcast byebye 10
```

Both sessions commit their branches, push them, write handoffs to STATUS.md one after the other (the `status-md` lock makes B wait until A has released it), acknowledge, and run `rmt coord bye`. The sending session's `rmt broadcast status --wait` prints that both have acked and it is safe to shut down.

Next morning, `/welcome` prints two blocks, one for `feat-invoices` and one for `fix-auth-timeout`, each with the worktree and the start of its handoff. You open two new sessions and paste one block into each.

Next: [Usage limits, session budget and autopilot](05-usage-and-autopilot.md).
