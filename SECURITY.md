# Security policy

## Supported versions

Only the latest minor release gets security fixes.

## Reporting a vulnerability

Report it privately through GitHub: open the Security tab, choose "Report a vulnerability", or go to https://github.com/davidsrn/remontoire/security/advisories/new.

Do not open a public issue for a vulnerability.

## Scope notes

- `rmt usage` reads the Claude Code OAuth token from `~/.claude/.credentials.json`, or from the macOS Keychain when that file is missing (skipped if `RMT_NO_KEYCHAIN` is set). It sends the token as a bearer header to `https://api.anthropic.com/api/oauth/usage` and nowhere else. Setting `RMT_USAGE_URL` replaces that URL, so only set it to a server you trust.
- Hooks run local node scripts from this package and fail open: if a hook errors, the session continues.
