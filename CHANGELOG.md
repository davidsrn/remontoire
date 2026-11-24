# Changelog

All notable changes are documented here. The format follows Keep a Changelog.

## [0.1.0] - 2026-11-24

### Added
- `rmt` CLI (Node standard library only) with `usage`, `coord`, `autopilot`, `broadcast`, `land`, `init` and `doctor`.
- Hooks: protected-branch commit guard, usage context and agent-launch deny, cache keepalive, autopilot resume,
  broadcast inbox, session brief. All fail open.
- `/workflow-init` skill that interviews the user and scaffolds AGENTS.md, state files, worker agents, config and
  optional CI without overwriting existing files; opt-in Haiku re-reviewer.
- `/broadcast` and `/welcome` commands.
- Per-repo config `.claude/remontoire.json` with git modes `pr`, `local` and `gitflow` and merge policy `human` or `auto`.
- macOS Keychain fallback for usage credentials, disabled with `RMT_NO_KEYCHAIN`.
