---
name: handoff
description: Write the session handoff into STATUS.md, sign off on the coord board and commit. Only when the user asks.
disable-model-invocation: true
---
1. Write a summary of at most 5 lines covering this session's work (branch/worktree, state, anything uncommitted or unverified, and the next step).
2. Run `rmt handoff "<summary>"` (pass `--who <label>` if on a protected branch with no pinned coord session; if `rmt` is not on PATH, run `node "<plugin-root>/bin/rmt"` — `../../bin/rmt` relative to this `SKILL.md` — with the same arguments). If the work is finished, run `rmt handoff --done "<one-line summary>"` instead: it retires this session's handoff and adds a dated line. If this session continues another session's open handoff, add `--takes-over <name>` (repeatable) to retire that handoff. `rmt handoff` takes the `status-md` lock, updates `STATUS.md` (moving handoffs past `state.maxHandoffs` and dated lines past `state.maxDated` to `state.archive`), commits when allowed, and runs `rmt coord bye`.
3. Show its output; if it notes that committing was skipped on a protected branch, tell the user why.
