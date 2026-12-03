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

## Commits

Use Conventional Commits, for example `fix(coord): release locks on exit`. Keep the subject under 50 characters, in the imperative.

## Changelog

For user-visible changes, add a line under `[Unreleased]` in `CHANGELOG.md`.

## More

- How the tool works: `docs/guide/`.
- Vulnerabilities: see `SECURITY.md`. Do not open a public issue.
