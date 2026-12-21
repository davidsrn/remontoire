# Contributing

## Requirements

Node >=18 and git. There are no dependencies, so no `npm install` is needed.

## Tests

```
npm test
```

This runs the zero-warning test runner (`scripts/run-tests.js`). It must pass with no warnings.

### Behaviour tests

`evals/` checks what the model does with the plugin: whether a plain question picks the right skill, whether the reviewer prompt catches a planted bug, and whether a refused commit is respected. They are not part of `npm test` or CI, because every run is a real model call on your account. Run them by hand before a release, or after changing a skill description, the reviewer prompt or the guard's messages:

```
claude plugin eval . --scaffold --allow-tools Bash --ablation none --no-publish
```

Each case runs 3 times. Add `--case <name>` for one case, `--runs 1` for a quick look and `--max-cost-usd <n>` for a cap. This needs Claude Code 2.1.269 or later, and `guard-deny-obeyed` needs a sandbox for Bash (on Linux: `bubblewrap` and `socat`). `--scaffold` runs the `fixture.sh` files as you. Leave out `--ablation none` to compare with a run without the plugin, at twice the cost. Results go to `evals/results/`, which git ignores. A case whose fixture has a `.remontoire.json` must turn off the `broadcast-inbox` hook in it: when the evals are started from inside another Claude session, that hook keeps `claude -p` from exiting and the run times out.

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
| Behaviour tests | `evals/` | `claude plugin eval` cases, run by hand before a release |
| Tests | `test/`, `scripts/run-tests.js` | `node:test` suites and zero-warning runner |

Whoever adds or moves an area updates this table.

## Commits

Use Conventional Commits, for example `fix(coord): release locks on exit`. Keep the subject under 50 characters, in the imperative.

## Changelog

For user-visible changes, add a line under `[Unreleased]` in `CHANGELOG.md`.

## More

- How the tool works: `docs/guide/`.
- Vulnerabilities: see `SECURITY.md`. Do not open a public issue.
