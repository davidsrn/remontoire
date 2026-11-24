# remontoire

A Claude Code plugin for agent workflow: plain-file state (STATUS, PLAN, QUESTIONS), one orchestrating main
session that delegates to cheaper workers with self-contained briefs, hook-enforced rules, usage-paced autopilot
and multi-session coordination. It is meant to sit next to the superpowers plugin, not replace it. A remontoire
is the watch mechanism that rewinds the drive in small measured bursts; autopilot does the same around usage
limits.

Requires Node >= 18 (standard library only, no npm install) and git. `gh` is needed for the `pr` and `gitflow`
modes.

## Install

From a local checkout used as a marketplace:

```
/plugin marketplace add <path-to-this-repo>
/plugin install remontoire@remontoire
```

The `rmt` CLI lives in `bin/`; Claude Code adds an installed plugin's `bin/` to the PATH of its Bash tool.

Recommended: also install the superpowers plugin (brainstorming, plans, TDD, reviews). remontoire does not
bundle or copy it. `/workflow-init` prints a reminder if `claude plugin list` does not show it.

## /workflow-init

Run it in a git repository. It interviews you one question at a time:

1. `project`: one-line description
2. `testCommand`: the test or build command (used in AGENTS.md gates and CI)
3. `mode`: `pr` (default), `local` or `gitflow`
4. `base`: base branch (default `main`)
5. `merge`: `human` (default) or `auto`
6. `coordination`: several parallel sessions in this repo? (default false)
7. `plannerModel` (default `opus`)
8. `workerModel` (default `sonnet`)
9. `reReviewer`: opt-in Haiku re-reviewer agent for small fix re-reviews (default false)
10. `ci`: write `.github/workflows/ci.yml` (default true)
11. `docsOnProtected`: allow docs-only commits on the protected branch (default false; always on for `local`)

It then runs `rmt init`, which scaffolds, from `skills/workflow-init/templates`: `AGENTS.md`, `CLAUDE.md`,
`STATUS.md`, `PLAN.md`, `QUESTIONS.md`, `DECISIONS.md`, `NICE_TO_HAVE.md`, `docs/AGENT_CONTEXT.md`,
`.claude/agents/` (implementer, reviewer, and re-reviewer if opted in) and optionally the CI workflow. It also
writes `.claude/remontoire.json`, adds `Bash(rmt:*)` to the permissions in `.claude/settings.json`, and adds
`worktrees/` and `.coord/` to `.gitignore`.

Existing files are never overwritten. Conflicts are listed, shown to you as diffs, and left untouched; apply any
agreed edits by hand. A dry run (`rmt init <answers.json>`) lists what would be created; `--apply` writes it.
Afterwards it prints manual steps (branch protection, `gh auth login`) and runs `rmt doctor`.

## rmt reference

`rmt <command> [args]`; commands: `usage`, `coord`, `autopilot`, `broadcast`, `land`, `init`, `doctor`, `help`.

### rmt usage

Prints `5h: ...` and `7d: ...` session usage. `--json` prints the raw JSON. Exits 1 with a message on failure.

### rmt coord

Multi-session coordination board. State lives in `$COORD_DIR` or `<main checkout>/.coord`. The session name is
`$COORD_WHO` or the branch name; on main it is required.

- `hello "<what>"`: register this session
- `bye`: drop this session, its locks and tickets
- `claim <res> "<why>"`: take a lock (exit 1 if held)
- `beat <res>`: heartbeat
- `release <res> [--force]`: release (`--force` only for `task-*`)
- `wait <res> "<why>" [s]`: FIFO queue, prints `claimed` when acquired, exit 2 on timeout
- `status`: sessions, LOCK and QUEUE lines

Resources: `task-<M>` never expires; `phone`, `watch`, `emu-<port>` expire after 15 minutes without a heartbeat.

### rmt autopilot

- `on`, `off`, `status`: per-session flag, keyed by `CLAUDE_CODE_SESSION_ID`
- `gate`: print the current usage gate result

While on, the Stop hook pauses at 5h usage >= `autopilot.pause5h` and wakes the session after the 5h reset,
unless 7d usage is >= `autopilot.stop7d`.

### rmt broadcast

Messages to every session in the repo. Also available as the `/broadcast` command; `/welcome` runs `welcome`.

- `byebye [minutes]`, `pause`, `resume`, `report`, `sync`, `say <text>`: send
- `status [id] [--wait [s]]`: show acks
- `ack <id> "<note>"`: acknowledge
- `welcome`: after a byebye, print one start prompt per signed-off session
- `halted`: exit 0 if the latest byebye or pause is not followed by resume

### rmt land

Run from a task branch worktree.

- `pr` and `gitflow` modes: pushes the branch and runs `gh pr create --base <base> --fill` (or reports the
  existing PR). With `git.merge` set to `auto` it prints the reviewer and merge steps; it does not merge.
- `local` mode: prints the `git merge --no-ff`, push and worktree-remove steps; `--run` executes them.
- `--cleanup`: remove worktrees and branches that are already merged.

### rmt init

`rmt init <answers.json> [--apply]`: dry run or apply the scaffold described above. Used by `/workflow-init`.

### rmt doctor

