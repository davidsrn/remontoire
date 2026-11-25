# Changelog

All notable changes are documented here. The format follows Keep a Changelog.

## [Unreleased]

### Changed
- Autopilot fails closed when session usage cannot be read (API billing or no OAuth credentials): `rmt autopilot on` refuses, `gate` prints `stop`, and `usage-context` denies `Agent` launches with a hand-off instruction. `rmt doctor` names detected API billing.
- Usage readings are cached: reused for 60 s, and used for up to 15 min when the endpoint errors (for example HTTP 429), so a rate limit does not stop autopilot.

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
