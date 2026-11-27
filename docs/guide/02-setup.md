# 2. Setup

## Requirements

- Node 18 or newer. remontoire uses only the Node standard library, so there is no `npm install` step.
- git.
- The GitHub CLI (`gh`), authenticated, if you use the `pr` or `gitflow` git modes. `rmt land` uses it to open pull requests.
- Claude Code, Antigravity, or both.
- Recommended: the superpowers plugin (see [Concepts](01-concepts.md#the-superpowers-plugin)). `/workflow-init` prints a reminder if `claude plugin list` does not show it.

## Install on Claude Code

From GitHub:

```
/plugin marketplace add davidsrn/remontoire
/plugin install remontoire@remontoire
```

Or from a local checkout. Clone the repository, then:

```
/plugin marketplace add <path-to-the-checkout>
/plugin install remontoire@remontoire
```

Claude Code adds an installed plugin's `bin/` directory to the PATH of its Bash tool, so agents can call `rmt` right away. That is not true everywhere. See `npm link` below.

## Install on Antigravity

Clone the repository and load or symlink the checkout as a plugin, for example at `~/.gemini/config/plugins/remontoire` or through `.agents/plugins.json`:

```
git clone https://github.com/davidsrn/remontoire.git
```

The root `plugin.json`, `hooks.json`, `assets/logo.svg` and `skills/` are the native Antigravity entries. The [README install section](../../README.md#install) has the exact wording.

## npm link, and why

Run this once inside a checkout of the remontoire repository:

```
npm link
```

It puts `rmt` on your shell PATH. You need it in two cases:

- Claude Code with a session budget. The status line command (`rmt statusline`) is run by Claude Code outside the Bash tool, and may not have the plugin's `bin/` on its PATH. Without `npm link` the status line shows nothing from `rmt`, and `rmt doctor` reports `FAIL budget: usd unmeasured`.
- Antigravity, or any time you want to type `rmt` in your own terminal.

Run it from a git checkout, not from the installed plugin copy. A plugin reinstall replaces the installed copy and the link would break.

## Run /workflow-init

Open a session in the repository you want to set up and run:

```
/workflow-init
```

The repo should be a git repository. Outside one, the skill offers to run `git init -b main`, optionally with a remote.

### Interactive mode

The skill first reads the repo and discovers what it can: the project description, the test command, the host, the git mode and base branch, and whether to write CI. It asks you to confirm those values, then asks the rest as pick-one prompts (in Claude Code through the question tool; in plain text where the host has none). The recommended answer is always first.

What each answer changes:

| Answer | Effect |
|---|---|
| `project` | One-line description written into AGENTS.md and other templates. |
| `host` | `both` (default), `claude` or `antigravity`. Decides which host files are scaffolded. |
| `testCommand` | The gate in AGENTS.md and the command in the CI workflow. |
| `mode` | `pr` (default), `local` or `gitflow`. How work is landed. See [Daily workflow](03-daily-workflow.md#landing-work). |
| `base` | The base branch, default `main`. It becomes the protected branch. In `gitflow` mode `main` is protected as well. |
| `merge` | `human` (default) or `auto`. With `auto`, a delegated reviewer posts PASS or FAIL on the PR and the main session merges on PASS and green checks. |
| `coordination` | Include the Coordination section in AGENTS.md. Say yes if you run several sessions in this repo. |
| `multiRepo` | Share device locks and allow `--all` broadcasts with other opted-in repos. See [Coordination](04-coordination.md#multi-repo-mode). |
| `plannerModel`, `workerModel`, `lowModel` | Claude models for the high, medium and low tiers. Written to `models` in the config and into the agent files. |
| `agyHigh`, `agyMedium`, `agyLow` | The same for Antigravity, taken from `agy models`. |
| `reReviewer` | Also scaffold the cheaper `re-reviewer` agent. |
| `ci` | Write `.github/workflows/ci.yml`, which runs the test command on pull requests. |
| `docsOnProtected` | Allow docs-only commits directly on the protected branch. Always on in `local` mode. |
| `sessionUsd`, `sessionPct` | The per-session budget. See [Usage limits](05-usage-and-autopilot.md). |
| `statusLine` | Set or wrap the Claude Code status line so spend is recorded. |

The [README section](../../README.md#workflow-init) has the full numbered list.

### Auto mode

```
/workflow-init auto
```

Auto mode asks nothing. Every answer is the discovered or recommended value. If there is no git repository it runs `git init -b main` with no remote, and a missing base branch is created. It commits the scaffold, but it never pushes, adds a remote, runs `rmt land` or touches an existing file. It ends with one summary: each value and where it came from, the files created, conflicts left untouched, the commit, the manual steps and the `rmt doctor` output. Use it when the defaults are fine and you will tune `.remontoire.json` by hand afterwards.

### What gets scaffolded

- State and rules: `AGENTS.md`, `STATUS.md`, `PLAN.md`, `QUESTIONS.md`, `DECISIONS.md`, `NICE_TO_HAVE.md`.
- Docs: `docs/AGENT_CONTEXT.md`, `docs/STATUS_ARCHIVE.md`, `docs/specs/_TEMPLATE.md`.
- Config: `.remontoire.json`.
- Claude Code (`host` is `claude` or `both`): `CLAUDE.md`, which imports AGENTS.md, and `.claude/agents/` with `implementer` and `reviewer` (plus `re-reviewer` if you opted in). It also merges `Bash(rmt:*)` into `permissions.allow` in `.claude/settings.json`, so agents can run `rmt` without a prompt each time.
- Antigravity (`host` is `antigravity` or `both`): `.agents/rules/antigravity.md` and `.agents/agents/` with the same agents.
- Optionally `.github/workflows/ci.yml`.
- Two lines in `.gitignore`: `worktrees/` and `.coord/`, since task worktrees and coordination state are local.

### Conflicts are never overwritten

If a file the scaffold wants to write already exists, it is left untouched and listed as a conflict. In interactive mode the skill shows you a diff between your file and what the template would render, and you decide per file; any agreed edit is applied by hand. If `.claude/settings.json` exists but is not valid JSON it counts as a conflict too. An existing `statusLine` in the project settings is kept, and `rmt init` prints the command to wrap it by hand.

### Dry run

The skill writes your answers to a JSON file and calls `rmt init`. Without `--apply` that is a dry run: it lists what would be created and what conflicts. You can do the same yourself:

```
rmt init answers.json
rmt init answers.json --apply
```

### The commit

The skill ends by committing only the files it wrote, with the message `chore: add remontoire workflow`. In `local` mode, or in a new repository, that is on the current branch. In `pr` or `gitflow` mode with existing commits it is on a new branch `chore/remontoire-init`, because the protected-branch guard would block a commit on the base, and it offers to run `rmt land`.

### Manual steps

The skill prints what it cannot do for you: enable branch protection for the base branch on GitHub (with `merge` set to `auto`, it must not require approving reviews), run `gh auth login`, install superpowers, and run `npm link` if `rmt` is not on your PATH.

## First rmt doctor

```
rmt doctor
```

It prints one `OK` or `FAIL` line per check: node version, git repo, config, base branch, usage readability, session budget, `gh` auth (in `pr` and `gitflow` modes), coordination directory, multi-repo mode and plugin version. It exits 1 if any check fails. A fresh Claude Code setup on API billing will show a `usage` failure; that is expected, because usage limits and autopilot only apply to subscription accounts. [Troubleshooting](08-troubleshooting.md) explains each line.

## A first session

1. Open a new session in the repo. The session brief appears: STATUS line 1, which models each tier uses, recent handoffs, the coordination board and any merged worktrees to clean up. A fresh repo has `IN_PROGRESS` and no handoffs.
2. Edit `PLAN.md`. `/workflow-init` leaves one placeholder task, `M1.1 [medium]`. Replace it with a real first task, small and with a clear gate. Add more later.
3. Tell the agent which task to take. It reads STATUS line 1, the Open section of QUESTIONS.md and the unchecked PLAN items, then waits for you to pick. It will not start a task you have not chosen.
4. It sets a session goal with `rmt goal set` and, for a non-trivial task, interrogates the design with you before writing any code.
5. It delegates, verifies the gate itself, ticks the box in PLAN.md, adds a dated line to STATUS.md and lands the branch.
6. Before the session ends it writes a handoff at the top of STATUS.md.

The next page follows this loop step by step.

Next: [Daily workflow](03-daily-workflow.md).
