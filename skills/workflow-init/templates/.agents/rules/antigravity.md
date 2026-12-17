---
trigger: always_on
---
# Antigravity notes

- AGENTS.md at the repository root is the shared rulebook and applies every turn.
- Keep main session context lean: use targeted searches instead of reading whole large files, redirect long command output to scratch files, and inspect only tails or errors.
- Delegate focused implementation and read-only reviews through `invoke_subagent` (or `/swarm` when explicit worker model pinning or shared boards are needed).
- Never take a subagent's report at face value: verify the gate (`{{testCommand}}`) yourself before ticking `PLAN.md` or landing.
- Follow `.remontoire.json` for git mode, protected branches, and effort routing (`models.antigravity` maps `low`/`medium`/`high` tiers; `models.forceEffort` is enforced via `effort-override` on `invoke_subagent`).
- Broadcasts: hooks normally deliver `rmt broadcast` messages, but check yourself too: run `rmt broadcast status` at the start of each turn, at every task boundary and while waiting on subagents. Follow any live message addressed to your coord name or to everyone, ack it with `rmt broadcast ack <id> "<note>"`, and answer a sender with `rmt broadcast say --to <sender> "<text>"`.
