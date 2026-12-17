# 8. Troubleshooting

Start with `rmt doctor`. It checks the things that most often go wrong and prints one line each. This page explains every line, then covers problems that doctor does not catch.

## rmt doctor line by line

```
rmt doctor
```

Each line starts with `OK` or `FAIL`. The command exits 1 if any line fails. Some lines are skipped when they do not apply.

```
OK   node: 20.11.1
OK   git repo: /home/you/acme-api
OK   config: mode pr
OK   base branch: main
OK   usage: readable
OK   budget: pct 3.2 pts/10 pts (estimate)
OK   gh: authenticated
OK   coord dir: /home/you/acme-api/.coord
OK   plugin version: 1.7.1
OK   plugin id: rmt
OK   git hook: /home/you/acme-api/.git/hooks/commit-msg
OK   multi-repo: off
```

### node

`FAIL node: 16.20.0 (need >= 18)`. remontoire needs Node 18 or newer and nothing else from npm. Install a current Node and make sure `node --version` in the shell the host uses prints it.

### git repo

Fails when the current directory is not inside a git repository. Run it from your repo, or `git init` first (`/workflow-init` offers to).

### config

- `missing or invalid .remontoire.json, run /workflow-init`: there is no `.remontoire.json` (or `.claude/remontoire.json`) in this checkout, or it is not valid JSON. Run `/workflow-init`, or fix the syntax. In a task worktree, the file must be committed on that branch.
- `config version is newer than this plugin, update remontoire`: the file's `version` is higher than the installed plugin supports. Update the plugin.

OK shows the git mode, for example `mode pr`.

### base branch

