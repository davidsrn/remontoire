# remontoire

A multi-harness workflow plugin for **Claude Code** and **Antigravity** (supported), with experimental support for **Codex**, **Cursor** and **Copilot CLI**: plain-file state (`STATUS.md`, `PLAN.md`, `QUESTIONS.md`, `DECISIONS.md`), design-first specs and rubrics, 3-tier effort-routed delegation, hook-enforced branch protection, usage-paced autopilot, and multi-session coordination. It is meant to sit next to the superpowers plugin, not replace it. A remontoire is the watch mechanism that rewinds the drive in small measured bursts; autopilot does the same around usage limits.

Requires Node >= 18 (standard library only, no npm install) and git. `gh` is needed for the `pr` and `gitflow` modes.

For a longer explanation of how everything works, with examples, read the [user guide](docs/guide/README.md).

## How it differs from other tools

remontoire is not an agent, a session launcher or a skill library. It is a set of repo conventions plus hooks and a CLI that enforce them, so agent work is resumable, reviewable and safe to run in parallel. Against the kinds of tools you might weigh it with:

| Kind of tool | What it gives you | What remontoire does differently |
|---|---|---|
| Skill and methodology plugins (such as superpowers) | How to work: brainstorming, plans, TDD, reviews | Where the work lives and what is enforced: state files, specs with rubrics, a protected-branch commit guard, scaffolded worker agents. It runs next to superpowers and points agents at its skills instead of copying them |
| Parallel-session managers (apps that start several agents in their own worktrees) | Starting and watching sessions | It does not start sessions; it coordinates the ones you run. Locks with heartbeats and FIFO queues, broadcasts (`pause`, `resume`, `byebye`) with acks, handoffs that `/welcome` turns into restart prompts, and device locks (phone, emulator) shared across repos |
| Usage monitors | A display of 5h/7d usage or spend | It acts on usage: denies new agent launches above a threshold, enforces per-session budgets, and autopilot pauses at a set 5h threshold (default 80%) and resumes after the reset |
| Task and plan trackers | A task list, often in a separate app or service | Plain markdown in the repo (`STATUS.md`, `PLAN.md`, `QUESTIONS.md`, `DECISIONS.md`), committed with the code. No server, database or MCP server |
| Claude Code on its own | Subagents, hooks, worktrees, `CLAUDE.md` | Those pieces already wired together: an `AGENTS.md` rulebook, 3-tier model routing per task, a session goal with a check command, `rmt land` for PRs, and the same state files on Antigravity |

Something else fits better when:

- Your sessions are short and the repo is small: the scaffold and rules are overhead you will not get back.
- You want a GUI to launch and watch many agents: remontoire has none.
- You use a harness other than the five above. Gemini CLI is not supported; use Antigravity.
- You are on API billing and want usage pacing: autopilot needs the Claude subscription usage endpoint, so only the USD session budget (an estimate) applies.

## Where things live

| Area | Path | Purpose |
|---|---|---|
| Decisions | `docs/DECISIONS.md` | Spike findings and logged calls |
| Core CLI & libs | `lib/`, `bin/` | Tool-neutral `rmt` implementation |
| Hooks | `hooks/` | Per-host lifecycle adapters (`hooks/_io.js`) |
| Host manifests | `.claude-plugin/`, `hooks/hooks.json`, `plugin.json`, `hooks.json`, `.codex-plugin/`, `hooks/hooks-codex.json`, `.cursor-plugin/`, `hooks/hooks-cursor.json`, `.plugin/` | Plugin definitions for Claude Code, Antigravity, Codex, Cursor and Copilot CLI |
| Skills & templates | `skills/` | `/workflow-init`, `/broadcast`, `/welcome` and the other slash commands (all skills), scaffold templates |
| Tests | `test/`, `scripts/run-tests.js` | `node:test` suites and zero-warning runner |

Whoever adds or moves an area updates this table.

## Install

### Claude Code

From GitHub:

```
/plugin marketplace add davidsrn/remontoire
/plugin install rmt@remontoire
```

Or from a local checkout, with `/plugin marketplace add <path-to-this-repo>` and the same install line.

The `rmt` CLI lives in `bin/`; Claude Code adds an installed plugin's `bin/` to the PATH of its Bash tool. The status line (`rmt statusline`, used by the session budget) does not necessarily get that PATH: install `rmt` globally (`npm install -g remontoire`, `npm install -g github:davidsrn/remontoire` directly from GitHub before npm publish, or `npm link` in a remontoire checkout) so `rmt` resolves there too. Without it the status line shows nothing from `rmt` and `rmt doctor` prints `FAIL budget: usd unmeasured`.

Recommended: also install the superpowers plugin (brainstorming, plans, TDD, reviews). remontoire does not bundle or copy it. `/workflow-init` prints a reminder if `claude plugin list` does not show it.

