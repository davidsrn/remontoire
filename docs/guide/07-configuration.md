# 7. Configuration

Everything configurable lives in one file at the repo root, `.remontoire.json`. `/workflow-init` writes it ([02-setup.md](02-setup.md)). You can edit it by hand at any time; hooks and `rmt` read it fresh on each run, so changes apply to the next call without a restart.

This page groups the keys, says what each one changes in practice, and shows complete examples.

## How the file is read

- `.remontoire.json` at the repo root is used. If it is missing, `.claude/remontoire.json` is used as a fallback.
- Every key is optional. A missing key takes its default.
- A key with the wrong type (a string where a number belongs) is ignored and the default is used, without a warning.
- A file that is not valid JSON, or not a JSON object, counts as missing: hooks go quiet and `rmt doctor` reports `FAIL config`.
- `hosts` is a list of `claude`, `antigravity`, `codex`, `cursor` and `copilot`; unknown ids are dropped. The older `host` key (`both`, `claude` or `antigravity`; anything else becomes `both`) is still read, never rewritten, and `hosts` wins when both are present.
- A `version` higher than the plugin understands (currently `1`) makes `rmt doctor` fail with a request to update the plugin.
- The config is read from the checkout you are in. A task worktree reads the copy committed on its branch.

Run `rmt doctor` after editing ([08-troubleshooting.md](08-troubleshooting.md#rmt-doctor-line-by-line)).

## Editing with rmt config

Instead of editing the file by hand:

```
rmt config show
rmt config get usage.sessionUsd
rmt config set usage.sessionUsd 10
rmt config set git.protected '["main","dev"]'
rmt config unset usage.sessionUsd
```

`show` lists every key with its effective value and whether it comes from the file or the default. `set` parses the value as JSON (otherwise as a string) and refuses unknown keys and values of the wrong type; `models.forceEffort`, `hosts` (a comma list such as `claude,codex`) and `host` also check their allowed values. `unset` removes the key from the file, so the default applies again. Bad usage exits 2. The file is rewritten with 2-space indentation, and it is tracked, so commit the change (on a protected branch only if `git.allowOnProtected` covers it).

`/rmt:config` runs the same subcommands, or with no arguments shows the settings and walks through them section by section. `/rmt:effort low|medium|high|off` is a shortcut for `models.forceEffort`.

## Top level

| Key | Default | What it changes |
|---|---|---|
| `version` | `1` | Schema version. Leave it. |
| `hosts` | `["claude", "antigravity"]` | Which harnesses the repo is set up for: any of `claude`, `antigravity`, `codex`, `cursor`, `copilot`. Chosen at `/workflow-init`, where it decides which files are scaffolded. At run time it only affects `rmt doctor`, which skips the usage, budget and plugin id checks when `claude` is not listed. Change it with `rmt config set hosts claude,codex` if you stop using a harness. |
| `stack` | `""` | The stack chosen at `/workflow-init` (`node`, `python`, `java` or `none`). `rmt upgrade` reads it to render the stack-specific text (such as the Python worktree note) even when the repo has no CI workflow; configs without it fall back to the stack found in `ci.yml`. |
| `host` | none | The older key: `"both"`, `"claude"` or `"antigravity"`. Still read and never rewritten; `hosts` wins when both are present. |

## git

| Key | Default | What it changes | When to change it |
|---|---|---|---|
| `git.mode` | `"pr"` | How finished work lands. `pr`: `rmt land` pushes the branch and opens a pull request. `local`: `rmt land` prints the local `--no-ff` merge steps (`--run` executes them); it never pushes, and the rules `/workflow-init` renders never tell agents to pull or push. `gitflow`: like `pr`, for a repo with a `dev` or `develop` branch. | Solo repo with no remote: `local`. Repo with `develop`: `gitflow`. |
| `git.base` | `"main"` | The branch pull requests target and worktrees branch from. `rmt doctor` checks it exists locally or on `origin`. | Your trunk is not `main`. |
| `git.protected` | `["main"]` | Branches where `git commit` is guarded by the commit hook. | Add `main` alongside `develop` in gitflow. |
| `git.allowOnProtected` | `[]` | Globs of files that may be committed directly on a protected branch. `/workflow-init` fills it with docs and config globs in `local` mode, or when you answer yes to docs-only commits. | You want to commit STATUS, PLAN and docs on `main` without a worktree. |
| `git.merge` | `"human"` | `human`: you merge. `auto`: `rmt land` prints the reviewer and merge steps for the session. remontoire never merges for you. | Rarely. |
| `git.worktreeDir` | `"worktrees"` | Where task worktrees live, relative to the main checkout. | The name collides with something in your repo. |
| `git.branchPrefix` | `""` | Prefix prepended by `rmt start` when naming task branches. When empty, `rmt start` uses `"feature/"` in `gitflow` mode and `"feat/"` in `pr` / `local` modes. | Your repo uses another branch convention (or none). |
| `git.releaseFiles` | `[]` | Globs allowed in a `chore(release)` commit on a protected branch (for a version bump file and changelog). | You cut releases from the protected branch. |
| `git.idleBranchDays` | `7` | Days without a commit after which an unmerged local branch is listed as idle by `rmt status missed` and counted in the session brief. `0` turns the idle section and its count off. | You want a longer or shorter limit, or no idle report. |

## guard

| Key | Default | What it changes | When to change it |
|---|---|---|---|
| `guard.protectConfigs` | `false` | Denies agent edits to an existing lint or format config file (Claude Code only). `true` uses the default globs: `.eslintrc*`, `eslint.config.*`, `.prettierrc*`, `prettier.config.*`, `biome.json`, `biome.jsonc`, `ruff.toml`, `.ruff.toml`, `.flake8`, `.stylelintrc*`, `stylelint.config.*` and `.editorconfig`, at any depth. A list of globs, relative to the repo root, replaces the default list. Creating a new file is allowed. Set a list with JSON: `rmt config set guard.protectConfigs '["tsconfig.json"]'`. | Agents keep loosening lint rules to get a check to pass. |
| `guard.secrets` | `true` | Stops a commit, and `rmt land`, that adds a key with a known format: AWS, GitHub, GitLab, Anthropic, OpenAI, Google, Slack, Stripe live, npm, SendGrid, or a private key block. The message names the file, line and kind, never the key. Commits are checked by the `commit-msg` git hook. | Another scanner already does this. |
| `guard.secretsAllow` | `[]` | Globs, relative to the repo root, of files the secret scan skips. For a single line, put `rmt:allow-secret` in a comment on it. | Test fixtures contain fake keys. |

## hooks

| Key | Default | What it changes | When to change it |
|---|---|---|---|
| `hooks.disabled` | `[]` | Hook scripts to switch off, by base name (`cache-keepalive`, `guard-protected-commit`, ...). A disabled hook exits at once with the host's neutral allow or no-op response. `RMT_DISABLED_HOOKS` (comma-separated) is merged with this list. | A hook gets in the way in one repo or one session. |

## usage

Percentages are 5-hour window utilization. How they play together is in [05-usage-and-autopilot.md](05-usage-and-autopilot.md#usage-thresholds-and-what-each-does).

| Key | Default | What it changes |
|---|---|---|
| `usage.contextAt` | `[50, 80, 90]` | Three numbers quoted in the usage rules text. The second is "hand off only short tasks", the third "launch nothing new". With autopilot off, usage above the second and below `usage.wrapUpAt` also adds a line asking the session to suggest a new session. The second and third, with `usage.wrapUpAt`, are also where a plain chat prompt gets the usage line, once each per 5-hour window. They deny nothing. |
| `usage.denyAgentAt` | `90` | With autopilot off, `Agent` launches are denied at or above this. Lower it to leave yourself headroom. |
| `usage.wrapUpAt` | `95` | Quoted as the "wrap up" level. Text only. |
| `usage.sessionUsd` | `5` | Session spend limit in dollars, used under API billing. `0` turns it off. |
| `usage.sessionPct` | `0` | Session limit in points of the 5-hour window, used on a subscription. `0` means no budget. |
| `usage.budgetWarnAt` | `0.8` | Fraction of the limit at which the session is warned. |

Both budgets are estimates. See [Session budget](05-usage-and-autopilot.md#session-budget).

## autopilot

| Key | Default | What it changes |
|---|---|---|
| `autopilot.pause5h` | `80` | At or above this 5-hour usage, an autopilot session is told to pause, and the Stop hook waits for the reset. Raise it to squeeze more work per window, lower it if workers run long and overshoot. |
| `autopilot.stop7d` | `90` | At or above this weekly usage, nothing resumes. |
| `autopilot.padSeconds` | `120` | Extra seconds after the reset before waking. |
| `autopilot.compactAt` | `60` | Context-used percentage at which an autopilot session writes a handoff before compaction. `0` turns it off. |

## keepalive

| Key | Default | What it changes |
|---|---|---|
| `keepalive.seconds` | `3300` | Idle time before a cache-keepalive wake, when background work is pending. Keep it under 3600: the hook is killed after an hour. Under API billing the hook does not wake unless this is set explicitly (here or in `KEEPALIVE_SECONDS`), because the cache TTL there is 5 minutes. |
| `keepalive.maxWakes` | `3` | Most consecutive cache-keepalive wakes; a prompt of yours resets the count. `0` turns off the pending-work wakes. |
| `keepalive.idleWakes` | `0` | Most consecutive cache-keepalive wakes when nothing is pending; `0` = none. Counted separately from `maxWakes`; a prompt of yours resets both. A wake saves rewriting the whole context at about twice the input price after the cache expires; the cache stays warm for breaks of up to about `idleWakes` x `seconds` + 1 hour (`2` covers roughly 2 h 50 min). After a long break a fresh session from a handoff is often cheaper. See [Why the prompt cache matters](05-usage-and-autopilot.md#why-the-prompt-cache-matters). |

## coord

For several sessions in one repo, or several repos sharing devices. See [04-coordination.md](04-coordination.md).

| Key | Default | What it changes |
|---|---|---|
| `coord.enabled` | `false` | When `true`, `rmt start` always registers the session and claims `task-<id>` even when no other session is currently on the board. |
| `coord.multiRepo` | `false` | Lets repos on this machine share device locks and receive `--all` broadcasts. Switch with `rmt coord multirepo on\|off`. |
| `coord.staleHours` | `12` | Age after which a session with no activity (`hello`, `claim`, `wait`, `with`, `beat`, or a tool call on Claude Code and Antigravity) is marked `[STALE]`, ignored by `rmt broadcast status`, and removed by `rmt coord prune` (also run by `session-brief` at session start). Locks of a stale session are marked too, and so is a lock whose owner has no session once it had no `claim` or `beat` for this long; `prune` removes it. `0` means never. |
| `coord.locks.shared` | `["phone", "watch", "emu-*"]` | Glob names of locks shared across repos in multi-repo mode. |
| `coord.locks.local` | `[]` | Lock names that stay per repo. Listed in the session brief so agents use the same names. |
| `coord.locks.ttl` | `{}` | Map of lock-name glob to expiry in seconds (`0` = never). First match in key order wins. Decided when the lock is claimed and stored in the lock. Without a match, `task-*` never expires and other locks use `COORD_TTL` or 900 seconds. |

`rmt init` always writes `coord.multiRepo` and the default `coord.locks` (`shared`, `local`, `ttl`), so they are visible in a new file even when you did not opt in.

Example: a database migration lock that should never expire on its own, and short-lived emulator locks:

```json
"coord": { "locks": { "local": ["db-migrate"], "ttl": { "db-*": 0, "emu-*": 60 } } }
```

## goal

| Key | Default | What it changes |
|---|---|---|
| `goal.check` | `""` | Default check command recorded by `rmt start` when setting the session goal (override per call with `--check <cmd>` or skip with `--no-check`). |
| `goal.checkTimeoutSeconds` | `600` | How long `rmt goal done` lets the check command run before killing it and its child processes. Raise it for a slow test suite. |
| `gate.parallel` | `false` | When `false`, `rmt goal done` takes the `gate` coord lock around the check, so gate runs from several worktrees queue instead of overloading the machine (it prints `waiting for gate lock held by <who> (<why>)` while it waits). Set `true` to run gates in parallel. The lock is only used when a coord directory exists. |

## models

Three-tier routing: the session classifies delegated tasks as `low`, `medium` or `high` effort and passes the matching model.

| Key | Default | What it changes |
|---|---|---|
| `models.low` | `"haiku"` | Claude model alias for low-effort tasks. |
| `models.medium` | `"sonnet"` | Claude model alias for medium tasks. |
| `models.high` | `"opus"` | Claude model alias for high tasks. |
| `models.forceEffort` | `""` | `"low"`, `"medium"` or `"high"` forces every delegated task to that tier (`/rmt:effort` sets it; `RMT_FORCE_EFFORT` overrides it). On Claude Code the hook denies launches that pass another model; on Antigravity it rewrites the model. Use it to stretch a limited quota, or to force quality for a risky stretch. |
| `models.antigravity.low` / `.medium` / `.high` | `"flash"` / `"inherit"` / `"pro"` | The same tiers for Antigravity. Valid values match Antigravity's `invoke_subagent` `Model` enum: `inherit`, `flash_lite`, `flash`, `pro`. |

## state

| Key | Default | What it changes |
|---|---|---|
| `state.status` | `"STATUS.md"` | The handoff file read by the session brief and compaction hook. |
| `state.questions` | `"QUESTIONS.md"` | The escalation file. |
| `state.plan` | `"PLAN.md"` | The task checklist; `rmt goal done` reads it to suggest the next goal, and `rmt land --cleanup`, local `rmt land --run`, and `rmt goal done` warn when a task's line is still unticked. |
| `state.supersedeHandoffs` | `true` | When `rmt handoff` or `rmt land` writes, it moves older handoffs without a branch tag, from sessions that are no longer live on the coord board, to `state.archive` and records them in `<coord dir>/handoffs.json`. The writing session's own handoff, tagged handoffs and handoffs of live sessions stay. Bring one back with `rmt handoff --restore <name>`. `false` turns this off. |
| `state.maxHandoffs` | `5` | Most handoffs kept in `STATUS.md`; the oldest go to `state.archive`. |
| `state.maxDated` | `30` | Most dated lines kept in `STATUS.md`; the oldest go to `state.archive`. |
| `state.archive` | `"docs/STATUS_ARCHIVE.md"` | Where rmt moves retired handoffs and the oldest dated STATUS lines. `rmt init` always writes it: the path of an existing `STATUS_ARCHIVE.md` found outside `docs/`, else the default. |
| `state.private` | `false` | Keep the workflow notes (`state.status`, `state.plan`, `state.questions`, `state.archive`, `DECISIONS.md`, `NICE_TO_HAVE.md`, `docs/specs/`, `docs/superpowers/`) out of git. `rmt init` and `rmt upgrade` then add them to `.git/info/exclude` (never `.gitignore`) under a `# remontoire private notes` marker, and the rendered AGENTS.md tells agents to edit the notes in place in the main checkout and never commit them. `rmt handoff`, `rmt status tidy` and `rmt land` skip the commit for ignored files. Files that are already tracked stay tracked: `rmt init` prints the `git rm --cached` command to run, and `rmt doctor` fails while any remain. Set it with `rmt config set state.private true`, then run `rmt init` to write the exclude lines. |

Change these only if your repo already uses other names. Note that the AGENTS.md you scaffolded still names the default files; edit it to match.

## Example configs

### Solo, local mode

One person, no remote or no pull requests. Work happens in worktrees, `rmt land` merges locally, docs can be committed on `main`.

```json
{
  "version": 1,
  "hosts": ["claude"],
  "git": {
    "mode": "local",
    "base": "main",
    "protected": ["main"],
    "allowOnProtected": ["**/*.md", "docs/**", ".remontoire.json", ".claude/**", ".gitignore"],
    "merge": "human"
  },
  "usage": { "sessionPct": 15 },
  "models": { "low": "haiku", "medium": "sonnet", "high": "opus" }
}
```

`sessionPct: 15` caps one session at about 15 points of the 5-hour window. Everything not listed keeps its default.

### Team, pr mode with coordination

Several people or several agent sessions, pull requests required, devices shared between repos.

```json
{
  "version": 1,
  "hosts": ["claude", "antigravity"],
  "git": {
    "mode": "pr",
    "base": "main",
    "protected": ["main"],
    "allowOnProtected": [],
    "merge": "human"
  },
  "usage": { "denyAgentAt": 85, "sessionPct": 20 },
  "autopilot": { "pause5h": 75, "padSeconds": 180 },
  "coord": {
    "multiRepo": true,
    "staleHours": 8,
    "locks": { "shared": ["phone", "emu-*"], "local": ["db-migrate"], "ttl": { "db-*": 0 } }
  },
  "models": { "forceEffort": "" }
}
```

Nothing, not even docs, may be committed directly on `main`. Autopilot pauses at 75% to leave room for workers still running. Sessions with no heartbeat for 8 hours are treated as ghosts.

### Gitflow

A repo with `develop` as the integration branch and `main` as releases.

```json
{
  "version": 1,
  "hosts": ["claude", "antigravity"],
  "git": {
    "mode": "gitflow",
    "base": "develop",
    "protected": ["develop", "main"],
    "allowOnProtected": [],
    "merge": "human",
    "releaseFiles": ["package.json", "CHANGELOG.md"]
  }
}
```

Task branches are cut from and land on `develop`. A `chore(release)` commit may touch only `package.json` and `CHANGELOG.md` on a protected branch.

## Local-only hooks (.remontoire.local.json)

Machine-local notification and stop commands must never be placed in `.remontoire.json`. Configure them instead in untracked, git-ignored `<main checkout>/.remontoire.local.json` (which `/workflow-init` adds to `.gitignore`; pre-existing repos must add it to `.gitignore` or `.git/info/exclude`, or it is ignored for security and flagged by `rmt doctor`) or `~/.remontoire/config.json`:

```json
{
  "onNotify": "curl -s -d \"$RMT_STOP_REASON\" https://ntfy.sh/your-topic",
  "onStop": "systemctl suspend"
}
```

See [05-usage-and-autopilot.md](05-usage-and-autopilot.md#unattended-notifications-and-stop-hooks-onnotify--onstop) for the 4 safety gates on `onStop` and the environment variables passed to each hook.

## Environment variables

Environment variables override or supplement the file. The full list:

| Variable | Overrides or does |
|---|---|
| `RMT_DISABLED_HOOKS` | Comma-separated hook script names to switch off, merged with `hooks.disabled`. |
| `RMT_FORCE_EFFORT` | Overrides `models.forceEffort` (`low`, `medium`, `high`). |
| `RMT_SESSION_ID`, `CLAUDE_CODE_SESSION_ID`, `ANTIGRAVITY_CONVERSATION_ID` | Session identifier for autopilot, the goal and the default broadcast name. |
| `AUTOPILOT_5H`, `AUTOPILOT_7D`, `AUTOPILOT_PAD_SECONDS` | Override `autopilot.pause5h`, `stop7d` and `padSeconds`. |
| `AUTOPILOT` | `1` forces autopilot on. |
| `AUTOPILOT_DIR` | Directory for the autopilot flags and per-session goal and `onNotify` / `onStop` state. |
| `KEEPALIVE_SECONDS` | Overrides `keepalive.seconds`. |
| `KEEPALIVE_MAX_WAKES` | Overrides `keepalive.maxWakes` (`0` = no pending-work wakes). |
| `KEEPALIVE_IDLE_WAKES` | Overrides `keepalive.idleWakes` (`0` = no idle wakes). |
| `KEEPALIVE_DIR`, `KEEPALIVE_DEBUG` | Keepalive state directory and a debug log. |
| `BROADCAST_DIR`, `BROADCAST_STATE`, `BROADCAST_POLL_SECONDS` | Broadcast storage, hook state and poll interval (default 5 seconds). |
| `COORD_TTL` | Default lock expiry in seconds when `coord.locks.ttl` has no match. |
| `COORD_POLL` | Wait poll interval in seconds (default `10`). |
| `COORD_KILL_GRACE_MS` | Unix grace period in ms after `SIGINT`/`SIGTERM` before `rmt coord with` force-kills the child tree (default `2000`). |
| `COORD_WHO`, `COORD_DIR` | Session name and coordination directory. |
| `RMT_ON_NOTIFY`, `RMT_ON_STOP` | Override local `onNotify` and `onStop` commands from `.remontoire.local.json` / `~/.remontoire/config.json` (the 4 `onStop` gates always remain enforced). |
| `RMT_SHARED_DIR` | Shared directory for multi-repo mode (default `~/.remontoire/coord`). |
| `RMT_USAGE_CACHE` | Usage cache file (default in the OS temp dir). |
| `RMT_USAGE_URL` | Usage endpoint (default `https://api.anthropic.com/api/oauth/usage`). |
| `RMT_USAGE_JSON`, `AUTOPILOT_USAGE_JSON` | Fixed usage JSON instead of a network call (for testing). |
| `RMT_GH`, `RMT_GH_TIMEOUT_MS` | The `gh` executable (default `gh`) and its timeout in ms (default 8000). |
| `RMT_NOTIFY_TIMEOUT_MS` | Execution timeout in ms for local `onNotify` / `onStop` commands (default 30000). |
| `RMT_NO_KEYCHAIN` | `1` skips the macOS Keychain lookup. |
| `CLAUDE_CONFIG_DIR` | Claude Code config directory that `rmt` reads settings from, for example to detect an `apiKeyHelper` and for `rmt doctor` (default `~/.claude`). The usage token is always read from `~/.claude/.credentials.json`. |
| `CLAUDE_CODE_GIT_BASH_PATH` | Git Bash location used on Windows by `rmt statusline`, `rmt goal done`, and `rmt coord with`. |
