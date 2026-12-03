# remontoire

[![CI](https://github.com/davidsrn/remontoire/actions/workflows/test.yml/badge.svg)](https://github.com/davidsrn/remontoire/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/remontoire)](https://www.npmjs.com/package/remontoire)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

remontoire keeps AI coding agent sessions resumable, reviewable and safe to run in parallel. It is a plugin and a small CLI (`rmt`) for **Claude Code** and **Antigravity**, with experimental support for **Codex**, **Cursor** and **Copilot CLI**. State lives in plain files (`STATUS.md`, `PLAN.md`, `QUESTIONS.md`, `DECISIONS.md`), hooks enforce branch protection and usage limits, and autopilot paces long runs around the 5-hour window. It is meant to sit next to the superpowers plugin, not replace it.

A remontoire is the watch mechanism that rewinds the drive in small measured bursts; autopilot does the same around usage limits.

Requires Node >= 18 (standard library only, no npm install of dependencies) and git. `gh` is needed for the `pr` and `gitflow` modes.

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

## Install

Put `rmt` on your shell PATH first. It is what git hooks, terminals and the Claude Code status line call:

```sh
npm install -g remontoire
```

If you prefer GitHub, `npm install -g github:davidsrn/remontoire` installs the same thing, and `npm link` inside a checkout works too.

### Claude Code

```
/plugin marketplace add davidsrn/remontoire
/plugin install rmt@remontoire
```

Recommended: also install the superpowers plugin. remontoire does not bundle or copy it.

### Antigravity

Clone the repository and link it into Antigravity's plugins directory:

```sh
git clone https://github.com/davidsrn/remontoire.git
mkdir -p ~/.gemini/config/plugins
ln -s /path/to/remontoire ~/.gemini/config/plugins/remontoire
```

The Windows (PowerShell) junction command and the `.agents/plugins.json` alternative are in the [setup guide](docs/guide/02-setup.md#install-on-antigravity).

### Codex, Cursor and Copilot CLI (experimental)

These were built from each harness's documentation and not run against the real thing.

| Harness | Install |
|---|---|
| Codex | `codex plugin marketplace add davidsrn/remontoire`, then install `rmt` from `/plugins` and trust the hooks once in `/hooks` |
| Cursor | Import the repository in the dashboard (Plugins & MCPs, Import from Repo), or clone it to `~/.cursor/plugins/local/rmt` and reload the window |
| Copilot CLI | `copilot plugin install davidsrn/remontoire` (1.0.11 or later for the session brief) |

Details and what each harness gets: [setup](docs/guide/02-setup.md#install-on-codex-cursor-and-copilot-cli-experimental) and [concepts](docs/guide/01-concepts.md#five-harnesses).

## Quickstart

1. Install the plugin and `rmt` as above, then open a session in a git repository.
2. Run `/workflow-init`. It reads the repo, asks a few questions and scaffolds `AGENTS.md`, the state files, worker agents, `.remontoire.json` and a `commit-msg` git hook. `/workflow-init auto` skips the questions.
3. Run `rmt doctor` (or `/rmt:doctor`) and fix any `FAIL` line.
4. Replace the placeholder task in `PLAN.md` with a real one, then start it with `rmt start <task-id>` (or `/rmt:start <task-id>`). That creates a worktree and sets the session goal.
5. Work the task. When it is done, run `rmt goal done`, then `rmt land` to push the branch and open the pull request.
6. Before the session ends, run `rmt handoff "<summary>"` (or `/rmt:handoff`). The next session starts with a brief built from it, and `/rmt:catchup` gives a short recap.

The [setup](docs/guide/02-setup.md) and [daily workflow](docs/guide/03-daily-workflow.md) pages walk through each step.

## Commands

### rmt

Run `rmt help` for the list. Details, flags and exit codes are in the [command reference](docs/guide/09-reference.md#rmt-commands).

| Command | What it does |
|---|---|
| [`rmt start`](docs/guide/09-reference.md#rmt-start) | Start a `PLAN.md` task in a new worktree and set the goal |
| [`rmt status`](docs/guide/09-reference.md#rmt-status) | One view of usage, budget, board, goal and autopilot; `--catchup` for a recap |
| [`rmt goal`](docs/guide/09-reference.md#rmt-goal) | Set, show, finish or clear the session goal |
| [`rmt handoff`](docs/guide/09-reference.md#rmt-handoff) | Write the session handoff into `STATUS.md` |
| [`rmt land`](docs/guide/09-reference.md#rmt-land) | Open the pull request (or print the local merge steps); `--cleanup` removes merged worktrees |
| [`rmt coord`](docs/guide/09-reference.md#rmt-coord) | Sessions, locks and queues across parallel sessions |
| [`rmt broadcast`](docs/guide/09-reference.md#rmt-broadcast) | Send `byebye`, `pause`, `resume` and other messages to every session |
| [`rmt usage`](docs/guide/09-reference.md#rmt-usage) | Print the 5h and 7d usage |
| [`rmt budget`](docs/guide/09-reference.md#rmt-budget) | Show the per-session budget |
| [`rmt autopilot`](docs/guide/09-reference.md#rmt-autopilot) | Pause around the 5h limit and resume after the reset |
| [`rmt statusline`](docs/guide/09-reference.md#rmt-statusline) | Record session spend from the Claude Code status line |
| [`rmt init`](docs/guide/09-reference.md#rmt-init) | Scaffold the workflow from an answers file (used by `/workflow-init`) |
| [`rmt config`](docs/guide/09-reference.md#rmt-config) | Show and edit `.remontoire.json` |
| [`rmt doctor`](docs/guide/09-reference.md#rmt-doctor) | Check the setup |
| [`rmt guard-commit`](docs/guide/09-reference.md#rmt-guard-commit) | The check the `commit-msg` git hook runs |

### Slash commands

Each is a skill that runs the matching `rmt` command. On Claude Code they are namespaced `/rmt:<name>`; `/workflow-init` is not. All details are in the [command reference](docs/guide/09-reference.md#slash-commands).

| Command | What it does |
|---|---|
| [`/workflow-init`](docs/guide/02-setup.md#run-workflow-init) | Scaffold the workflow into the current repo |
| `/rmt:start`, `/rmt:goal`, `/rmt:handoff`, `/rmt:land` | The task loop: start, goal, handoff, land |
| `/rmt:status`, `/rmt:catchup`, `/rmt:usage`, `/rmt:doctor` | Look at state: combined view, session recap, usage line, setup check |
| `/rmt:coord`, [`/broadcast`](docs/guide/09-reference.md#rmt-broadcast), [`/welcome`](docs/guide/09-reference.md#rmt-broadcast) | Coordinate sessions; after a `byebye`, print one restart prompt per session |
| `/rmt:autopilot`, `/rmt:config`, `/rmt:effort` | Autopilot on or off, edit settings, force an effort tier |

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

## Documentation

The [user guide](docs/guide/README.md) is the full reference:

1. [Concepts](docs/guide/01-concepts.md): what remontoire is for and how the parts fit.
2. [Setup](docs/guide/02-setup.md): requirements, install on each harness, `/workflow-init`, `rmt doctor`.
3. [Daily workflow](docs/guide/03-daily-workflow.md): a session from brief to handoff.
4. [Coordination](docs/guide/04-coordination.md): locks, broadcasts, multi-repo mode.
5. [Usage limits and autopilot](docs/guide/05-usage-and-autopilot.md): budgets, lockouts, unattended runs.
6. [Hooks](docs/guide/06-hooks.md): what each hook does and when it fires.
7. [Configuration](docs/guide/07-configuration.md): `.remontoire.json` keys and environment variables.
8. [Troubleshooting](docs/guide/08-troubleshooting.md): `rmt doctor` and common problems.
9. [Command reference](docs/guide/09-reference.md): every slash command and `rmt` subcommand.

## Development

`npm test` (`node scripts/run-tests.js`) runs `node --test` and fails on any Node warning. See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request, and [SECURITY.md](SECURITY.md) to report a vulnerability.

## License

MIT, see [LICENSE](LICENSE).
