# 2. Setup

## Requirements

- Node 18 or newer. remontoire uses only the Node standard library, so there is no `npm install` step.
- git.
- The GitHub CLI (`gh`), authenticated, if you use the `pr` or `gitflow` git modes. `rmt land` uses it to open pull requests.
- One or more of Claude Code, Antigravity, Codex, Cursor and Copilot CLI.
- Recommended: the superpowers plugin (see [Concepts](01-concepts.md#the-superpowers-plugin)). `/workflow-init` prints a reminder if `claude plugin list` does not show it.

## Install on Claude Code

From GitHub:

```
/plugin marketplace add davidsrn/remontoire
/plugin install rmt@remontoire
```

Or from a local checkout. Clone the repository, then:

```
/plugin marketplace add <path-to-the-checkout>
/plugin install rmt@remontoire
```

Upgrading from the old `remontoire@remontoire` install: run `/plugin uninstall remontoire@remontoire` first, then `/plugin install rmt@remontoire`. With both installed every hook runs twice. Rename any `remontoire:` permission rules in your Claude Code settings to `rmt:`. Repos set up with `/workflow-init` need no changes.

After updating the plugin, run `/rmt:upgrade` in a repo set up earlier to bring its `AGENTS.md`, agents and other scaffolded files up to the new templates; `rmt doctor` shows which version the repo was set up with.

Optional, for finding code without grepping or reading whole files: the Greptile plugin, whose per-repo knowledge base the main session and workers can search before opening files (needs a Greptile account, and the repo is indexed on Greptile's service), or `ctags` for a local symbol index. remontoire bundles neither.

Claude Code adds an installed plugin's `bin/` directory to the PATH of its Bash tool, so agents can call `rmt` right away. That is not true everywhere. See [Global rmt](#global-rmt-npm-install--g--npm-link-and-why) below.

## Install on Antigravity

Install `rmt` first (globally or via `npm link` from a checkout), then install the plugin into Antigravity's plugins directory (`~/.gemini/config/plugins/rmt`) as a real folder:

```sh
npm install -g remontoire
rmt agy install
```

Do **not** symlink (`ln -s`) or junction (`New-Item -ItemType Junction`) `~/.gemini/config/plugins/rmt`. Antigravity silently skips `hooks.json` when the plugin folder is behind a symlink or directory junction, even while `agy plugin list` still reports the plugin as enabled with hooks — so none of the hooks (session brief, broadcast inbox, commit guard, session goal) run.

`rmt agy install` stages the plugin's runtime files (`plugin.json`, `hooks.json`, `package.json`, `hooks/`, `lib/`, `bin/`, `skills/`, `assets/`) from the running `rmt` package root and installs them atomically into `~/.gemini/config/plugins/rmt` as a real folder. If `~/.gemini/config/plugins/rmt` is already a symlink or junction, it removes only the link without touching its target. Re-run `rmt agy install` to refresh the copy after updating `rmt` (`rmt doctor` flags links and version mismatches).

The folder name must match the plugin name, `rmt`: Antigravity skips a folder with another name. Upgrading from 1.2.1 or earlier, where the Antigravity plugin was named `remontoire`: run `agy plugin uninstall remontoire` (or remove the old `plugins/remontoire` link), then run `rmt agy install`. The session-goal skill moves from `/remontoire:goal` to `/rmt:goal`. You can also register a local checkout in `.agents/plugins.json`. Root `plugin.json`, `hooks.json`, `assets/logo.svg` and `skills/` are the native Antigravity entries.

`rmt` is already on your shell `PATH` for terminals and git `commit-msg` hooks; verify with `rmt coord status` (or `where.exe rmt` / `which rmt`), then run `/workflow-init` inside a repository.

## Install on Codex, Cursor and Copilot CLI (experimental)

These three do not put the plugin's `bin/` on a PATH. Agent-invoked skills fall back to `node "<plugin-root>/bin/rmt"`, and installing `rmt` globally puts it on `PATH` for terminals and the git `commit-msg` hook:

```sh
npm install -g remontoire
# or straight from GitHub:
npm install -g github:davidsrn/remontoire
```

**Codex.**

```
codex plugin marketplace add davidsrn/remontoire
```

Then run `/plugins` in a session, pick the marketplace and install `rmt`. Codex does not trust bundled hooks on install: open `/hooks` once and trust the remontoire hooks. The trust is once per user, and a changed hook must be trusted again.

**Cursor.** There is no install-from-git command. Import the repository in the dashboard (Plugins & MCPs, Import from Repo, for a team marketplace), or clone it to `~/.cursor/plugins/local/rmt` and reload the window.

**Copilot CLI.**

```
copilot plugin install davidsrn/remontoire
```

Copilot CLI 1.0.11 or later is needed for the session brief; earlier versions ignore `sessionStart` output.

These three are experimental: they were built from each harness's documentation and not run against the real thing. Also unverified: Codex `${PLUGIN_ROOT}` in hook commands under Windows PowerShell, and Copilot CLI on Windows. Gemini CLI is not supported; use Antigravity. For what each harness gets, see [Five harnesses](01-concepts.md#five-harnesses).

## Global rmt (npm install -g / npm link), and why

Install `rmt` globally from npm (or straight from GitHub, or run `npm link` once inside a local checkout):

```sh
npm install -g remontoire
# or straight from GitHub:
npm install -g github:davidsrn/remontoire
```

It puts `rmt` on your shell PATH. Agent-invoked skills already fall back to `<plugin-root>/bin/rmt`, so you mainly need `rmt` on `PATH` in three cases:

- Claude Code with a session budget. The status line command (`rmt statusline`) is run by Claude Code outside the Bash tool, and may not have the plugin's `bin/` on its PATH. Without a global install or `npm link` the status line shows nothing from `rmt`, and `rmt doctor` reports `FAIL budget: usd unmeasured`.
- Git `commit-msg` hooks (`rmt guard-commit`), which run from git's shell environment.
- Antigravity, or any time you want to type `rmt` in your own terminal.

If using `npm link`, run it from a git checkout, not from the installed plugin copy. A plugin reinstall replaces the installed copy and the link would break.

## Run /workflow-init

Open a session in the repository you want to set up and run:

```
/workflow-init
```

The repo should be a git repository. Outside one, the skill offers to run `git init -b main`, optionally with a remote.

### Interactive mode

The skill first reads the repo and discovers what it can: the project description, the test command, the stack, the host, the git mode and base branch, and whether to write CI. For the test command it first looks for a wrapper the project documents (a `scripts/*test*` script, or a command named in the README, CONTRIBUTING, `docs/AGENT_CONTEXT.md`, `CLAUDE.md` or `AGENTS.md`) and prefers it over the raw build command. It asks you to confirm those values, then asks the rest as pick-one prompts (in Claude Code through the question tool; in plain text where the host has none). The recommended answer is always first.

What each answer changes:

| Answer | Effect |
|---|---|
| `project` | One-line description written into AGENTS.md and other templates. |
| `hosts` | Any of `claude`, `antigravity`, `codex`, `cursor`, `copilot`; the discovered list is the default (Claude Code and Antigravity, plus each of the others whose folder or instructions file the repo already has). Decides which host files are scaffolded. The older `host` key (`both`, `claude`, `antigravity`) is still read. |
| `testCommand` | The gate in AGENTS.md and the command in the CI workflow. It runs through bash, so it may chain commands (`pytest -q && mypy --strict && ruff check`); put the full gate in it. Make warnings fail with tool flags, not by piping into `tail` or `grep`, which hides the exit code. |
| `stack`, `preTest` | `stack` is `node`, `python`, `java` or `none` (discovered, you confirm it); it picks the toolchain setup in the CI workflow and, for `python`, adds the editable-install worktree note to AGENT_CONTEXT.md. `preTest` is asked only when `ci` is on; it is an optional command CI runs before the tests, such as code generation; leave it empty for none. |
| `mode` | `pr` (default), `local` or `gitflow`. How work is landed. See [Daily workflow](03-daily-workflow.md#landing-work). |
| `base` | The base branch, default `main`. It becomes the protected branch. In `gitflow` mode `main` is protected as well. |
| `merge` | `human` (default) or `auto`. With `auto`, a delegated reviewer posts PASS or FAIL on the PR and the main session merges on PASS and green checks. |
| `coordination` | Include the Coordination section in AGENTS.md. Say yes if you run several sessions in this repo. |
| `multiRepo` | Share device locks and allow `--all` broadcasts with other opted-in repos. See [Coordination](04-coordination.md#multi-repo-mode). |
| `plannerModel`, `workerModel`, `lowModel` | Claude models for the high, medium and low tiers. Written to `models` in the config and into the agent files. |
| `agyHigh`, `agyMedium`, `agyLow` | The same for Antigravity, chosen from `invoke_subagent` tiers (`inherit`, `flash_lite`, `flash`, `pro`). |
| `reReviewer` | Also scaffold the cheaper `re-reviewer` agent. |
| `ci` | Write `.github/workflows/ci.yml`, which runs the test command on pull requests. It sets up the toolchain for `stack` first: Node from `.nvmrc` (else the latest LTS), Python 3, or Java 17 (plus Gradle setup when the test command mentions gradle or the repo has `gradlew`). |
| `docsOnProtected` | Allow docs-only commits directly on the protected branch. Always on in `local` mode. |
| `privateNotes` | Keep PLAN, STATUS, QUESTIONS, DECISIONS, NICE_TO_HAVE, the archive and `docs/specs/` plus `docs/superpowers/` out of git (default no; always no in auto mode). Written as `state.private` in the config. `rmt init` adds them to `.git/info/exclude`, so they stay on this machine only, and prints `git rm --cached` for any that are already tracked. AGENTS.md, CLAUDE.md, `docs/AGENT_CONTEXT.md`, `.claude/` and `.remontoire.json` stay tracked. Worktrees do not contain the notes, so briefs give workers the absolute path in the main checkout. |
| `sessionUsd`, `sessionPct` | The per-session budget. See [Usage limits](05-usage-and-autopilot.md). |
| `statusLine` | Set or wrap the Claude Code status line so spend is recorded. |

Details the table leaves out:

- The base branch is checked first; if it does not exist the skill offers to create it. A `dev` or `develop` branch is read as `gitflow`, which protects `main` as well.
- `plannerModel`, `workerModel` and `lowModel` are offered from the session's own model list in alias form; the recommended planner is the `model` in your Claude settings. For Antigravity, `agyHigh` recommends `pro`, `agyMedium` recommends `inherit`, and `agyLow` recommends `flash`.
- `multiRepo` can be switched later with `rmt coord multirepo on|off`.
- `sessionUsd` is the per-session spend limit in USD under API billing, an estimate (default 5, `0` = off), written to `usage.sessionUsd`. `sessionPct` is the limit as a percent of the 5h window, an estimate (default 0 = no budget), written to `usage.sessionPct`.
- `statusLine` is asked on Claude hosts when `sessionUsd` is above 0: `set`, `wrap` (recommended when a status line already exists) or `skip`, written to `.claude/settings.json`. `set` and `wrap` are offered only when `rmt` is linked (`npm ls -g remontoire`); otherwise the manual steps say to run `npm link` and set it.
- `host` (`both`, `claude`, `antigravity`) in an old answers file is still read.

### Auto mode

```
/workflow-init auto
```

Auto mode asks nothing. Every answer is the discovered or recommended value. If there is no git repository it runs `git init -b main` with no remote, and a missing base branch is created. It commits the scaffold, but it never pushes, adds a remote, runs `rmt land` or touches an existing file; conflicts and duplicates are only listed. It ends with one summary: each value and where it came from, the files created, conflicts left untouched, the commit, the manual steps and the `rmt doctor` output. Use it when the defaults are fine and you will tune `.remontoire.json` by hand afterwards.

### What gets scaffolded

- State and rules: `AGENTS.md`, `STATUS.md`, `PLAN.md`, `QUESTIONS.md`, `DECISIONS.md`, `NICE_TO_HAVE.md`.
- Docs: `docs/AGENT_CONTEXT.md`, `docs/STATUS_ARCHIVE.md` (skipped when the repo already has a `STATUS_ARCHIVE.md` elsewhere, see below), `docs/specs/_TEMPLATE.md`.
- Config: `.remontoire.json`, which always includes `coord.multiRepo`, `coord.locks` and `state.archive`.
- Claude Code (`hosts` includes `claude`): `CLAUDE.md`, which imports AGENTS.md, and `.claude/agents/` with `implementer` and `reviewer` (plus `re-reviewer` if you opted in). It also merges `Bash(rmt:*)` into `permissions.allow` in `.claude/settings.json`, so agents can run `rmt` without a prompt each time.
- Antigravity (`hosts` includes `antigravity`): `.agents/rules/antigravity.md` and `.agents/agents/` with the same agents.
- Codex, Cursor, Copilot CLI: no host-specific files; they read `AGENTS.md`.
- Every host: a `commit-msg` git hook that runs `rmt guard-commit` ([Hooks](06-hooks.md#the-git-commit-msg-hook)). `rmt init` never overwrites a hook that is already there; it prints the line to add to it.
- Optionally `.github/workflows/ci.yml`.
- Three lines in `.gitignore`: `worktrees/`, `.coord/`, and `.remontoire.local.json`, since task worktrees, coordination state, and local hook overrides are machine-local.

### Conflicts are never overwritten

If a file the scaffold wants to write already exists, it is left untouched and listed as a conflict. In interactive mode the skill shows you a diff between your file and what the template would render, and you decide per file; any agreed edit is applied by hand. If `.claude/settings.json` exists but is not valid JSON it counts as a conflict too. An existing `statusLine` in the project settings is kept, and `rmt init` prints the command to wrap it by hand.

### Re-running on an initialised repo

If `.remontoire.json` (or `.claude/remontoire.json`) already exists, `rmt init` prints `Already initialised (<path> found).` and lists only what is relevant: template files that are missing (would be created), and `Drift from current templates`, the existing template files whose content differs from what the current templates render with your answers (line endings are ignored). Existing files are not conflicts in this mode and `--apply` only creates the missing ones. `rmt init <answers.json> --render <dir>` renders the drifted files so you can diff them; the skill offers the integration flow per drifted file. It also prints `Config keys missing from <path>`: keys the current `rmt init` writes that your config lacks (defaults apply until you add them with `rmt config set`). Headings and notes (settings merge, `.gitignore` lines) are printed only when they would change something.

### Integration mode for conflicts

For a repo that already has its own AGENTS.md, CLAUDE.md or similar, the skill does not just show a diff. It runs `rmt init answers.json --render <scratch dir>`, which writes what each conflicting template would render into a scratch directory (same relative paths) without touching the repo. For each file it shows the diff and proposes a merged version: your project-specific rules kept, the rmt sections added, and repo scripts swapped for their rmt equivalents. A merged version is applied only after you approve it. In auto mode this step is skipped and the conflict stays listed.

### Duplicates

If the repo carries its own copies of pieces the plugin already ships, `rmt init` prints them under `Duplicates of plugin pieces`: `.claude/commands/broadcast.md`, `.claude/commands/welcome.md`, and hook entries in `.claude/settings.json` whose command runs one of the plugin's hook scripts (or a `guard-*-commit.js`). Duplicate hooks run twice; see [Hooks](06-hooks.md#duplicate-hooks). Interactively the skill asks per item whether to remove it; removing a hook edits only that entry in `.claude/settings.json`. In auto mode they are only listed. Nothing is checked when `claude` is not in `hosts`.

### An existing status archive

If the repo already has a `STATUS_ARCHIVE.md` outside `docs/`, `rmt init` does not write `docs/STATUS_ARCHIVE.md`. It reuses the existing one, records its path as `state.archive` in `.remontoire.json` and renders AGENTS.md with that path. Put `"archive": "<path>"` in the answers file to override it.

### Dry run

The skill writes your answers to a JSON file and calls `rmt init`. Without `--apply` that is a dry run: it lists what would be created and what conflicts. You can do the same yourself:

```
rmt init answers.json
rmt init answers.json --apply
rmt init answers.json --render <dir>
```

`--render <dir>` is the conflict step above: it only writes rendered templates of the conflicting files into `<dir>`.

### The commit

The skill ends by committing only the files it wrote, with the message `chore: add remontoire workflow`. In `local` mode, or in a new repository, that is on the current branch. In `pr` or `gitflow` mode with existing commits it is on a new branch `chore/remontoire-init`, because the protected-branch guard would block a commit on the base, and it offers to run `rmt land`.

### Manual steps

The skill prints what it cannot do for you: enable branch protection for the base branch on GitHub (with `merge` set to `auto`, it must not require approving reviews), run `gh auth login`, install superpowers, and install `rmt` globally (`npm install -g remontoire`, `npm install -g github:davidsrn/remontoire`, or `npm link` from a checkout) if `rmt` is not on your PATH.

## First rmt doctor

```
rmt doctor
```

It prints one `OK` or `FAIL` line per check: node version, git repo, config, base branch, usage readability, session budget, `gh` auth (in `pr` and `gitflow` modes), coordination directory, multi-repo mode, plugin version, plugin id, Antigravity plugin (when present) and git hook, plus `onNotify` / `onStop` lines when configured locally. It exits 1 if any check fails. A fresh Claude Code setup on API billing will show a `usage` failure; that is expected, because usage limits and autopilot only apply to subscription accounts. [Troubleshooting](08-troubleshooting.md) explains each line.

## A first session

1. Open a new session in the repo. The session brief appears: STATUS line 1, which models each tier uses, recent handoffs, the coordination board and any merged worktrees to clean up. A fresh repo has `IN_PROGRESS` and no handoffs.
2. Edit `PLAN.md`. `/workflow-init` leaves one placeholder task, `M1.1 [medium]`. Replace it with a real first task, small and with a clear gate. Add more later.
3. Tell the agent which task to take. It reads STATUS line 1, the Open section of QUESTIONS.md and the unchecked PLAN items, then waits for you to pick. It will not start a task you have not chosen.
4. Run `rmt start <task-id>` (`/rmt:start`), or let the agent create the worktree and set the session goal with `rmt goal set`. For a non-trivial task, it interrogates the design with you before writing any code.
5. It delegates, verifies the gate itself, ticks the box in PLAN.md, adds a dated line to STATUS.md and lands the branch.
6. Before the session ends it writes a handoff at the top of STATUS.md with `rmt handoff` (`/rmt:handoff`).

The next page follows this loop step by step.

Next: [Daily workflow](03-daily-workflow.md).
