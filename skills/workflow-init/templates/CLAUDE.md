@AGENTS.md

## Claude Code specifics
- The main session runs on {{plannerModel}}: planning, specs, reviews and debugging stuck problems.
- Subagents on {{workerModel}} (`implementer`) do implementation; `reviewer` checks diffs and reports PASS or FAIL.
- Agent-tool subagents cannot spawn subagents; all delegation happens from the main session.
- Session usage: `rmt usage` prints the 5h/7d percentages.