Prints `OK` or `FAIL` lines for: node version, git repo, config, usage readability, `gh` auth (pr and gitflow
modes), coord dir writability, plugin version. Exits 1 if any check fails.

## Hooks

Defined in `hooks/hooks.json`. All fail open: any error means no output and exit 0.

- `guard-protected-commit` (PreToolUse, Bash and PowerShell): denies `git commit` on a protected branch when it
  includes files not matched by `git.allowOnProtected` (or `git.releaseFiles` in a `chore(release)` commit).
- `usage-context` (PreToolUse on Agent, UserPromptSubmit): adds the current session usage to context on every
  Agent launch (except `web-fetch`) and on prompts that carry a task-notification or subagent hand-back. With a
  config it appends usage rules and denies agent launches at or above `usage.denyAgentAt` (the autopilot
  `pause5h` limit while autopilot is on).
- `cache-keepalive` (UserPromptSubmit, Stop): wakes an idle session that has background work pending, before the
  prompt cache expires (`keepalive.seconds`).
- `autopilot-resume` (UserPromptSubmit, Stop): when autopilot is on, resumes the session after the 5h reset.
- `broadcast-inbox` (SessionStart, UserPromptSubmit, PostToolUse, Stop): delivers `rmt broadcast` messages.
- `session-brief` (SessionStart): prints STATUS line 1, recent handoffs and the coord board.

## Config: .claude/remontoire.json

Missing file or keys mean defaults. Written by `/workflow-init`. In a repo without this file the guard, autopilot-resume, broadcast-inbox and session-brief hooks do nothing; usage-context still adds the usage line (without the rules text or autopilot notes) and cache-keepalive still runs with its default interval.

```json
{
  "version": 1,
  "git": {
    "mode": "pr",
    "base": "main",
    "protected": ["main"],
    "allowOnProtected": [],
    "merge": "human",
    "worktreeDir": "worktrees",
    "releaseFiles": []
  },
  "usage": { "contextAt": [50, 80, 90], "denyAgentAt": 90 },
  "autopilot": { "pause5h": 80, "stop7d": 90, "padSeconds": 120 },
  "keepalive": { "seconds": 3300 },
  "state": { "status": "STATUS.md", "questions": "QUESTIONS.md", "plan": "PLAN.md" }
}
```

- `version`: config schema version. A file newer than the plugin makes `rmt doctor` fail.
- `git.mode`: `pr`, `local` or `gitflow`. `git.merge`: `human` or `auto`.
- `git.base`: base branch. `git.protected`: branches where commits are guarded. `git.allowOnProtected`: globs of
  files that may still be committed there. `git.releaseFiles`: globs allowed in a `chore(release)` commit.
- `git.worktreeDir`: where task worktrees live.
- `usage.contextAt`: three percentages quoted in the usage rules text (the second and third are the "hand off
  only short tasks" and "launch nothing new" levels); they trigger nothing themselves. `usage.denyAgentAt`: 5h
  percentage at which agent launches are denied.
- `autopilot.pause5h`, `autopilot.stop7d`, `autopilot.padSeconds`: 5h pause threshold, weekly stop threshold,
  extra seconds to wait after the reset.
- `keepalive.seconds`: idle time before a keepalive wake.
- `state`: file names of the status, questions and plan files.

## Environment variables

Read by `lib/` and `hooks/`:

- `RMT_NO_KEYCHAIN`: on macOS, skip the Keychain fallback for usage credentials.
- `RMT_USAGE_JSON` (also `AUTOPILOT_USAGE_JSON`): fixed usage JSON instead of a network call (testing).
- `RMT_GH`, `RMT_GH_TIMEOUT_MS`: `gh` executable (default `gh`) and timeout (default 8000).
- `COORD_DIR`, `COORD_WHO`, `COORD_TTL`, `COORD_POLL`: coordination state dir, session name, lock TTL in
  seconds, wait poll interval in seconds (default 10).
- `AUTOPILOT`: set to `1` to force autopilot on. `AUTOPILOT_DIR`, `AUTOPILOT_5H`, `AUTOPILOT_7D`,
  `AUTOPILOT_PAD_SECONDS`: override the flag directory and the config limits.
- `CLAUDE_CODE_SESSION_ID`: set by Claude Code; keys the autopilot flag and the default broadcast name.
- `BROADCAST_DIR`, `BROADCAST_STATE`, `BROADCAST_POLL_SECONDS`: broadcast storage, hook state and poll
  interval (default 5).
- `KEEPALIVE_DIR`, `KEEPALIVE_SECONDS`, `KEEPALIVE_DEBUG`: keepalive state dir, interval override, debug log.

## macOS Keychain note

`rmt usage` reads your Claude Code OAuth token from `~/.claude/.credentials.json`. On macOS Claude Code keeps
credentials in the Keychain instead, so when that file is missing `rmt` runs
`security find-generic-password -s "Claude Code-credentials" -w` and reads `claudeAiOauth.accessToken` from the
result. macOS may show a Keychain access prompt. Set `RMT_NO_KEYCHAIN=1` to disable the lookup; usage then
reports no data and the usage-based hooks stay silent.

## Development

`node --test` runs the test suite.

## License

MIT
