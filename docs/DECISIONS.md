# Decisions

One line each: date, decision, why.

- 2026-11-24: Plugin Stop hooks with asyncRewake work (spike: `claude -p --plugin-dir`, exit 2 re-woke the model; timeout 43200 accepted, no cap seen), so keepalive, autopilot-resume and broadcast-inbox ship in the plugin's hooks.json; the repo-local fallback is not needed. Interactive idle-wake check folded into Task 9.
- 2026-11-24: `bin/` executables are on PATH for both the Bash and PowerShell tools on Windows (`rmt` + `rmt.cmd`), so rules can say `rmt ...`.
- 2026-11-24: `dependencies: ["superpowers"]` passes `claude plugin validate` but had no visible effect under `--plugin-dir`; v0.1 does not declare it (README and /workflow-init recommend superpowers). Re-test at the Task 9 marketplace install.
- 2026-11-24: Hook commands with `${CLAUDE_PLUGIN_ROOT}` resolve on Windows with mixed separators; no path fix-up needed.
- 2026-12-12: git.mode "local" means no remote writes: rmt land never pushes and the rendered rules never tell agents to pull or push (piigex feedback F10.1).