Optional, for finding code without grepping or reading whole files: the Greptile plugin, whose per-repo knowledge base the main session and workers can search before opening files (needs a Greptile account, and the repo is indexed on Greptile's service), or `ctags` for a local symbol index. remontoire does not bundle either.

### Antigravity

Clone the repository and link it into Antigravity's plugins directory (`~/.gemini/config/plugins/remontoire`), or register it in `.agents/plugins.json`. Root `plugin.json`, `hooks.json`, `assets/logo.svg`, and `skills/` are native Antigravity entries.

```sh
git clone https://github.com/davidsrn/remontoire.git
mkdir -p ~/.gemini/config/plugins
ln -s /path/to/remontoire ~/.gemini/config/plugins/remontoire
```

On Windows (PowerShell):

```powershell
git clone https://github.com/davidsrn/remontoire.git
New-Item -ItemType Directory -Force "$env:USERPROFILE\.gemini\config\plugins" | Out-Null
New-Item -ItemType Junction -Path "$env:USERPROFILE\.gemini\config\plugins\remontoire" -Target "C:\path\to\remontoire"
```

Agent-invoked skills fall back to `node "<plugin-root>/bin/rmt"` automatically when `rmt` is not on `PATH`. To put `rmt` on your shell `PATH` (for terminals, git `commit-msg` hooks, and Claude Code's `statusLine`), install globally with npm (or run `npm link` once inside a checkout):

```sh
npm install -g remontoire
# or directly from GitHub before npm publish:
npm install -g github:davidsrn/remontoire
```

Verify in a terminal with `rmt coord status` (or `where.exe rmt` / `which rmt`), then run `/workflow-init` in Antigravity inside a repository.

### Codex (experimental)

```
codex plugin marketplace add davidsrn/remontoire
```

Then run `/plugins` in a session, pick the marketplace and install `rmt`. Codex does not trust bundled hooks on install: open `/hooks` once and trust the remontoire hooks (once per user; a changed hook must be trusted again).

### Cursor (experimental)

Cursor has no install-from-git command. Either import the repository in the dashboard (Plugins & MCPs, Import from Repo, for a team marketplace), or clone it to `~/.cursor/plugins/local/rmt` and reload the window.

### Copilot CLI (experimental)

```
copilot plugin install davidsrn/remontoire
```

Copilot CLI 1.0.11 or later is needed for the session brief; earlier versions ignore `sessionStart` output.

### Codex, Cursor and Copilot: global rmt

These harnesses do not put the plugin's `bin/` on a PATH. Agent-invoked skills fall back to `node "<plugin-root>/bin/rmt"`, and installing `rmt` globally (or running `npm link` inside a checkout) puts it on `PATH` for terminals and the git `commit-msg` hook:

```sh
npm install -g remontoire
# or directly from GitHub before npm publish:
npm install -g github:davidsrn/remontoire
```

Gemini CLI is not supported; use Antigravity.

### What each harness gets

| | Claude Code | Antigravity | Codex (experimental) | Cursor (experimental) | Copilot CLI (experimental) |
|---|---|---|---|---|---|
| Skills (`/workflow-init`, `/rmt:<name>`) | yes | yes | yes | yes | yes |
| `rmt`, AGENTS.md and state files | yes | yes | yes | yes | yes |
| Session brief and goal at session start | yes | yes | yes | yes | yes |
| Git `commit-msg` guard | yes | yes | yes | yes | yes |
| Agent-side commit guard | yes | yes | no | no | yes (loads the Claude hook file) |
| Broadcast delivery | yes | yes | no | no | no |
| Effort override | yes | yes | no | no | no |
| Local `onNotify` / `onStop` hooks | yes | yes | no | no | no |
| Usage, autopilot, keepalive, budget | yes | no | no | no | no |

Support: Claude Code and Antigravity are supported and tested live. Codex, Cursor and Copilot CLI are experimental: they were built from their documentation and have not been run against the real harness, so expect gaps and report them. Also unverified: Codex `${PLUGIN_ROOT}` in hook commands under Windows PowerShell, and Copilot CLI on Windows.

### Git commit guard

`rmt init` installs a `commit-msg` git hook that runs `rmt guard-commit --msg-file "$1"`. It enforces the protected-branch rule on every harness, and on commits you type yourself: on a protected branch it refuses a commit unless a merge is in progress or every staged path matches `git.allowOnProtected` (or `git.releaseFiles` in a `chore(release)` commit). It never overwrites a hook that is already there; it prints the line to add to it instead. It fails open when `rmt` is not installed. `rmt doctor` has a `git hook` check.

## /workflow-init

Run it in a git repository. It first reads the repo to discover `project`, `host`, `testCommand`, `stack`, `mode`, `base` and `ci`, asks you to confirm those, then asks the remaining questions as pick-one prompts (`AskUserQuestion` in Claude Code, plain text where the host has no question tool). If the chosen base branch does not exist, it offers to create it. Outside a git repository it first offers to initialise one, optionally with a remote. A `dev` or `develop` branch is read as gitflow (protecting `main` too). It ends by committing only the files it wrote: on the current branch in `local` mode or a new repository, otherwise on `chore/remontoire-init` with an offer to run `rmt land`. The answers:

`/workflow-init auto` (or asking for no questions) skips every question: each answer is the discovered or recommended value, a missing git repository is created with `git init -b main` and no remote, a missing base branch is created, and the scaffold is committed. It never pushes, adds a remote, runs `rmt land` or touches an existing file; conflicts are listed. It ends with one summary of each value and its source, the files, the commit, the manual steps and `rmt doctor`.

1. `project`: one-line description
2. `hosts`: any of `claude`, `antigravity`, `codex`, `cursor`, `copilot` (default: Claude Code and Antigravity, plus each of Codex, Cursor and Copilot whose folder or instructions file the repo already has). The older `host` key (`both`, `claude`, `antigravity`) is still read
3. `testCommand`: the test or build command (used in AGENTS.md gates and CI); discovery prefers a wrapper the project documents (a `scripts/*test*` script, or a command named in the README, CONTRIBUTING, `docs/AGENT_CONTEXT.md`, `CLAUDE.md` or `AGENTS.md`) over the raw build command
4. `mode`: `pr` (default), `local` or `gitflow`
5. `base`: base branch (default `main`)
6. `merge`: `human` (default) or `auto`
7. `coordination`: several parallel sessions in this repo? (default false)
8. `multiRepo`: share device locks and allow `--all` broadcasts with other opted-in repos on this machine? (default false; switch later with `rmt coord multirepo on|off`)
9. `plannerModel`, `workerModel`, `lowModel` (Claude hosts): offered from the session's own model list in alias form; the recommended planner is the `model` in Claude settings
10. `agyHigh`, `agyMedium`, `agyLow` (Antigravity hosts): IDs from `agy models`, written to `models.antigravity`; `agyMedium` recommends `inherit`
11. `reReviewer`: add a low-cost re-reviewer for small fix re-reviews? (default false)
12. `stack` and `preTest` (when `ci` is true): `stack` is `node`, `python`, `java` or `none`, discovered and confirmed; `preTest` is an optional command CI runs before the tests (code generation, asset builds; default none)
13. `ci`: write `.github/workflows/ci.yml` running the test command on pull requests? (default true); the workflow sets up the toolchain from `stack` (Node from `.nvmrc` or the latest LTS, Python 3, Java 17 plus Gradle setup when the test command mentions gradle or `gradlew` exists) and runs `preTest` first
14. `docsOnProtected`: allow docs-only commits on the protected branch (default false; always on for `local`)
15. `sessionUsd`: per-session spend limit in USD under API billing, an estimate (default 5; `0` = off), written to `usage.sessionUsd`
16. `sessionPct`: per-session limit as a percent of the 5h window, an estimate (default 0 = no budget), written to `usage.sessionPct`
17. `statusLine` (Claude hosts, when `sessionUsd` > 0): `set`, `wrap` (recommended when a status line already exists) or `skip`; written to `.claude/settings.json`. `set` and `wrap` are offered only when `rmt` is linked (`npm ls -g remontoire`); otherwise the manual steps say to run `npm link` and set it. An existing project `statusLine` is kept and `rmt init` prints the command to wrap it by hand

It then runs `rmt init`, which scaffolds from `skills/workflow-init/templates`: `AGENTS.md`, `STATUS.md`, `PLAN.md`, `QUESTIONS.md`, `DECISIONS.md`, `NICE_TO_HAVE.md`, `docs/AGENT_CONTEXT.md`, `docs/STATUS_ARCHIVE.md`, `docs/specs/_TEMPLATE.md`, `.remontoire.json`, and optionally `.github/workflows/ci.yml`, and adds `worktrees/`, `.coord/` and `.remontoire.local.json` to `.gitignore`. Depending on `hosts`:

- `claude`: scaffolds `CLAUDE.md` and `.claude/agents/` (`implementer`, `reviewer`, and `re-reviewer` if opted in), and merges `Bash(rmt:*)` into `.claude/settings.json`.
- `antigravity`: scaffolds `.agents/rules/antigravity.md` and `.agents/agents/` (`implementer`, `reviewer`, and `re-reviewer` if opted in).
- `codex`, `cursor`, `copilot`: no host-specific files; they read `AGENTS.md` and the state files.

Every selected host also gets the `commit-msg` git hook (see Git commit guard above).

Existing files are never overwritten. Conflicts are listed, shown to you as diffs, and left untouched. For conflicts the skill runs `rmt init <answers.json> --render <dir>`, which writes each conflicting file's rendered template into `<dir>`, and proposes a merged version that keeps the project's rules and adds the rmt sections; it applies one only after you approve it (in `auto` mode conflicts are only listed). `rmt init` also lists duplicates of plugin pieces (`.claude/commands/broadcast.md`, `.claude/commands/welcome.md`, and hook entries in `.claude/settings.json` that run a plugin hook script), which the skill offers to remove one by one (in `auto` mode only listed). An existing `STATUS_ARCHIVE.md` outside `docs/` is reused instead of writing `docs/STATUS_ARCHIVE.md`, and its path is recorded as `state.archive`. A dry run (`rmt init <answers.json>`) lists what would be created; `--apply` writes it. Afterwards it prints manual steps (branch protection, `gh auth login`) and runs `rmt doctor`.

## Slash commands

The commands are skills, so every harness gets them (on Claude Code they stay namespaced `/rmt:<name>`). On Antigravity, `/goal` is a built-in host command, so invoke the session-goal skill as `/remontoire:goal` (or ask to run `rmt goal ...`). Each runs the matching `rmt` command and shows the result. Skills with side effects (`start`, `goal`, `autopilot`, `broadcast`, `coord`, `config`, `effort`, `handoff`, `land`, `welcome`) are user-invoked only: `disable-model-invocation` where the harness honours it, `agents/openai.yaml` on Codex.

- `/rmt:start <task-id> [--branch <name>] [--check "<cmd>" | --no-check]`: creates the task worktree from `PLAN.md`, claims `task-<id>` when coordination is active, and sets the session goal
- `/rmt:goal [set "<task>" [--task <t>] [--check "<cmd>"] | status | done | clear]`: `set` without `--check` offers the repo's test command as the check; after `done` it follows the printed wrap-up steps
- `/rmt:status`: runs `rmt status` for one view of usage, budget, coord board, goal, autopilot and STATUS.md line 1 (skipping Claude-only lines when `claude` is not in `hosts`)
- `/rmt:catchup`: runs `rmt status --catchup` for a short Last / Now / Next recap at the start of a session (newest handoff, git since then, goal, board); lighter than `/rmt:status`
- `/rmt:autopilot [on|off|status]`
- `/rmt:coord [status | claim <res> "<why>" | release <res> | wait <res> | with <res> ["<why>"] [--wait <s> | --no-wait] -- <cmd...> | clean]`: `clean` is `rmt coord prune`; `with` acquires (FIFO wait default 900s), auto-heartbeats, runs `<cmd...>` and releases on exit; on a protected branch it sets `COORD_WHO` when the command refuses without it
- `/rmt:land [--cleanup]`: never passes `--run`, merges or tags
- `/rmt:doctor`: runs `rmt doctor` and offers to fix each FAIL
- `/rmt:usage`: the 5h/7d line
- `/rmt:handoff`: runs `rmt handoff "<summary>"` (takes the `status-md` lock, writes up to 5 `HANDOFF <who> <YYYY-MM-DD>:` lines under line 1, replaces prior handoffs for `<who>` and rotates lines past 30 to `state.archive`, commits when allowed, releases the lock, and runs `rmt coord bye`)
- `/rmt:config [show | get <key> | set <key> <value> | unset <key>]`: with no arguments, walks through the settings by section
- `/rmt:effort [low|medium|high|off]`: sets or unsets `models.forceEffort`; with no arguments shows it

`/broadcast` and `/welcome` are described under `rmt broadcast`.

## rmt reference

`rmt <command> [args]`; commands: `usage`, `coord`, `autopilot`, `broadcast`, `land`, `init`, `doctor`, `statusline`, `budget`, `goal`, `config`, `guard-commit`, `start`, `status`, `handoff`, `help`.

### rmt start

`rmt start <task-id> [--branch <name>] [--check "<cmd>" | --no-check]`: starts a task from `state.plan` in the main checkout's working tree.

- Parses top-level IDs (`F7.1`, `M21.53`), nested subtasks (`M21.62-T1`, `M21.62 T10`), and `Task 3` items (`lib/plan.js`), and refuses with exit 1 if missing or already ticked.
- Creates a git worktree under `git.worktreeDir` from `git.base` on `<prefix><slug>` (default prefix: `feature/` in `gitflow` mode, `feat/` in `pr`/`local` modes; override with `git.branchPrefix` or `--branch <name>`).
- When `coord.enabled` is true or non-stale sessions exist on the board, ensures session identity (`hello` if unpinned on a protected branch) and claims `task-<id>` before creating the worktree (rolling back the lock on git failure).
- Sets the session goal when a session id is present (`--check` overrides `goal.check`; `--no-check` omits the check). Exit codes: `0` success, `1` task/git/lock error, `2` usage, `3` outside git repo.

### rmt status

`rmt status [--json] [--catchup]`: gathers session and repo state in a single Node invocation.

- Default: prints `STATUS.md` line 1, `usage`, `budget`, `goal`, `autopilot`, and `coord` (skips Claude-only `usage`, `budget`, and `autopilot` when `hosts` omits `claude`).
- `--catchup`: prints `STATUS.md` line 1, newest 2 `HANDOFF` lines (collected across the main checkout and active worktrees so feature-branch handoffs appear immediately), current branch, dirty files, commits since the newest handoff date, unmerged branches vs `git.base`, `git worktree list`, `goal`, and `coord`. `--json` prints structured JSON in either mode.

### rmt handoff

`rmt handoff "<text>" [--who <name>] [--keep-coord] [--no-commit]`: deterministically writes the session handoff (1–5 non-empty lines) and rotates `STATUS.md`.

- Normalizes each line to `HANDOFF <who> <YYYY-MM-DD>: <text>`, replaces any prior `HANDOFF <who>` lines (archiving them), and moves oldest lines past 30 below line 1 into `state.archive` in chronological order under the `status-md` lock.
- Commits `docs(status): handoff <who>` staging only the touched state files by path, or skips committing with a note when `--no-commit`, when `state.status` is git-ignored (e.g. `.git/info/exclude`), or when on a protected branch without `git.allowOnProtected`.
- Signs off with `rmt coord bye` unless `--keep-coord` is passed. Exit codes: `0` success, `2` usage / >5 lines / missing identity on protected branch / lock timeout, `3` outside git repo.

### rmt guard-commit

`rmt guard-commit --msg-file <file>`: the check the `commit-msg` git hook runs. Exit 2 with the reason on stderr when the commit is not allowed on a protected branch, otherwise 0; any error exits 0.

### rmt usage

Prints `5h: ...` and `7d: ...` session usage. `--json` prints the raw JSON. Exits 1 with a message on failure. During a lockout with no reading under 15 min old it prints `HTTP 429: rate-limited until HH:MM` (or the other error) and `last reading N min old: ...`, and exits 1.

### rmt coord

Multi-session coordination board. State lives in `$COORD_DIR` or `<main checkout>/.coord`. The session name is `$COORD_WHO`, else the name this session said `hello` with (pinned to the session id, so it stays the same across worktrees and the main checkout), else the branch name (characters outside `[A-Za-z0-9._-]` become `-`); `rmt broadcast ack` uses the same name; on `main`, `master` or a detached HEAD, `hello`, `bye`, `claim`, `beat`, `release`, `wait` and `with` require `$COORD_WHO`.

- `hello "<what>"`: register this session
- `bye`: drop this session, its locks and tickets
- `claim <res> "<why>"`: take a lock (exit 1 if held; refused with `queued ...; use wait` while others are queued)
- `beat <res>`: heartbeat (also refreshes this session's own entry, so it stays fresh)
- `release <res> [--force]`: release (`--force` only for `task-*`)
- `wait <res> "<why>" [s]`: FIFO queue, prints `claimed` when acquired, exit 2 on timeout
- `with <res> ["<why>"] [--wait <s> | --no-wait] -- <cmd...>`: acquire `<res>` (FIFO wait default 900 s; `--no-wait` fails immediately if held), auto-heartbeat at `ttl/3` (refreshing the session's board entry too, and printing a one-time `[rmt coord with] warning:` on heartbeat failure), run `<cmd...>` in bash (Git Bash on Windows) and release on exit or signal (on Unix, `SIGTERM` is forwarded while `SIGINT` relies on the shared foreground process group before the grace-period tree kill); diagnostics go to stderr with `[rmt coord with]`; exit codes: `64` usage, `124` wait timeout, `125` held/queued under `--no-wait`, missing `COORD_WHO`, or spawn error, otherwise the child exit code (or `128 + signal`)
- `status`: sessions, LOCK and QUEUE lines; a session with no `hello` or `beat` for `coord.staleHours` ends its line with `[STALE <N>h]`, and so does a LOCK line whose owner's session is stale (owner's hours) or has no session and no `claim` or `beat` for `coord.staleHours` (lock's hours); a lock past its own expiry shows `[STALE]`
- `prune`: remove stale sessions (local and, when the shared dir exists, every repo's) with their locks and queue tickets, then locks whose owner has no session and that had no `claim` or `beat` for `coord.staleHours`; prints `pruned <who>` per session, `pruned lock <res> (<owner>)` per lock, or `pruned nothing`. `session-brief` runs it at every session start
- `multirepo on|off|status`: switch multi-repo mode for this repo (writes only `coord.multiRepo` in the main checkout's config)

Resources: `task-<M>` never expires; `phone`, `watch`, `emu-<port>` expire after 15 minutes without a heartbeat. `coord.locks.ttl` overrides this per lock name (see Config).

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
- `done`: with a check, run it from the repo root (the worktree; the current directory outside a repo), killed with its child processes after `goal.checkTimeoutSeconds` (default 600). Exit 0 marks the goal done and prints the wrap-up steps: commit, a dated STATUS line, the handoff, then, when the goal's `--task` matches an unticked PLAN line, a step naming that line, then a ready-to-paste `rmt goal set ...` for the next unchecked PLAN.md task. On failure it prints `goal check failed (exit N): <check>`, then the check's last lines, and exits 1. Without a check it marks the goal done and prints the steps. The check runs in bash: on Windows, Git Bash (`CLAUDE_CODE_GIT_BASH_PATH`, else `C:\Program Files\Git\bin\bash.exe` or the `(x86)` path), falling back to `cmd.exe` only when none exists. A dirty tree does not block it; the steps start with the commit.
- `clear`: remove the goal

`rmt goal done` and `nextTask` use the unified `PLAN.md` subtask parser (`lib/plan.js`) to match and suggest leaf subtasks such as `M21.62-T1`. The goal is per session (same session id variables as autopilot) and lives in the autopilot directory as `<sid>.goal.json`. A hook on both hosts shows `Session goal: ...` on every prompt, tells the session to wrap up once the goal is done, and at session start without a goal nudges to set one. A request outside the goal gets a suggestion to start a new session, never a refusal. Autopilot (`gate` and the resume hook) treats a done goal as stop, so a finished session is not resumed. The printed `rmt goal set ...` line uses POSIX shell quoting (`'...'`); in PowerShell, adapt the quotes before pasting.

### rmt broadcast

Messages to every session in the repo. Also available via `/broadcast`; `/welcome` runs `welcome`.

- `byebye [minutes]`, `pause`, `resume`, `report`, `sync`, `say <text>`: send
- `status [id] [--wait [s]]`: show acks
- `ack <id> "<note>"`: acknowledge
- `welcome`: after a byebye, print one start prompt per signed-off session
- `halted`: exit 0 if the latest byebye or pause is not followed by resume

A broadcast expires after 60 minutes, a byebye after its minutes plus 30. `status --wait` exits 2 at its deadline (the byebye minutes, else 300 s, or the seconds given); when a `byebye` reaches 0 pending sessions, `status --wait` fires any configured `onNotify` and (when all worktrees are clean and pushed) `onStop` hook with `RMT_STOP_REASON=byebye`.

Add `--all` to a send (for example `/broadcast --all byebye`) to reach every repo on this machine with multi-repo mode on; from a repo with the mode off it is refused. `status`, `--wait` and `welcome` then cover the sessions of all those repos.

### rmt land

Run from a task branch worktree (`--cleanup` works from any checkout).

- `pr` and `gitflow` modes: pushes the branch and runs `gh pr create --base <base> --fill` (or reports the existing PR). With `git.merge` set to `auto` it prints the reviewer and merge steps; it does not merge.
- `local` mode: prints the `git merge --no-ff`, push and worktree-remove steps; `--run` executes them.
- `--cleanup`: remove worktrees and branches already merged into `git.base` — in `pr` and `gitflow` modes checking local strict git ancestry first and falling back to `gh pr view` for squash/remote merges (so offline cleanup still works), and in `local` mode via strict git ancestry (requiring real commits or cherry-picks in the branch reflog, skipping 0-commit and fast-forward-only branches). Also runs `git worktree prune` and removes empty or dead-pointer orphan directories under `git.worktreeDir` while preserving non-empty unregistered directories. For each merged branch it prints `PLAN TICK MISSING: ...` when the task's line in `state.plan` (read from `git.base` and `origin/<base>`, matched by the task id in the branch name such as `M21.62-T1` or `task-3`) is still unticked; the exit code stays 0. Local `--run` prints the same reminder after the merge.
- With `git.merge` `auto`, when `.claude/agents/reviewer.md` exists on the branch but not on the base (the init PR is not merged yet), the printed reviewer step says to delegate the review to a general-purpose agent whose prompt is the body of that file.

### rmt init

`rmt init <answers.json> [--apply | --render <dir>]`: dry run or apply the scaffold described above; `--render <dir>` writes the rendered template of each conflicting file into `<dir>` without touching the repo. The dry run and `--apply` also print `Duplicates of plugin pieces` when found. On a repo that already has `.remontoire.json` it prints `Already initialised`, lists missing template files and `Drift from current templates` (existing files that differ from the current templates; `--render` renders those), and `--apply` only creates the missing files; config keys it would write but the existing config lacks are listed too. Only real changes are reported. Used by `/workflow-init`.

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

### rmt doctor

Prints `OK` or `FAIL` lines for: node version, git repo, config, base branch exists locally or on `origin`, usage readability (skipped when `claude` is not in the hosts), `gh` auth (`pr` and `gitflow` modes), coord dir writability, multi-repo mode (off, or on with the shared dir), `budget` (spend against the session limit; `FAIL` when a limit is set but the spend is unmeasured, for example no status line under API billing; skipped when `claude` is not in the hosts), plugin version, plugin id (`FAIL` when Claude Code settings or `installed_plugins.json` still name the old `remontoire@` id or `remontoire:` commands; skipped when `claude` is not in the hosts), git hook (`FAIL` when the `commit-msg` hook is missing, or is another hook that does not call `rmt guard-commit`; run `rmt init`), and `onNotify` / `onStop` (appended only when configured, showing the source). Exits 1 if any check fails.

## Hooks

Claude Code hooks are registered in `hooks/hooks.json` (Copilot CLI loads the same file); Antigravity hooks are registered in root `hooks.json` passing `--antigravity`; Codex and Cursor register only `session-brief` and `session-goal` at session start, in `hooks/hooks-codex.json` and `hooks/hooks-cursor.json`, passing `--host=<id>`. All hooks fail open: any error means exit 0 with no output (Claude Code) or safe allow/`{}` JSON (Antigravity). Hooks read the config from the top level of the current checkout, so a task worktree uses the `.remontoire.json` committed on its branch.

- `guard-protected-commit` (Claude `PreToolUse(Bash|PowerShell)`; Antigravity `PreToolUse(run_command)`): denies `git commit` on a protected branch when it includes files not matched by `git.allowOnProtected` (or `git.releaseFiles` in a `chore(release)` commit), and denies `git commit -a`/`--all` there while tracked files have unstaged changes (stage by path instead, so one session never commits another's edits). Merge commits (while `MERGE_HEAD` exists) are allowed.
- `session-brief` (every host, `SessionStart`; the `Models:` and override lines only on Claude Code and Antigravity): prints STATUS line 1, the `HANDOFF` lines among the next 30 (handoff lines must start with `HANDOFF <session-name>:` to be picked up, and `/welcome` matches them by session name), configured `Models:` / `forceEffort` override, recent handoffs, coord board, and merged worktrees. Before the board it runs `rmt coord prune` and lists what it removed.
- `session-end` (Claude `SessionEnd`): runs `rmt coord bye` as the name this session pinned with `rmt coord hello`, releasing its locks and queue tickets. It does nothing for subagents, without a pin, or when the session ends through `/clear` or `/resume`.
- `broadcast-inbox` (Claude `SessionStart`, `UserPromptSubmit`, `PostToolUse`, `Stop` async; Antigravity `SessionStart`, `PreInvocation`, `Stop` synchronous; on Stop it checks once and answers `continue` when a message waits): delivers `rmt broadcast` messages.
- `effort-override` (Antigravity `PreToolUse(invoke_subagent)`): rewrites the `Model` argument when `models.forceEffort` (or `RMT_FORCE_EFFORT`) is set.
- `usage-context` (Claude `PreToolUse(Agent)`, `UserPromptSubmit`): enforces `models.forceEffort` on `Agent` launches (except `web-fetch`), adds current session usage on every `Agent` launch and on prompts carrying `<task-notification>` or `Subagent hand-back`, and with a config appends usage rules and denies launches at or above `usage.denyAgentAt` (or `autopilot.pause5h` while autopilot is on); with autopilot on and usage permanently unreadable it denies every launch, naming the reason. While the usage endpoint fails temporarily it advises short tasks, then denies launches, then (autopilot) asks for a pause that the Stop hook resumes. With a session budget it warns at `usage.budgetWarnAt` of the limit and denies new `Agent` launches at the limit with a wrap-up instruction. On prompts, a spent budget or a lockout only adds text; only `Agent` launches are denied.
- `cache-keepalive` (Claude `UserPromptSubmit`, `Stop`): wakes an idle session with background work or session crons pending before the prompt cache expires (`keepalive.seconds`), at most `keepalive.maxWakes` times in a row (default 3, `0` turns it off). Under API billing (5-minute cache TTL) it stays quiet unless `KEEPALIVE_SECONDS` or `keepalive.seconds` in the config file is set explicitly. The live-update monitors Claude Code arms on every artifact publish do not count as pending work. The wake message lists the pending tasks (up to five) and tells the agent to stop any it no longer needs with TaskStop, so a forgotten polling loop is cleaned up instead of keeping the session awake. The Stop hook times out at 3600 s, so values above that never wake.
- `autopilot-resume` (Claude `UserPromptSubmit`, `Stop`): when autopilot is on, resumes the session after the 5h reset; it does not resume a session whose budget is spent or whose goal is done.
- `autopilot-compact` (Claude `PreCompact`, `SessionStart`): with autopilot on in the main session, steers the compaction summary (keep the latest handoff, current plan step, running workers, goal, last commit) and after a compaction prints a reload prompt with STATUS line 1 and the latest handoff.
- `session-goal` (Claude `UserPromptSubmit`, `SessionStart`; Antigravity `SessionStart`, `PreInvocation`; Codex, Cursor and Copilot `SessionStart` only): shows the session goal on every prompt, the wrap-up instruction once it is done, and at session start without a goal a nudge to set one.
- `stop-notify` (Claude `Stop` synchronous; Antigravity `Stop` synchronous): evaluates local-only `onNotify` and gated `onStop` shell commands for `blocked`, `all_done`, `weekly`, `budget`, and `goal` (`byebye` fires from `rmt broadcast status --wait`), deduplicated independently per session/repo.

## Config: .remontoire.json

Missing file or keys mean defaults. A file that is not valid JSON, or not an object, counts as missing (hooks go quiet and `rmt doctor` reports `FAIL config`), and a key of the wrong type falls back to its default. `.remontoire.json` at the repo root is preferred; `.claude/remontoire.json` is supported as a fallback when `.remontoire.json` is absent. Written by `/workflow-init`; edit it by hand, with `rmt config` or with `/rmt:config`. In a repo without this file, `guard-protected-commit`, `effort-override`, `autopilot-resume`, `autopilot-compact`, `broadcast-inbox`, `session-brief` and `session-goal` do nothing; in Claude Code, `usage-context` still adds the usage line (without rules text or autopilot notes) and `cache-keepalive` still runs with its default interval (except under API billing unless `KEEPALIVE_SECONDS` is set).

```json
{
  "version": 1,
  "hosts": ["claude", "antigravity"],
  "git": {
    "mode": "pr",
    "base": "main",
    "protected": ["main"],
    "allowOnProtected": [],
    "merge": "human",
    "worktreeDir": "worktrees",
    "releaseFiles": [],
    "branchPrefix": ""
  },
  "usage": { "contextAt": [50, 80, 90], "denyAgentAt": 90, "wrapUpAt": 95, "sessionUsd": 5, "sessionPct": 0, "budgetWarnAt": 0.8 },
  "autopilot": { "pause5h": 80, "stop7d": 90, "padSeconds": 120, "compactAt": 60 },
  "keepalive": { "seconds": 3300, "maxWakes": 3 },
  "coord": { "enabled": false, "multiRepo": false, "staleHours": 12, "locks": { "shared": ["phone", "watch", "emu-*"], "local": [], "ttl": {} } },
  "goal": { "check": "", "checkTimeoutSeconds": 600 },
  "models": {
    "low": "haiku",
    "medium": "sonnet",
    "high": "opus",
    "forceEffort": "",
    "antigravity": { "low": "flash", "medium": "inherit", "high": "pro" }
  },
  "state": { "status": "STATUS.md", "questions": "QUESTIONS.md", "plan": "PLAN.md", "archive": "docs/STATUS_ARCHIVE.md" }
}
```

- `version`: config schema version. A file newer than the plugin makes `rmt doctor` fail.
- `hosts`: list of `claude`, `antigravity`, `codex`, `cursor`, `copilot` (`rmt config set hosts claude,codex`). It decides what `/workflow-init` scaffolds; at run time only `rmt doctor` reads it (without `claude` it skips the `usage`, `budget` and `plugin id` lines). `host` (`"both"`, `"claude"`, `"antigravity"`) is the older key: still read, never rewritten, and `hosts` wins when both are present. `rmt init` writes `hosts`.
- `git.mode`: `pr`, `local` or `gitflow`. `git.merge`: `human` or `auto`. `/workflow-init` sets `git.protected` to the base branch, plus `main` in `gitflow`.
- `git.base`: base branch. `git.protected`: branches where commits are guarded. `git.allowOnProtected`: globs of files allowed there. `git.releaseFiles`: globs allowed in a `chore(release)` commit.
- `git.worktreeDir`: where task worktrees live. `git.branchPrefix`: branch prefix used by `rmt start` (`""` defaults to `"feature/"` in `gitflow` and `"feat/"` in `pr`/`local`).
- `usage.contextAt`: three percentages quoted in the usage rules text (the second and third are the "hand off only short tasks" and "launch nothing new" levels); with autopilot off, usage above the second and below `usage.wrapUpAt` also adds a line asking the session to suggest a new session. They deny nothing themselves. `usage.denyAgentAt`: 5h percentage at which agent launches are denied. `usage.wrapUpAt`: 5h percentage quoted as the "wrap up" level in the rules text (default 95).
- `usage.sessionUsd`: per-session spend estimate limit in USD under API billing (default 5, `0` = off). `usage.sessionPct`: per-session limit as a percent of the 5h window otherwise (default 0 = no budget). `usage.budgetWarnAt`: fraction of the limit at which hooks warn (default 0.8).
- `autopilot.pause5h`, `autopilot.stop7d`, `autopilot.padSeconds`: 5h pause threshold, weekly stop threshold, extra seconds to wait after the reset.
- `autopilot.compactAt`: context-used percentage (default 60, `0` = off) at which an autopilot main session is asked to write the STATUS handoff and commit before compaction.
- The usage thresholds (`usage.contextAt`, `usage.denyAgentAt`, `usage.wrapUpAt`, `autopilot.pause5h`, `autopilot.stop7d`) take any number; `100` means run to the limit.
- `keepalive.seconds`: idle time before a keepalive wake (default `3300`; keep under the 3600 s Stop hook timeout). Under API billing the hook stays quiet unless this is set explicitly here or in `KEEPALIVE_SECONDS`.
- `keepalive.maxWakes`: most keepalive wakes in a row; a prompt of yours resets the count. `0` turns the keepalive off.
- `coord.enabled`: have `rmt start` always claim `task-<id>` even when no other session is on the board yet (default `false`; active sessions on the board also activate claiming). `coord.multiRepo`: share device locks and allow `--all` broadcasts with other opted-in repos on this machine (default `false`). `coord.locks.shared` (globs, default `phone`, `watch`, `emu-*`) names the shared locks; `coord.locks.local` lists repo-only lock names for agents. `coord.staleHours` (default `12`, `0` = never) is the age after which a session that ran no `hello` or `beat` counts as a ghost: it is marked `[STALE <N>h]`, listed as `stale` (not pending) by `rmt broadcast status`, and removed by `rmt coord prune`.  `coord.locks.ttl` (object, default `{}`) maps lock-name globs to an expiry in seconds (`0` = never expires), first match in key order, e.g. `{ "db-*": 0, "emu-*": 60 }`; the value is decided when the lock is claimed, from the claimant repo's config, and stored in the lock, so shared locks stay consistent across repos. Without a match `task-*` never expires and others use `COORD_TTL` or 900 s. `rmt init` always writes `coord.multiRepo` and the default `coord.locks` (`shared`, `local`, `ttl`) into the new file.
- `goal.check`: default `--check` command used by `rmt start` when neither `--check` nor `--no-check` is passed (default `""`). `goal.checkTimeoutSeconds`: how long `rmt goal done` lets the check run before killing it and its child processes (default 600).
- `models`: 3-tier effort routing (`low`, `medium`, `high`) for Claude Code (`models.{low,medium,high}`) and Antigravity (`models.antigravity.{low,medium,high}`). Setting `models.forceEffort` to `"low"`, `"medium"`, or `"high"` overrides all delegated tiers via hooks.
- `state`: file names of the status, questions and plan files, and `state.archive` (default `docs/STATUS_ARCHIVE.md`), where AGENTS.md moves old STATUS lines. `rmt init` always writes `state.archive`: the path of an existing `STATUS_ARCHIVE.md` it found outside `docs/`, else the default.

### Local-only hooks: .remontoire.local.json and ~/.remontoire/config.json

Never committed to `.remontoire.json`; `.remontoire.local.json` is only read when untracked and git-ignored (a tracked or unignored copy is ignored for security and flagged by `rmt doctor`). Each resolves independently to a shell command string (via Git Bash on Windows, 30 s per-command timeout within a 75 s Stop hook budget, fail-open):

- `onNotify`: `RMT_ON_NOTIFY` > `<main checkout>/.remontoire.local.json` (`"onNotify"`) > `~/.remontoire/config.json` (`"onNotify"`). Fires ungated (never in subagents), passing `RMT_STOP_REASON` (`blocked`, `all_done`, `weekly`, `budget`, `goal`, `byebye`), `RMT_REPO`, `RMT_SESSION_ID`, `RMT_DIRTY` (`0`/`1`), and `RMT_OTHER_SESSIONS`.
- `onStop`: `RMT_ON_STOP` > `<main checkout>/.remontoire.local.json` (`"onStop"`) > `~/.remontoire/config.json` (`"onStop"`). Passes `RMT_STOP_REASON`, `RMT_REPO`, and `RMT_SESSION_ID`, and requires all 4 safety gates: (1) main session only (never subagents), (2) no pending background tasks or session crons (`fullyIdle !== false` on Antigravity), (3) last active session on the local + shared coord board or hook session state (`busy` / autopilot on), or `byebye` all-acked, and (4) every existing worktree in `git worktree list` is clean and has zero unpushed commits against `origin`.
- Deduplication is tracked separately for `onNotify` and `onStop`: session triggers (`goal`, `budget`, `weekly`) in `<AUTOPILOT_DIR>/<sid>.onnotify`/`.onstop`, repo-wide triggers (`blocked`, `all_done`, `byebye`) in `<coordDir>/onnotify.json`/`onstop.json`.

## Environment variables

Read by `lib/` and `hooks/`:

- `RMT_FORCE_EFFORT`: override `models.forceEffort` (`low`, `medium`, or `high`).
- `RMT_SESSION_ID`, `CLAUDE_CODE_SESSION_ID`, `ANTIGRAVITY_CONVERSATION_ID`: session identifier for autopilot and default broadcast name.
- `RMT_NO_KEYCHAIN`: on macOS, skip the Keychain fallback for usage credentials.
- `RMT_USAGE_CACHE`: usage cache file (default in the OS temp dir). `RMT_USAGE_URL`: usage endpoint (default `https://api.anthropic.com/api/oauth/usage`).
- `CLAUDE_CONFIG_DIR`: Claude config directory for credentials and settings (default `~/.claude`).
- `CLAUDE_CODE_GIT_BASH_PATH`: Git Bash used by `rmt statusline -- '<cmd>'`, `rmt goal done`, and `rmt coord with` on Windows.
- `RMT_USAGE_JSON` (also `AUTOPILOT_USAGE_JSON`): fixed usage JSON instead of a network call (testing).
- `RMT_GH`, `RMT_GH_TIMEOUT_MS`: `gh` executable (default `gh`) and timeout (default 8000).
- `COORD_DIR`, `COORD_WHO`, `COORD_TTL`, `COORD_POLL`, `COORD_KILL_GRACE_MS`: coordination state dir, session name, lock TTL in seconds, wait poll interval in seconds (default 10), Unix grace period in ms before `rmt coord with` force-kills the process tree (default 2000).
- `RMT_SHARED_DIR`: shared directory for multi-repo mode (default `~/.remontoire/coord`).
- `AUTOPILOT`: set to `1` to force autopilot on. `AUTOPILOT_DIR`, `AUTOPILOT_5H`, `AUTOPILOT_7D`, `AUTOPILOT_PAD_SECONDS`: override the flag directory and the config limits.
- `BROADCAST_DIR`, `BROADCAST_STATE`, `BROADCAST_POLL_SECONDS`: broadcast storage, hook state and poll interval (default 5).
- `KEEPALIVE_DIR`, `KEEPALIVE_SECONDS`, `KEEPALIVE_MAX_WAKES`, `KEEPALIVE_DEBUG`: keepalive state dir, interval override, wake cap override (`0` = off), debug log.
- `RMT_ON_NOTIFY`, `RMT_ON_STOP`, `RMT_NOTIFY_TIMEOUT_MS`: local `onNotify` / `onStop` command overrides and execution timeout in ms (default 30000).

## macOS Keychain note

`rmt usage` reads your Claude Code OAuth token from `~/.claude/.credentials.json` (`$CLAUDE_CONFIG_DIR/.credentials.json` when set). On macOS Claude Code keeps credentials in the Keychain instead, so when that file is missing `rmt` runs `security find-generic-password -s "Claude Code-credentials" -w` and reads `claudeAiOauth.accessToken` from the result. macOS may show a Keychain access prompt. Set `RMT_NO_KEYCHAIN=1` to disable the lookup; usage then reports no data and the usage-based hooks stay silent.

## Development

`npm test` (`node scripts/run-tests.js`) runs `node --test` and fails on any Node warning.

## License

MIT
