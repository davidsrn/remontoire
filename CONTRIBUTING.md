# Contributing

## Requirements

Node >=18 and git. There are no dependencies, so no `npm install` is needed.

## Tests

```
npm test
```

This runs the zero-warning test runner (`scripts/run-tests.js`). It must pass with no warnings.

## Branches

Branch off `develop` as `feature/<slug>`, `fix/<slug>` or `chore/<slug>`, and open the PR into `develop`. `main` only receives release merges from `develop`.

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

## Commits

Use Conventional Commits, for example `fix(coord): release locks on exit`. Keep the subject under 50 characters, in the imperative.

## Changelog

For user-visible changes, add a line under `[Unreleased]` in `CHANGELOG.md`.

## More

- How the tool works: `docs/guide/`.
- Vulnerabilities: see `SECURITY.md`. Do not open a public issue.