`FAIL base branch: main does not exist, run git branch main`. `git.base` names a branch that exists neither locally nor as `origin/<base>`. Create it, or fix `git.base` ([07-configuration.md](07-configuration.md#git)). Skipped when no config was found.

### usage

Skipped when `claude` is not in `hosts`.

- `readable`: fine.
- `readable (endpoint failing, last reading N min old)`: the usage endpoint is failing but a reading under 15 minutes old exists. Marked OK; see [429 lockouts](#429-lockouts).
- `usage endpoint failing (HTTP 429), retry after HH:MM`: a temporary lockout. Wait; it clears itself. See [429 lockouts](#429-lockouts).
- `API billing (<name>): usage limits and autopilot do not apply`: you are on API billing, detected from the named variable or setting. This FAIL is expected under API billing. See [Usage unreadable, API billing](#usage-unreadable-and-api-billing).
- `no usage data; credentials path tried: ...`: no login token was found at the path shown. Log in to Claude Code with your claude.ai account. On macOS, see [macOS Keychain prompt](#macos-keychain-prompt).

### budget

Skipped when `claude` is not in `hosts`.

- `off`: no limit set (`usage.sessionUsd` or `usage.sessionPct` is `0`).
- `<mode> limit ... (no session id, spend not checked)`: you ran doctor from a plain terminal, not from inside a session, so there is no spend to check. Run it from the session to get a real answer.
- `<mode> unmeasured (usd: install the status line, rmt statusline; pct: no usage reading)`: a limit is set but there is no spend number. In `usd` mode, the status line is not recording cost: install `rmt statusline` as the status line ([05-usage-and-autopilot.md](05-usage-and-autopilot.md#rmt-statusline-set-and-wrap)), and make sure `rmt` resolves from it ([below](#rmt-not-found-from-the-status-line)). In `pct` mode, there is no 5-hour reading; fix `usage` first.
- `usd $0.42/$5.00 (estimate)`: fine.

### gh

Only checked in `pr` and `gitflow` modes. `gh not found`: install the GitHub CLI. `not authenticated, run gh auth login`: do that. `rmt land` needs it to open pull requests.

### coord dir

Fails when the coordination directory (`<main checkout>/.coord`, or `$COORD_DIR`) cannot be written. Check the permissions of the repo directory, or point `COORD_DIR` at a writable path.

### plugin version

Prints the plugin version. In Claude Code the hooks run from a cached copy of the plugin (listed in `~/.claude/plugins/installed_plugins.json`), which can lag behind the `rmt` on your PATH. The check fails when that copy has a different version (`installed plugin 0.9.0, rmt 1.0.0`), or the same version at a different commit when `rmt` runs from a git checkout (`installed plugin at ee9cb7e, rmt at ade2cd5`). Run `/plugin update rmt@remontoire` (bump the version first if you changed the code without one), then restart the session. It also fails if the plugin's own manifest cannot be read, which means a broken install: reinstall the plugin.

### plugin id

`OK plugin id: rmt`. Fails when `enabledPlugins` or permission rules in the user or repo Claude Code settings, or `installed_plugins.json`, still name the old `remontoire@` id or `remontoire:` commands. Run `/plugin uninstall remontoire@remontoire`, then `/plugin install rmt@remontoire`, and rename `remontoire:` permission rules to `rmt:`. Skipped when `claude` is not in `hosts`.

### antigravity plugin

Checks `~/.gemini/config/plugins/rmt`. Skipped when `antigravity` is not in `hosts` or when that path is absent.

- `OK antigravity plugin: <version>`: installed as a real directory matching `rmt`'s own version.
- `FAIL antigravity plugin: Antigravity skips hooks behind a link; run rmt agy install`: `~/.gemini/config/plugins/rmt` is a symlink or Windows directory junction. Run `rmt agy install` to replace the link with a real folder copy without touching its target.
- `FAIL antigravity plugin: installed <v1>, rmt <v2>; run rmt agy install`: the installed copy is out of date relative to `rmt`. Re-run `rmt agy install` to refresh it.

### git hook

`OK git hook: <path>` when the repo has a `commit-msg` hook that calls `rmt guard-commit`.

- `no commit-msg hook at <path>, run rmt init`: the hook was never installed (a repo set up before it existed shows this once). `rmt init <answers.json> --apply` installs it.
- `foreign commit-msg hook at <path> does not call rmt guard-commit, run rmt init`: another hook is there and remontoire will not overwrite it. Add `rmt guard-commit --msg-file "$1"; [ $? -ne 2 ] || exit 1` to it; `rmt init` prints the line.

The installed hook does nothing when `rmt` is not on the PATH of the shell git runs in, so when using Antigravity, Codex, Cursor or Copilot CLI (or terminals outside Claude Code), install `rmt` globally (`npm install -g remontoire`, `npm install -g github:davidsrn/remontoire` to install straight from GitHub, or `npm link` from a checkout).

### multi-repo

`off` or `on (shared dir ...)`. Fails if the shared directory (`~/.remontoire/coord`, or `$RMT_SHARED_DIR`) is not writable.

### onNotify and onStop

`local hooks` fails when `.remontoire.local.json` is tracked in git, missing from `.gitignore`/`.git/info/exclude`, or invalid JSON; untracked and git-ignored copies stay silent here for clarity. `onNotify` and `onStop` lines appear only when configured (`OK   onNotify: configured (<source>)`, `OK   onStop: configured (<source>)`). If `onStop` did not fire when expected, check the 4 gates: no active subagent, no pending background tasks or crons, no other active session (either on `.coord/sessions` or hook-tracked as busy / autopilot-on, unless `byebye` all-acked), and every existing worktree in `git worktree list` clean and pushed to `origin`.

## Antigravity hooks do nothing

Symptoms: `agy plugin list` reports `rmt` as enabled with hooks, yet no session brief, broadcast delivery, commit guard or session goal hook runs (and `rmt doctor` may print `WARN session hooks: <session>: no remontoire hook has run in this session`). Antigravity silently skips `hooks.json` when `~/.gemini/config/plugins/rmt` is a symlink or Windows directory junction instead of a real folder.

Fix: install or refresh `~/.gemini/config/plugins/rmt` as a real folder with `rmt agy install` (safe when replacing an existing junction or symlink: it removes only the link and leaves the target intact), then run `rmt doctor` to verify `OK   antigravity plugin: <version>`.

## Codex hooks do nothing

Codex does not trust bundled hooks on install. Open `/hooks` and trust the remontoire hooks; this is once per user, and a hook that changed must be trusted again. Codex support is unverified, as are Cursor and Copilot CLI; a hook that never fires on one of them is worth reporting. Codex `${PLUGIN_ROOT}` in hook commands under Windows PowerShell and Copilot CLI on Windows are unverified too. Copilot CLI older than 1.0.11 ignores the session brief.

## rmt not found from the status line

Claude Code puts an installed plugin's `bin/` on the PATH of its Bash tool, which is why `rmt` works inside the session. The status line command does not necessarily get that PATH. Symptoms: the status line shows nothing from `rmt`, and `rmt doctor` prints `FAIL budget: usd unmeasured`.

Fix: install `rmt` globally from npm (or straight from GitHub, or link it from a git checkout):

```sh
npm install -g remontoire
# or straight from GitHub:
npm install -g github:davidsrn/remontoire
```

Then open a new terminal and check that `rmt help` works there. `/workflow-init` only offers to write the status line when `rmt` is installed globally or linked; otherwise it lists this step as a manual one.

## Usage unreadable and API billing

Usage limits, autopilot and the pct budget need a claude.ai subscription login. They are unavailable when:

- `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX` or `CLAUDE_CODE_USE_FOUNDRY` is set in the environment; or
- `apiKeyHelper` is set in `~/.claude/settings.json`, the repo's `.claude/settings.json`, or `.claude/settings.local.json`; or
- no login token exists.

`rmt usage` prints the reason, for example `API billing (ANTHROPIC_API_KEY)`. Remember that an environment variable set in your shell profile applies to the whole session, even if you only meant it for another tool.

What to do: if you want subscription pacing, unset the variable or helper for that session. If you are on API billing on purpose, leave it: autopilot will refuse to start (by design, see [Fail-closed](05-usage-and-autopilot.md#fail-closed-on-api-billing)), `cache-keepalive` stays quiet unless `keepalive.seconds` or `KEEPALIVE_SECONDS` is set explicitly, and you can use the dollar budget (`usage.sessionUsd`) instead, with the status line installed.

## 429 lockouts

The usage endpoint rate-limits bursts. After a `429`, remontoire stops calling it until the time in `Retry-After` (5 minutes if absent). `rmt usage` then prints:

```
HTTP 429: rate-limited until 14:37
last reading 4 min old: 5h: 62% (resets 11-27 16:00), 7d: 34% (resets 12-02 09:00)
```

and exits 1. This is normal and temporary. Meanwhile sessions slow down in steps: short tasks only, then no new subagents, then (autopilot) a pause. The ladder is in [05-usage-and-autopilot.md](05-usage-and-autopilot.md#rate-limit-lockouts-and-the-slow-down-ladder).

To avoid lockouts:

- Install `rmt statusline` so readings come from the status line instead of the endpoint.
- Do not write scripts that call the endpoint directly. Use `rmt usage`, which goes through the cache.
- Do not run many sessions in a tight loop that each call `rmt usage` ([cache timing](05-usage-and-autopilot.md#the-cache-and-its-timings)).

If lockouts keep happening with the status line in place, delete the cache file (`rmt-usage-cache.json` in your OS temp directory, or `$RMT_USAGE_CACHE`) to clear a stuck failure state, then run `rmt usage` once.

## Windows notes

Git Bash for the wrapped status line. `rmt statusline -- '<command>'` runs your command under Git Bash, because Claude Code does and your command was probably written for it. remontoire looks at `CLAUDE_CODE_GIT_BASH_PATH`, then `C:\Program Files\Git\bin\bash.exe`, then `C:\Program Files (x86)\Git\bin\bash.exe`. If Git is installed elsewhere, set `CLAUDE_CODE_GIT_BASH_PATH`. Without Git Bash, a wrapped bash command will fail and `rmt` falls back to printing its own line.

Quoting the printed `rmt goal set` line. When `rmt goal done` succeeds, it prints a ready-to-paste `rmt goal set '...' --task '...' --check '...'` line for the next task. The quotes are POSIX shell quotes. In PowerShell, plain text between single quotes works as is, but a text containing an apostrophe is printed as `'it'\''s'`, which PowerShell does not understand. Replace `'\''` with `''` (two single quotes) before pasting, or paste it in Git Bash instead.

Goal checks and `rmt coord with` run in Git Bash on Windows. `rmt goal done` (`--check`) and `rmt coord with ... -- <cmd>` run commands in Git Bash (`CLAUDE_CODE_GIT_BASH_PATH`, then `C:\Program Files\Git\bin\bash.exe`, then `C:\Program Files (x86)\Git\bin\bash.exe`), falling back to `cmd.exe` only when Git Bash is absent, so POSIX checks such as `scripts/test.sh` or `./gradlew test` work directly.

Both `rmt` and `rmt.cmd` are on PATH for the Bash and PowerShell tools once the plugin is installed. `&&` is not available in Windows PowerShell 5.1; chain with `;`.

## macOS Keychain prompt

On macOS, Claude Code stores its login in the Keychain rather than in `~/.claude/.credentials.json`. When that file is missing, `rmt` runs `security find-generic-password -s "Claude Code-credentials" -w` to read the token, and macOS may ask you to allow access. Choose "Always Allow" to stop it asking each time.

If you would rather not allow it, set `RMT_NO_KEYCHAIN=1` in your shell profile. `rmt` then reports no usage data and the usage hooks stay silent. Doctor shows `FAIL usage: no usage data`, which is expected in that case.

## Commit blocked on a protected branch

The hook refused a `git commit`:

```
Task work is not committed on main (protected in .remontoire.json). Disallowed files: src/app.js.
Use a worktree under worktrees/main and land it with rmt land.
```

This is the design: task work goes on a branch in a worktree. The fix is to do that:

```
git worktree add worktrees/fix-login -b fix-login
```

Work and commit there, then run `rmt land` from that worktree ([03-daily-workflow.md](03-daily-workflow.md)).

If the files in question are things you do want to commit on the protected branch (docs, STATUS.md), add a glob for them to `git.allowOnProtected`. If you are mid-merge on the protected branch, the hook already lets the merge commit through. If the block surprises you because the branch should not be protected, check `git.protected` in the config you are actually reading (a worktree reads its own branch's copy).

Both `guard-protected-commit` (agent tool calls) and the git `commit-msg` hook (`rmt guard-commit`, commits in your own terminal) enforce the protected-branch rules.

## Stale sessions and locks

`rmt coord status` lists sessions and locks. A session with no `hello` or `beat` for `coord.staleHours` (12 by default) shows `[STALE <N>h]`; a lock without heartbeat past its expiry shows `[STALE]`; a lock whose owner's session is stale, or whose owner has no session and no `claim` or `beat` for `coord.staleHours`, shows `[STALE <N>h]`. Typical causes: a session that crashed, was closed on a host without the `session-end` hook, claimed without `rmt coord hello`, or said `bye` under a different name than it claimed with.

```
rmt coord status
rmt coord prune
```

`prune` removes stale sessions with their locks and queue tickets (and, when multi-repo mode is on, those of every opted-in repo), then the sessionless locks marked stale. The session brief runs it at every session start, so this usually clears itself. A lock that is not stale cannot be taken from its owner; a `task-*` lock that outlived its session can be dropped with `rmt coord release task-<M> --force`. Device locks (`phone`, `watch`, `emu-*`) expire on their own 15 minutes after the last heartbeat. Use `rmt coord with <res> ["<why>"] -- <cmd>` for long commands so the lock heartbeats automatically and releases on exit or interrupt; if holding a lock across separate steps, call `rmt coord beat <res>` every few minutes. `coord.locks.ttl` changes the expiry per lock name ([07-configuration.md](07-configuration.md#coord)).

If a session is registered under the wrong name, remember the name is `$COORD_WHO`, else the name given to `rmt coord hello` (pinned to the session id), else the branch name; on the base branch `$COORD_WHO` must be set explicitly.

## Broadcast not delivered

Check, in order:

1. Is the repo opted in? Delivery needs a `.remontoire.json` in the receiving session's checkout. Without it the hook does nothing.
2. Was the session started after the message? A session records the newest message as seen at start, so it ignores earlier ones. The session brief shows a "Last broadcast" line for context instead.
3. Has the message expired? A `byebye` lives for its minutes plus 30; everything else for 60 minutes. `rmt broadcast status` shows `expired`.
4. Is it the same coordination directory? Broadcasts are stored under `<main checkout>/.coord/broadcast`, shared by all worktrees of one repo. A different `COORD_DIR` or `BROADCAST_DIR` in one session splits them.
5. Is the session idle? On Claude Code, an idle session is woken within a few seconds by the Stop hook (`BROADCAST_POLL_SECONDS`, default 5). On Antigravity, a message is picked up at the session's next model call, and a session that has ended is not woken.
6. For `--all`, multi-repo mode must be on in the sender and in each receiving repo. From a repo with it off, `--all` is refused with a message.

`rmt broadcast status --wait` shows who acknowledged. A session shown as `stale` is a ghost, not a delivery failure: clear it with `rmt coord prune`.

## Hooks fire twice

Symptoms: the same `Session usage` or broadcast text twice, or a commit denial repeated. The repo's `.claude/settings.json` registers a hook script the plugin already registers. Run `rmt init <answers.json>` (a dry run changes nothing) and look for `Duplicates of plugin pieces`, or look for hook commands naming plugin scripts in `.claude/settings.json` yourself. Remove those entries, and any `.claude/commands/broadcast.md` or `welcome.md` copy ([06-hooks.md](06-hooks.md#duplicate-hooks)).

## Reviewer agent missing before the init PR merges

With `git.merge` set to `auto`, the reviewer step needs `.claude/agents/reviewer.md`, but in the PR that adds the scaffold the file exists only on the branch. `rmt land` detects it (present in the worktree, absent from the base and `origin/<base>`) and prints a different step 1: delegate the review to a general-purpose agent whose prompt is the body of the branch's `reviewer.md`, and let it post `PASS` or `FAIL` on the PR as usual. Once the PR is merged, later `rmt land` runs print the normal reviewer step.

## Other quick answers

- `no CLAUDE_CODE_SESSION_ID` from `rmt autopilot`, `rmt goal` or `rmt budget`: these commands are per session and need a session id. Run them from inside the session (its Bash tool), or set `RMT_SESSION_ID` yourself.
- Hooks seem to do nothing in a repo: run `rmt doctor` and look at the `config` line; most hooks are silent without a config ([06-hooks.md](06-hooks.md#a-repo-without-remontoirejson)).
- A hook error never blocks you. If a hook misbehaves, it is safe to ignore the symptom and report it; the host will carry on.
