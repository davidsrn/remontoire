# Changelog

All notable changes are documented here. The format follows Keep a Changelog.

## [Unreleased]

### Added
- `rmt agy install` copies the plugin's runtime files (`plugin.json`, `hooks.json`, `package.json`, `hooks/`, `lib/`, `bin/`, `skills/`, `assets/`) into `~/.gemini/config/plugins/rmt` as a real folder (staged and renamed atomically), removing any existing symlink or directory junction without touching its target, and re-running refreshes the copy. Antigravity silently skips `hooks.json` behind a symlink or junction even while `agy plugin list` shows the plugin enabled; the setup and troubleshooting guides now explain the symptom and instruct using `rmt agy install`.
- `rmt doctor` adds an `antigravity plugin` check (skipped when `antigravity` is not in `hosts` or `~/.gemini/config/plugins/rmt` is absent) that fails when the installed folder is a symlink/junction or its version differs from `rmt`'s own, pointing to `rmt agy install`.
- The Antigravity rules template (`.agents/rules/antigravity.md`) has a broadcast bullet: the agent runs `rmt broadcast status` at the start of each turn, at task boundaries and while waiting on subagents, and follows, acks and answers messages itself, so broadcasts still arrive when the host does not run the plugin hooks.
- `rmt doctor` prints a `WARN session hooks: <session>: no remontoire hook has run in this session ...` line (exit code unchanged) for each session on the coord board whose pins under `<coord dir>/sids/` all lack a `.seen`, `.base` or `.seq` file in the broadcast state dir, meaning its harness is not loading the plugin hooks (no brief, broadcasts or commit guard). When every board session has run a hook, one `OK   session hooks` line says so.
- Secret scan: the `commit-msg` git hook refuses a commit that adds a key with a known format (AWS, GitHub, Anthropic, OpenAI, private key blocks and others), and `rmt land` refuses a branch with one anywhere in its commits. The key itself is never printed. On by default, also in repos that already have the hook. `guard.secrets: false` turns it off, `guard.secretsAllow` lists globs to skip, and `rmt:allow-secret` on a line allows that line.
- `rmt land` checks the branch before it pushes or merges: `CONFLICTS:` with the base (git 2.38 or later), `BEHIND BASE:`, `TESTS SKIPPED:` for new skip or only markers and `FEWER TESTS:`. `local --run` stops on a conflict before touching the main checkout. In `pr` and `gitflow` modes it now runs `git fetch origin <base>` first.
- `rmt land --run` holds a `land` lock while it merges, when the coordination board is in use.
- `rmt status --catchup` lists task branches that conflict with the base or with each other.
- Autopilot stops waking a session that makes no progress: after one wake that changed nothing in the repo the next wake message says so, after two it does not wake it and runs `onNotify` with the reason `stalled`.
- `onNotify` also runs when a turn ends on an API error (Claude Code's `StopFailure` event), with the reason `error` and the type in `RMT_ERROR`, at most once an hour per type. Existing `onNotify` commands will see both new reasons. `onStop` never runs for them.
- `rmt report [--since <12h | 2d | date>]` shows session events, commits, PLAN ticks and open questions since a point in time.
- `rmt usage` and the status line show when the 5-hour window would fill at the pace of the last half hour, if that is before it resets.

### Changed
- Node 22 or later is required (was 18). Node 18 and 20 no longer get security fixes, and CI now tests 22 and 24. `rmt doctor` fails on older versions; nothing else checks the version.
- Hooks and `rmt` look up the repo root and the git common dir once per process instead of on every config read. A tool call in Claude Code or Antigravity used to start `git` 13 times in the `broadcast-inbox` hook alone. `http` and `https` are loaded only when usage is fetched.
- The AGENTS.md template says that its orchestration steps are for the main session: Claude Code also loads the file into subagents, which were told they are the orchestrator.
- The Claude Code worker agents (`implementer`, `reviewer`, `re-reviewer`) set `omitClaudeMd: true`, so they no longer load `CLAUDE.md` and `AGENTS.md` (Claude Code 2.1.271 or later; older versions still load them). This also leaves out `~/.claude/CLAUDE.md`. If you added project rules to `AGENTS.md` that workers need, copy them to `docs/AGENT_CONTEXT.md`.
- The reviewer agents have no 15-line reply limit any more: one line per finding, minor ones grouped.
- Worker rules (`docs/AGENT_CONTEXT.md`): run only the tests for the change while working and the full test command once at the end, and list other work noticed instead of doing it.
- The AGENTS.md template lets the main session drop a review finding that is wrong, with evidence and a line in DECISIONS.md, and says to re-run a passed gate only when the code has changed.
- A subagent that gets a message from another session is told to carry on when the request is wrong or does not fit its brief.

### Fixed
- `rmt broadcast sync` names the configured base branch (`git.base`) instead of always `main`, and does not tell sessions to pull in `local` mode.
- `/workflow-init` asks to confirm `stack` and `preTest` with the other discovered values; its flow left them out.
- The `/catchup` skill's description is valid YAML (it had an unquoted `: `), so strict parsers can load the skill.
- A working session no longer loses its locks to `rmt coord prune`. `claim`, `wait` and `with` now refresh the session's board entry like `beat` does, and the `broadcast-inbox` hook refreshes it on prompts and tool calls (at most once a minute). Before, a session older than `coord.staleHours` that never ran `beat` was pruned with its locks, even one claimed seconds earlier.
- `rmt land --run` no longer leaves the main checkout mid-merge when the merge fails: a conflict is found before merging, and any other failed merge is aborted. A merge that was already in progress is not touched.
- `rmt goal done` runs the check in the task's worktree, also when it is called from another checkout. From the main checkout it used to test the base branch, so a goal could be marked done while the task's own code failed the check.
- `claude -p` exits after its answer in a repo with a `.remontoire.json`. The `broadcast-inbox` hook kept it running for up to 12 hours, and `cache-keepalive` for up to 55 minutes when it was armed. A `claude -p` started from inside another Claude session is not recognised yet: set `RMT_DISABLED_HOOKS=broadcast-inbox,cache-keepalive` for it.
- `guard-protected-commit` also checks commands inside `sh -c`, `bash -c`, `eval`, `xargs` and `pwsh -Command`, follows `cd`, and counts files that `git add` or `git rm` stages in the same command as the commit.
- The CLAUDE.md and AGENTS.md templates no longer claim that subagents cannot spawn subagents (Claude Code allows it by default); the rule that they do not stays.

## [1.7.1] - 2026-12-17

### Fixed
- Usage is now shown on plain chat prompts: the `usage-context` hook adds the usage line once each time 5-hour usage reaches `usage.contextAt[1]`, `usage.contextAt[2]` and `usage.wrapUpAt` (80, 90 and 95 by default) per session and 5-hour window, and stays silent below the first. Before, a session that mostly talked with you could pass 90 % without a line. Hand-back prompts and autopilot sessions are unchanged.
- `SendMessage` now goes through the `usage-context` hook, so resuming a finished worker shows the usage line and rules. It is never denied (the hook cannot tell a finished worker from a running one): what would deny an `Agent` launch is added as context instead, `models.forceEffort` is not checked, and messages to other sessions (`local_...`) get nothing.

## [1.7.0] - 2026-12-17

### Added
- `rmt handoff` and `rmt land` archive older untagged handoffs of sessions that are no longer live, in the same STATUS write, and record them in `<coord dir>/handoffs.json`. Tagged handoffs, the writer's own and those of live sessions stay. New key `state.supersedeHandoffs` (default `true`) turns it off.
- A live session whose handoff is older than newer work is asked once (a direct broadcast, 24 h): `rmt handoff --done "<summary>" --keep-coord` if it is finished, `rmt broadcast ack <id> keep` if it is still open. A `keep` answer (any case, with or without trailing words) stops the archiving of that handoff; no answer and a session that has gone means it is archived.
- `rmt broadcast say --to <session> <text>` sends a message to one session (name as on the coord board; a name not on the board only warns). `rmt broadcast status` shows `to <session>` and counts only that session as pending.
- `rmt plan tick <id> [--note "<text>"] [--no-commit]` ticks exactly one open PLAN line, matched on milestone plus task, and refuses (listing the candidates with line numbers) when the id is ambiguous or the line is a parent with open subtasks, for example `T14` in two milestones. It runs under the `plan-md` lock and commits `docs(plan): tick <id>` under the same rules as `STATUS.md`. The `PLAN TICK MISSING` messages and the AGENTS.md template step 5 now point at it.
- `rmt status missed` reports work that was merged or left behind without being recorded: PLAN items with merged work that are not ticked, merged branches with no PLAN line, unmerged branches idle for `git.idleBranchDays` days (new key, default `7`, `0` turns it off), and merged worktrees that `rmt land --cleanup` keeps, with the files that block them. It only reads. Only the 200 most recent merged PRs are checked. The session brief adds one `Missed work: ...` line with the counts.
- A PLAN line marked `(merged <date> PR #N; open: <what is left>)` is listed as waiting for a manual check, and `rmt land --cleanup` and `--run` no longer print `PLAN TICK MISSING` for it.
- `rmt handoff --restore <name>` moves the newest archived handoff block of that session from `state.archive` back into STATUS.md (it cannot be combined with text, `--done` or `--takes-over`; it does not run the archiving). A restored handoff is recorded in the `restored` map of `<coord dir>/handoffs.json` (key `<name>|<date>`) and later writes do not archive it again; it leaves the brief's `Archived` line.
- The session brief adds one line for 3 days after handoffs were archived (`Archived N old handoffs on <date>: <names>`, each name once, with the `--restore` hint; several archivings within the 3 days are listed together) and one line for handoffs older than `git.idleBranchDays` days that belong to live sessions (`(asked)` marks those already asked). Both only read, and `state.supersedeHandoffs: false` turns them off.
- `rmt status missed` also lists handoffs tagged with a merged branch (`Handoffs for merged branches`), and `rmt land --cleanup` retires them even when the branch has no worktree left. A merged PR counts for a tagged handoff when the local branch tip equals the PR head or is its ancestor, or, when the branch is gone, when the PR merged on or after the handoff's date.

### Changed
- The dated line that `rmt land` and `rmt land --cleanup` write now says what landed: `<branch> landed: <summary>` (the merged PR title, else the branch's last commit subject, cut to 120 characters), or one `Landed: a (summary), b (summary)` line when one call lands several branches. A branch already named by a dated line still gets no new line.
- Every broadcast records its sender, and the sending session no longer receives its own `say` (the control commands still reach it). A `say` sent from inside an agent session now reads `Message from session <name> (another agent, not the user)` and tells the receiver to treat it as a peer's request; only a `say` run from a plain terminal still reads `Message from the user`.
- The session brief now makes its `gh pr list` call also when no worktree needs it, if `origin` exists and the plan has an open box or a branch is idle. It is still at most one call within 4 seconds, and added about 1 second where no call was made before. If the call times out there, the brief prints `Missed-work check skipped (<reason>)`; if `gh` is missing or fails, it only leaves out the PLAN count.

### Fixed
- The python stdin guard also denies python run through a variable (`$PY -`, `"$PY" -I -`), a command substitution or backticks, or ANSI-C quoting (`$'\x70'ython -`), and with options before the `-` (`python3 -u -`). `-c` and `-m` stay allowed. Lines inside heredoc bodies that start with a variable or backtick are not checked. Limits: any variable followed by a bare `-` is denied (`$EDITOR -`), and `$(a; b) x -` is not caught.
- Antigravity subagent model routing (`models.antigravity.*`, `/workflow-init`, and `effort-override`) now uses and validates `invoke_subagent`'s tier enum (`inherit`, `flash_lite`, `flash`, `pro`) instead of raw `agy models` IDs, falling back to tier defaults for older configs.
- On Antigravity, `session-goal` now injects on `PreInvocation` only at turn start (`invocationNum === 0`) instead of persisting duplicate system messages on every tool-call round.
- On Windows, `guard-protected-commit` now uses PowerShell tokenization for Antigravity `run_command` hooks, blocking backtick-escaped flags and trailing-backslash quote bypasses.
- The session brief no longer gets lost to the 15 s hook timeout in repos with many worktrees: the merged-worktree check is one batched `gh pr list` call (a worktree counts as merged only when its branch tip equals the merged PR's head) limited to 4 seconds, and when it is skipped the brief says so on one line.
- `rmt land --cleanup` uses the same batched lookup, and when it cannot complete it removes only worktrees that git proves merged and says so.
- The PLAN tick reminder finds subtasks listed flat after their parent and ids such as `T3d`, `T6b1` and `T25.2a`. A subtask with no PLAN line is reported as missing (`PLAN LINE MISSING`) instead of pointing at the parent, and a parent with open subtasks gets `PLAN OPEN` instead of "tick it now".
- Branches and `rmt start` ids with suffixed subtasks such as `M1-T3d` now use their own lock name (`task-M1-T3d`) instead of the parent's.

## [1.6.0] - 2026-12-15

### Added
- Opt-in idle wakes: `keepalive.idleWakes` (default `0`, env `KEEPALIVE_IDLE_WAKES`) makes the cache-keepalive hook also wake a session with nothing pending, at most that many times in a row. Idle wakes have their own counter, separate from `maxWakes`; a prompt of yours resets both. `maxWakes: 0` now turns off only the pending-work wakes.

### Fixed
- `rmt upgrade` works when the workflow files are kept out of git by hand (`.remontoire.json` not tracked in the base branch): it upgrades in place in the main checkout, records the template version, writes missing ignore lines to `.git/info/exclude`, and never commits or lands. It refuses when some of the files it would write are tracked.

## [1.5.0] - 2026-12-12

### Changed
- Behaviour change: `git.mode: "local"` now means no remote writes: `rmt land` no longer pushes the base branch, and the rendered AGENTS.md rules, the byebye broadcast and the usage hint no longer tell agents to pull or push. `pr` and `gitflow` are unchanged. If you relied on `rmt land` pushing the base branch in local mode, push it yourself or switch to `pr` mode; run `rmt upgrade` to refresh the rendered rules.
- The rendered AGENTS.md and docs/AGENT_CONTEXT.md document chained `testCommand` gates, `rmt goal done` as the exit-code-correct gate runner (warnings fail via tool flags, never a `tail`/`grep` pipe), a note that workers flag docs prose needing a skill pass, and, for Python stacks, the editable-install worktree pitfall (`PYTHONPATH`).
- The rendered AGENTS.md lets a third red round pass without a 4th review when the reviewer ends its report with `READY_AFTER_FIXES: <list>` (mechanical, fully specified fixes): the listed fixes are applied, the gate re-run and the fixes logged in DECISIONS.md. Any other red result still ends in `BLOCKED`.
- The commit guard denies running python on stdin (`python -`, `python3 -`) (as in `python - <<EOF`) in any repo; the agent is told to write the script to a file and run that.

### Fixed
- The commit-msg git hook no longer blocks every commit when `rmt` is on PATH but does not run (a broken or half-finished install): it prints `rmt guard skipped` with the reinstall command and lets the commit through. `rmt init` and `rmt upgrade` rewrite an older remontoire hook to this version, and `rmt doctor` reports a stale hook and an `rmt` that does not run.
- `rmt upgrade` keeps stack-specific template text (such as the Python worktree note) in repos without CI: `rmt init` now records the `stack` answer in `.remontoire.json`, and upgrade reads it before falling back to the CI workflow.
- Autopilot no longer leaves a stale pause in the session after the 5h reset: typed prompts get the usage line while autopilot is on, the pause is stored with its expiry and lifted by the next hook turn after the reset, the pause text says when it expires, and the resume wake is logged. `rmt autopilot status` now shows the pause, the next wake and the last wake.
- `rmt land` in local mode no longer reports failure when the merge succeeded but the worktree could not be removed (common on Windows when a process holds the folder); it warns, still prints the PLAN reminder and STATUS message, and exits 0.

### Added
- `state.private` keeps the workflow notes (STATUS, PLAN, QUESTIONS, archive, DECISIONS, NICE_TO_HAVE, `docs/specs/`, `docs/superpowers/`) out of git. `/workflow-init` asks `privateNotes` (default no); `rmt init` and `rmt upgrade` add the paths to `.git/info/exclude` under a `# remontoire private notes` marker (never `.gitignore`) and print the `git rm --cached` command for files that are already tracked. The rendered AGENTS.md and AGENT_CONTEXT.md then say to edit the notes in place in the main checkout, and `rmt doctor` has a `private notes` check.
- `rmt goal done` takes a `gate` coord lock around the goal check, so gates started from several worktrees run one at a time instead of overloading the machine. `rmt status` lists the holder with the other locks. Set `gate.parallel` to `true` to opt out.
- `rmt upgrade` and `/rmt:upgrade` update a repo's remontoire files to the current templates with a three-way merge, on a branch ready for `rmt land`. `rmt doctor` has a `templates` line showing the template version the repo was set up with.

## [1.4.0] - 2026-12-09

### Added
- The commit guard now denies bypassing git hooks in any repo with a `.remontoire.json`, on every branch: `git commit --no-verify` or `-n`, `git push --no-verify`, and overriding `core.hooksPath` through `git -c`, `--config-env`, `git config`, `GIT_CONFIG_KEY_<n>` or `GIT_CONFIG_PARAMETERS`, also behind `VAR=val`, `env`, `timeout`, `exec`, `nice`, `nohup` and `sudo` prefixes, git global options, abbreviated options and quoted separators. Commands from the PowerShell tool are read with PowerShell quoting.
- `hooks.disabled` config and `RMT_DISABLED_HOOKS` env var switch individual hooks off by script name.
- `guard.protectConfigs` (off by default) makes a new `guard-config` hook deny edits to existing lint and format config files (eslint, prettier, biome, ruff, flake8, stylelint, editorconfig, or your own globs).

### Fixed
- `rmt <command> --help` and `-h` print the command's usage instead of running it (`rmt land --help` used to push and open a PR).
- The protected-branch commit check now covers every `git commit` in a command, not only the first.

## [1.3.0] - 2026-12-09

### Added
- `rmt status add "<text>"` adds a dated line to `STATUS.md`; `rmt status tidy [--dry-run]` rewrites it in canonical shape and moves lines past the caps to the archive.
- `rmt handoff --done "<summary>"` closes the session's handoff as a dated line, and `--takes-over <name>` retires another session's handoff.
- Handoffs written on a task branch carry a `[<branch>]` tag.
- `rmt land` (local `--run`, `--cleanup`) retires the handoffs of the landed branch and adds a dated line.
- `rmt doctor` checks `status file` and `AGENTS.md handoff text`; `rmt doctor --agents-text` prints the replacement for the old hand-edit STATUS rules.
- Config `state.maxHandoffs` (5) and `state.maxDated` (30).

### Changed
- The `workflow-init` AGENTS.md template steps 5-6 and the coordination paragraph use the rmt commands for STATUS.md instead of hand edits; `STATUS_ARCHIVE.md` describes what rmt moves there. Existing repos get the new text from `rmt doctor --agents-text`.
- `rmt handoff` keeps at most `state.maxHandoffs` handoffs (was a 30-line total) and moves older ones to the archive; readers still accept the legacy handoff forms. In existing repos the first `rmt handoff`, `rmt status add` or `rmt land` after updating applies both caps, so older handoffs and dated lines move to the archive without running `rmt status tidy`.

## [1.2.2] - 2026-12-03

### Changed
- **Breaking (Antigravity only):** the Antigravity plugin is now named `rmt`, as on every other harness (root `plugin.json` and the `hooks.json` group). The session-goal skill is `/rmt:goal` instead of `/remontoire:goal`, and the plugin folder must be `~/.gemini/config/plugins/rmt`. To upgrade, run `agy plugin uninstall remontoire` (or remove the old link), then link the checkout as `plugins/rmt`. Config files and paths (`.remontoire.json`, `~/.remontoire/`) do not change.
- README is now a short front page; the full slash command and `rmt` reference moved to `docs/guide/09-reference.md`, and the guide gained the environment variables and `/workflow-init` details only the README had.
- CI tests Node 20, 22 and 24. Node 18 is end-of-life; `engines` still allows >=18.

### Fixed
- Docs said the usage token is read from `$CLAUDE_CONFIG_DIR/.credentials.json`; `rmt usage` always reads `~/.claude/.credentials.json` (macOS Keychain fallback).
- Docs no longer describe installing from GitHub as the way to go "before npm publish".

## [1.2.1] - 2026-12-03

### Changed
- `workflow-init` worker rules (`docs/AGENT_CONTEXT.md` and the worker agent templates): the Claude `implementer`, `reviewer` and `re-reviewer` now require every Bash call to set `description` to a 5-10 word plain-words line, never the command text; the Antigravity (`.agents/agents/`) templates gain the same rule for `run_command`'s `toolSummary`, worded to apply only when that field exists. Already-scaffolded repos see these files under `Drift from current templates` on a `/workflow-init` re-run and get the line through the approved-merge flow; project-specific agents are never touched.
- Recommend a new session: the usage rules text suggests one when 5h usage is past the hand-off threshold (`usage.contextAt` second value) and below `usage.wrapUpAt` with autopilot off, the `rmt goal done` wrap-up now says to start a new session with a continuation prompt, and local `rmt land --run` and `rmt land --cleanup` (after removing a merged worktree) print a task-landed line asking for the STATUS handoff and a new session (#11).

## [1.2.0] - 2026-12-01

### Added
- `workflow-init` worker rules (`docs/AGENT_CONTEXT.md` and the Claude `implementer`, `reviewer` and `re-reviewer` templates): describe every shell command (the Bash `description` field in Claude Code, `toolSummary` in Antigravity), never start an interpreter on stdin (`python -`), and, for the implementer, never rebase, amend or force-push an already-pushed branch.

## [1.1.1] - 2026-12-01

### Added
- `session-end` hook (Claude Code `SessionEnd`): runs `rmt coord bye` as the name the session pinned with `rmt coord hello`, so closing a session releases its locks; skipped without a pin and on `/clear` and `/resume`.
- `session-brief` runs `rmt coord prune` at session start and lists what it removed.

### Fixed
- `rmt coord status` marks a LOCK line `[STALE <N>h]` when its owner's session is stale, or when the owner has no session and the lock had no `claim` or `beat` for `coord.staleHours`; before, a `task-*` lock of a dead session looked live.
- `rmt coord prune` also removes locks whose owner has no session once they pass `coord.staleHours`, printing `pruned lock <res> (<owner>)`; before, such locks were never cleaned up.

## [1.1.0] - 2026-12-01

### Added
- `rmt start <task-id> [--branch <name>] [--check <cmd> | --no-check]` and `/rmt:start` skill: validates an unchecked `PLAN.md` task from the main checkout, claims `task-<id>` (auto-pinning session identity when `coord.enabled` is true or another live session exists), creates the task worktree and branch (`feature/<slug>` in `gitflow`, `feat/<slug>` in `pr`/`local`, or `git.branchPrefix`), and sets the session goal (`goal.check`).
- Unified `PLAN.md` subtask parser (`lib/plan.js`: `parseTaskRef`, `findLine`, `slugifyTask`, `lockNameFor`, `canonTaskId`) supporting nested subtasks (`M21.62-T1`) and `Task 3` across `rmt start`, `rmt land`, and `rmt goal done`.
- Config keys `git.branchPrefix` (default `""`), `coord.enabled` (default `false`), and `goal.check` (default `""`).
- `rmt status [--json] [--catchup]` single-shot workspace snapshot (skipping Claude-only checks when `claude` is absent from `hosts`, and aggregating catchup state in one call).
- `rmt handoff "<text>" [--who <name>] [--keep-coord] [--no-commit]`: acquires `status-md`, normalizes up to 5 lines as `HANDOFF <who> <YYYY-MM-DD>: ...`, replaces earlier same-session handoffs and archives >30-line overflow chronologically into `state.archive`, skips commit cleanly when `STATUS.md` is git-ignored or disallowed on a protected branch, and signs off with `rmt coord bye` unless `--keep-coord` is passed.
- Local-only `onNotify` and 4-gate `onStop` hooks (`hooks/stop-notify.js`, `lib/notify.js`, 75 s Stop hook timeout) for Claude Code and Antigravity, resolved from `RMT_ON_NOTIFY`/`RMT_ON_STOP` > untracked git-ignored `.remontoire.local.json` > `~/.remontoire/config.json`, triggered on `goal`, `budget`, `weekly`, `blocked`, `all_done`, and `byebye` all-acked (`rmt broadcast status --wait`), with independent session/repo deduplication, hook-based multi-session activity tracking when `coord` is off, and `rmt doctor` checks (`local hooks`, `onNotify`, `onStop`).
- `rmt coord with <res> ["<why>"] [--wait <s> | --no-wait] -- <cmd...>`: acquire a coordination lock (FIFO wait default 900 s), run `<cmd...>` with auto-heartbeat at `ttl/3` (printing a one-time `[rmt coord with] warning:` to stderr on heartbeat failure), forward `SIGTERM` on Unix while relying on the foreground process group for `SIGINT` before the grace-period tree kill, and guarantee release on exit or signal (wrapper stderr prefix `[rmt coord with]`, exit codes `64` usage, `124` timeout, `125` held under `--no-wait` or missing `COORD_WHO`, otherwise child exit code or `128 + signal`).
- `package.json` npm publish readiness (`files` allowlist, `prepublishOnly` test gate, and public package metadata) so `npm install -g remontoire` packages only runtime, plugin, skill, and guide files.

### Changed
- `/rmt:status`, `/rmt:catchup`, and `/rmt:handoff` skills now invoke `rmt status`, `rmt status --catchup`, and `rmt handoff` directly, and all skills fall back to `node "<plugin-root>/bin/rmt"` when `rmt` is not on `PATH`.
- `rmt init` now adds `.remontoire.local.json` to `.gitignore` alongside `worktrees/` and `.coord/`.
- Updated plugin manifest and package descriptions across Antigravity, Claude Code, Codex, Cursor, and Copilot CLI to a host-neutral description.
- `rmt land --cleanup` now works in `local` mode and offline via strict git ancestry (requiring real commits or cherry-picks in the branch reflog, skipping 0-commit and fast-forward-only branches), runs `git worktree prune`, and removes empty or dead-pointer orphan directories under `git.worktreeDir` while preserving non-empty unregistered directories.
- `rmt coord wait` now clamps each poll sleep to the remaining timeout instead of always sleeping the full `COORD_POLL` interval, so short timeouts return promptly at the deadline.

### Fixed
- `test/goal.test.js` now clears `ANTIGRAVITY_CONVERSATION_ID` alongside `CLAUDE_CODE_SESSION_ID` so the suite passes when run from inside an Antigravity session.
- `cache-keepalive` armed a 55-minute wake under API billing, where the prompt cache lasts 5 minutes, so the wake only cost money. It now stays quiet unless `KEEPALIVE_SECONDS` or `keepalive.seconds` in the config file is set explicitly.

## [1.0.0] - 2026-11-30

### Changed
- `/rmt:recap` is now `/rmt:catchup`, so typing `/recap` no longer competes with Claude Code's built-in command.
- AGENTS.md template: a failed goal check is fixed or reported, never bypassed with `rmt goal clear`, and background polling loops get a deadline and are stopped once their result is in (both seen in real sessions).

### Fixed
- `rmt doctor` reported `plugin version` OK while Claude Code ran the hooks from an older cached plugin copy. It now compares `installed_plugins.json` (version, then commit for a git checkout) with the CLI and fails with the update step when they differ.
- `rmt goal done` ran the check in `cmd.exe` on Windows, so POSIX checks such as `scripts/test.sh` failed with "'scripts' is not recognized"; it now runs them in Git Bash (the status line's shell lookup, moved to `lib/shell.js`), and a failing check prints `goal check failed (exit N): <check>` before its output.
- A session that moved between worktrees or into the main checkout changed its coord name with the branch, so `rmt coord beat` failed on its own lock and `rmt broadcast ack` was stored under a name the sender never counted (its `status --wait` ran to the deadline). `rmt coord hello` now pins the name to the session id, coord and broadcast use it, and `rmt coord beat` says why it failed (`<res> held by <owner>, not <who>` or `<res> not held`); `rmt broadcast ack` warns when its name is not on the board.
- `cache-keepalive` counted the live-update monitors Claude Code arms on every artifact publish as pending work, so any session that had published an artifact was woken up to `keepalive.maxWakes` times while idle.
- A `cache-keepalive` wake told the agent not to check anything, so a forgotten polling loop (`until grep ...; do sleep 5; done`) kept waking an idle session while the agent replied that nothing was running. The wake message now lists the pending tasks and tells the agent to stop the ones it no longer needs with TaskStop.
- `rmt broadcast byebye` told sessions to commit and push the handoff on `main` instead of the configured `git.base` (wrong in gitflow repos with `develop`), and now says to stage only the status file by path. `/rmt:handoff` says the same.

### Added
- `rmt land --cleanup` (and local `rmt land --run`) reminds when the merged task's PLAN line is still unticked on the base branch; `rmt goal done` names the goal's own unticked PLAN line.
- `/rmt:catchup` skill: a short start-of-session catch-up (last handoff, git since then, goal, board, next steps), on every harness.
- `keepalive.maxWakes` (default `3`, `0` turns the hook off) replaces the fixed cap of three consecutive cache-keepalive wakes; `KEEPALIVE_MAX_WAKES` overrides it.
- `cache-keepalive` counts session crons as pending work, and stores the latest Stop payload as `last` in its state file (`claude-keepalive/<session>.json` under the OS temp dir) to diagnose unexpected wakes.
- Experimental Codex, Cursor and Copilot CLI support (`.codex-plugin/`, `.cursor-plugin/`, `.plugin/`, `hooks/hooks-codex.json`, `hooks/hooks-cursor.json`): the skills, `rmt`, AGENTS.md and the state files, and the session brief and goal at session start. Not on these harnesses: the agent-side commit guard on Codex and Cursor (Copilot gets it through the shared Claude hook file, unverified), broadcast delivery, effort override, usage, autopilot, keepalive and budget. They were built from the harnesses' documentation and are unverified against the real tools; Codex `${PLUGIN_ROOT}` under Windows PowerShell and Copilot on Windows are also unverified. Gemini CLI is not supported (use Antigravity).
- Config key `hosts` (list of `claude`, `antigravity`, `codex`, `cursor`, `copilot`), settable with `rmt config set hosts claude,codex` and asked by `/workflow-init`. The older `host` key is still read and never rewritten; `hosts` wins when both are present.
- Git `commit-msg` hook installed by `rmt init` that runs the new `rmt guard-commit`, so the protected-branch rule holds on every harness and for commits typed by hand. It never overwrites a hook that is already there (it prints the line to add), and fails open when `rmt` is missing. `rmt doctor` has a new `git hook` check.
- `rmt doctor` check `plugin id`: fails when `enabledPlugins` or permission rules in the user or repo Claude Code settings, or `installed_plugins.json`, still name the old `remontoire@` id or `remontoire:` commands, and prints the uninstall/install steps.
- Slash commands `/rmt:goal`, `status`, `autopilot`, `coord`, `land`, `doctor`, `usage`, `handoff`, `config` and `effort`, each running the matching `rmt` command; `/rmt:handoff` writes the STATUS handoff under the `status-md` lock, commits it and signs off.
- `rmt config [show|get|set|unset]`: read and edit `.remontoire.json` by dotted key, with the value checked against the default type and `models.forceEffort` and `host` against their allowed values.
- `rmt init` lists duplicates of plugin pieces (repo copies of `/broadcast` and `/welcome`, hook entries in `.claude/settings.json` that run a plugin hook script); `/workflow-init` offers to remove each one, and in auto mode only lists them.
- `rmt init <answers.json> --render <dir>` writes the rendered template of each conflicting file into `<dir>` without touching the repo; `/workflow-init` uses it to propose merged versions of conflicting files for the user to approve.
- `rmt init` reuses an existing `STATUS_ARCHIVE.md` outside `docs/` instead of writing `docs/STATUS_ARCHIVE.md`, and records its path as `state.archive` (new config key, default `docs/STATUS_ARCHIVE.md`).
- CI workflow toolchain setup from the new `/workflow-init` answers `stack` (`node`, `python`, `java`) and `preTest` (a command run before the tests).

### Changed
- The slash commands are now skills under `skills/` (`/rmt:<name>` is unchanged on Claude Code), so every harness gets them. Skills with side effects are user-invoked only (`disable-model-invocation`, and `agents/openai.yaml` on Codex).
- `rmt init` writes `hosts` instead of `host` (`configFor`); `rmt doctor` skips the Claude-only checks when `claude` is not in `hosts`.
- Hooks read and write each harness's own input and output shapes through a per-host adapter in `hooks/_io.js`.
- Template `AGENTS.md`: a gate or review still red after 3 fix rounds in a row now escalates right away (blocking QUESTIONS.md entry with the gate, last findings, rounds tried and the next approach; STATUS `BLOCKED`; end the run) instead of first trying one different approach.
- `guard-protected-commit` denies `git commit -a`/`--all` on a protected branch while tracked files have unstaged changes, since in the shared main checkout those can be another session's edits; stage by path instead. Before, `-a` with only allowed files (for example a half-written STATUS.md) went through.
- AGENTS.md template: the PLAN tick and STATUS line for a task are written only after its merge is on the base branch (or, without docs on the base branch, on the task branch right before landing), never before; docs commits on the base branch take the `status-md` lock, pull, stage by path and push; task branches leave the docs alone when the base branch allows them. Before, step 5 ticked and committed before `rmt land`.
- The Claude Code plugin is now named `rmt`: slash commands are `/rmt:<name>` and the install id is `rmt@remontoire`. Existing installs: run `/plugin uninstall remontoire@remontoire` before `/plugin install rmt@remontoire` (with both installed every hook runs twice), and rename `remontoire:` permission rules to `rmt:`. Repos set up with `/workflow-init` need no changes.
- Agent templates: `re-reviewer.md` takes its model from `lowModel` instead of a hardcoded `haiku`; reviewers list every Critical or Important finding and group minor ones, staying under about 15 lines unless more serious findings do not fit; the reviewer and AGENTS.md stance lines say plainly to check before agreeing; AGENTS.md names `autopilot.pause5h`/`stop7d` instead of fixed percentages and says every lock except `task-<id>` expires after its TTL without a heartbeat.
- `rmt init` treats a repo with `.remontoire.json` (or `.claude/remontoire.json`) as initialised: it lists missing template files and drift from the current templates instead of conflicts, `--render` renders the drifted files and `--apply` only creates missing files. It also lists config keys the current `rmt init` would write that the existing config lacks (for example `coord.locks` in a pre-0.9 config).
- `rmt init` prints the settings merge note, the `.gitignore` lines and the `Would create:`/`Created:` and conflicts headings only when they would change something.
- `rmt init` always writes `coord.multiRepo`, `coord.locks` (`shared`, `local`, `ttl`) and `state.archive` into `.remontoire.json`.
- `/workflow-init` discovers `testCommand` from documented wrappers (`scripts/*test*`, commands named in the README, CONTRIBUTING, AGENTS.md and similar) before the raw build command, and discovers `stack`.
- `rmt land` with `git.merge` `auto`: when `.claude/agents/reviewer.md` is on the branch but not on the base yet, the reviewer step says to delegate the review to a general-purpose agent with the body of that file as its prompt.

## [0.9.0] - 2026-11-27

### Added
- User guide in `docs/guide/`: concepts, setup, daily workflow, coordination, usage and autopilot, hooks, configuration and troubleshooting.
- Autopilot context checkpoints: `rmt statusline` records the context used, `usage-context` asks the main session to write the STATUS handoff and commit once it passes `autopilot.compactAt` (default 60, `0` = off), and the `autopilot-compact` hook steers the compaction summary and reloads the handoff afterwards.
- `rmt statusline` fills the usage cache from the `rate_limits` Claude Code passes to the status line, so the rate-limited usage endpoint is rarely called.
- Per-lock expiry: `coord.locks.ttl` maps lock-name globs to a TTL in seconds (`0` = never expires); the value is fixed at claim time from the claimant's config and stored in the lock's owner file.
- Ghost sessions: `coord.staleHours` (default 12, `0` = never) marks sessions without a `hello` or `beat` as `[STALE <N>h]` on the board, `rmt broadcast status --wait` no longer waits for them (listed as `stale`), and `rmt coord prune` removes them with their locks and tickets.
- The session brief prints a `Lock names:` line (`coord.locks.shared` and `local`), and AGENTS.md tells agents to claim device locks and to add new names to `.remontoire.json` instead of inventing them.
- Multi-repo mode (`coord.multiRepo`, default off; `rmt coord multirepo on|off|status`, a `/workflow-init` question, a `rmt doctor` line): opted-in repos share the locks named in `coord.locks.shared` (default `phone`, `watch`, `emu-*`; `task-*` and `status-md` never) through `~/.remontoire/coord`, the board lists other repos' sessions and locks, and `rmt broadcast <cmd> --all` reaches every opted-in repo with status, acks, `--wait` and `welcome` across them.
- Usage endpoint lockouts slow work down instead of stopping it: advice to launch only short tasks, then denied `Agent` launches after 5 min, then (autopilot) a pause after 15 min that the Stop hook resumes once the endpoint answers again. `gate` sleeps until the lockout ends.
- `rmt autopilot on` accepts a temporary usage lockout, the wake after the 5h reset waits out one, and `rmt doctor` reports it instead of missing credentials.
- Usage history: each successful reading is appended to `rmt-usage-history.jsonl` next to the cache.
- `usage.wrapUpAt` (default 95) sets the "wrap up" level in the usage rules text.
- `/workflow-init auto`: no questions; every answer is the discovered or recommended value, git init, the base branch and the scaffold commit run without asking, and a closing summary lists each value with its source. It never pushes, runs `rmt land` or edits an existing file.
- Session goal: `rmt goal set|status|done|clear` keeps one goal per session with an optional check command. `rmt goal done` runs the check and prints the wrap-up steps (commit, STATUS line, handoff, next task prompt). A hook shows the goal on every prompt and nudges to set one at session start, and autopilot treats a done goal as stop. AGENTS.md "Every run" sets the goal from the picked task.
- `/workflow-init` offers to initialise a git repository (optionally with a remote) when run outside one, and ends with a commit of the files it wrote (on `chore/remontoire-init` plus `rmt land` in `pr` and `gitflow` modes).
- `/workflow-init` reads a `dev` branch as a gitflow signal like `develop`; without a remote it stays `local` and protects `main` too. `rmt init` accepts an explicit `protected` list.
- `/workflow-init` scaffolds an empty `docs/STATUS_ARCHIVE.md`; AGENTS.md moves the oldest dated STATUS.md lines there once STATUS.md has more than 30.
- `/workflow-init` asks for the session budgets (`sessionUsd`, `sessionPct`) and offers to set or wrap the Claude Code status line with `rmt statusline`; an existing project `statusLine` is kept and `rmt init` prints the manual wrap command. AGENTS.md tells agents to run `rmt budget` before a long task.
- `rmt statusline`: reads Claude Code's status line JSON, records the session's `cost.total_cost_usd` estimate and prints `rmt $<spend>/$<limit> est.` (no limit shown in `pct` mode). `rmt statusline -- '<cmd>'` wraps an existing status line, run verbatim as one argument so its quoting and pipes survive.
- `rmt budget [--json]`: the session budget (mode `usd` under API billing or `pct` of the 5h window, spend, limit, level), all estimates.
- Session budget hooks: `usage-context` warns at `usage.budgetWarnAt` (default 0.8) of the limit and denies new `Agent` launches at the limit with a wrap-up instruction. Autopilot (`gate` and the resume hook) stops on a spent budget.
- `rmt doctor` has a `budget` line, failing when a limit is set but the spend is unmeasured.
- `goal.checkTimeoutSeconds` (default 600): on timeout `rmt goal done` kills the check and its child processes.

### Changed
- Broadcast messages, `/broadcast`, `/welcome` and the usage pause text address "the user" instead of a fixed name.
- API billing detection also covers `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_FOUNDRY`, and an `apiKeyHelper` in Claude settings (user `settings.json`, project `.claude/settings.json` or `.claude/settings.local.json`).
- Autopilot fails closed when session usage cannot be read (API billing or no OAuth credentials): `rmt autopilot on` refuses, `gate` prints `stop`, and `usage-context` denies `Agent` launches with a hand-off instruction. `rmt doctor` names detected API billing.
- Usage readings are cached: reused for 3 min, and used for up to 15 min when the endpoint errors. One process fetches at a time, a `429` blocks requests until `Retry-After` (300 s default) and a 5xx or network error for 60 s. `rmt usage` reports a lockout as `HTTP 429: rate-limited until HH:MM` with the last reading.

### Fixed
- The cache keepalive message states the configured idle time instead of always "55 min".
- AGENTS.md and the byebye broadcast tell agents to start handoff lines with `HANDOFF <session-name>:`, the form the session brief and `/welcome` pick up.
- On Windows, `rmt statusline -- '<cmd>'` runs the wrapped command under Git Bash instead of cmd.exe, so bash syntax (`$VAR`, `$(...)`, single quotes, pipes) works.

## [0.1.0] - 2026-11-24

### Added
- Dual-host plugin support for Claude Code (`.claude-plugin/`, `hooks/hooks.json`) and Antigravity (root `plugin.json`, root `hooks.json`, `assets/logo.svg`, `skills/`).
- `rmt` CLI (Node standard library only) with `usage`, `coord`, `autopilot`, `broadcast`, `land`, `init` and `doctor`.
- Hooks: protected-branch commit guard, effort override, usage context and agent-launch deny, cache keepalive, autopilot resume, broadcast inbox, session brief. All fail open.
- `/workflow-init` skill that discovers `project`, `host`, test command, git mode, base and CI from the repo, asks the rest as batched pick-one questions, offers to create a missing base branch, discovers Claude models from the session and Antigravity models from `agy models` (writing `models.antigravity`), scaffolding `AGENTS.md`, design-first specs (`docs/specs/_TEMPLATE.md`), `STATUS`/`PLAN` state files, host-specific worker agents, and optional CI without overwriting existing files; opt-in low-cost re-reviewer.
- `/broadcast` and `/welcome` skills and commands.
- Per-repo config `.remontoire.json` (with `.claude/remontoire.json` fallback) supporting `host`, git modes `pr`, `local` and `gitflow`, merge policy `human` or `auto`, and 3-tier effort routing (`models` + `forceEffort` override).
- macOS Keychain fallback for usage credentials, disabled with `RMT_NO_KEYCHAIN`.
- `rmt doctor` base-branch check.
- Zero-warning test runner (`scripts/run-tests.js`) used by `npm test` and CI.

[Unreleased]: https://github.com/davidsrn/remontoire/compare/v1.7.1...HEAD
[1.7.1]: https://github.com/davidsrn/remontoire/compare/v1.7.0...v1.7.1
[1.7.0]: https://github.com/davidsrn/remontoire/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/davidsrn/remontoire/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/davidsrn/remontoire/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/davidsrn/remontoire/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/davidsrn/remontoire/compare/v1.2.2...v1.3.0
[1.2.2]: https://github.com/davidsrn/remontoire/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/davidsrn/remontoire/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/davidsrn/remontoire/compare/v1.1.1...v1.2.0
[1.1.1]: https://github.com/davidsrn/remontoire/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/davidsrn/remontoire/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/davidsrn/remontoire/compare/v0.9.0...v1.0.0
[0.9.0]: https://github.com/davidsrn/remontoire/releases/tag/v0.9.0
