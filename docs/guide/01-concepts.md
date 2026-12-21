# 1. Concepts

## What remontoire is for

An AI coding agent works well for an hour and then loses the thread: the context fills up, the session ends, or a second session starts and repeats the first one's work. remontoire gives your repository a small set of conventions and tools that make agent work resumable, reviewable and safe to run in parallel.

It does this with plain files in the repo, a command line tool called `rmt`, and hooks that run inside your agent host. There is no server and no database. Everything it knows is in files you can read and commit.

The name comes from the remontoire, the small mechanism in a watch that rewinds the drive in short measured bursts. The plugin does the same for agent work: short bounded tasks, a handoff at the end of each, and pacing around usage limits.

## The moving parts

### Plain-file state

`/workflow-init` creates these files at the repo root. Agents read and write them; so do you.

| File | Role |
|---|---|
| `STATUS.md` | Line 1 is the repo state (`IN_PROGRESS`, `ALL_DONE` or `BLOCKED`). Below it, a short handoff for the next session and a dated log with one line per finished task. Older log lines move to `docs/STATUS_ARCHIVE.md`. |
| `PLAN.md` | The task checklist. Tasks can carry an effort tag: `[low]`, `[medium]` or `[high]`. |
| `QUESTIONS.md` | Escalations to you. An Open section and an Answered section. |
| `DECISIONS.md` | One line per reversible decision an agent made: date, decision, why. |
| `NICE_TO_HAVE.md` | Ideas out of scope. Agents note them here and never implement from it. |
| `AGENTS.md` | The rulebook every agent follows. [Daily workflow](03-daily-workflow.md) walks through it. |

The state files are kept short on purpose. AGENTS.md tells agents to read only line 1 and the current handoff of STATUS.md, only the unchecked items of PLAN.md, and to grep DECISIONS.md and NICE_TO_HAVE.md instead of reading them whole. That keeps each session's context small.

### Specs

Non-trivial work starts with a design document in `docs/specs/`, written from `docs/specs/_TEMPLATE.md`: intent, design, a rubric of pass/fail criteria defined before coding, edge cases and open questions. A reviewer agent reads the spec in a fresh context and answers `READY` or `NOT READY` before implementation begins. The rubric is what the finished work is graded against.

### The rmt CLI

`rmt` is the tool agents and you call from a shell. Its commands cover the day-to-day loop (`start`, `status`, `goal`, `handoff`, `land`, `budget`), coordination between sessions (`coord`, `broadcast`), usage pacing (`usage`, `autopilot`, `statusline`) and setup (`init`, `doctor`). The full list is in the [command reference](09-reference.md#rmt-commands). It needs only Node and git.

### Hooks

Hooks are small scripts the host runs at lifecycle events: session start, before a tool call, when you submit a prompt, when the agent stops. They do the things that rules in a markdown file cannot guarantee. The main ones: block commits on protected branches, print a session brief, deliver broadcast messages, warn about usage, and show the session goal. Every hook fails open: if one errors, your session carries on. See [Hooks](06-hooks.md).

### Worker agents

The main session is the orchestrator. It plans, writes specs, verifies and debugs. It delegates implementation to worker agents that `/workflow-init` scaffolds:

- `implementer`: does one task from a self-contained brief, runs the gate, commits on its task branch.
- `reviewer`: read-only. In design-check mode it answers `READY` or `NOT READY` for a spec. In code-review mode it answers `PASS` or `FAIL` for a diff.
- `re-reviewer` (optional): a cheaper reviewer for small fix rounds.

Workers do not spawn workers. All delegation happens from the main session. On Claude Code the scaffolded workers do not load `CLAUDE.md` or `AGENTS.md` (`omitClaudeMd`), so project rules they need belong in `docs/AGENT_CONTEXT.md`. Each worker reads that file first and replies in a fixed short report format.

### Effort tiers

Tasks are routed to one of three tiers, `low`, `medium` and `high`, each mapped to a model in `.remontoire.json` (`models.low`, `models.medium`, `models.high`, and `models.antigravity.*` for Antigravity). Roughly: `low` for single-file or mechanical edits, `medium` for ordinary one-to-four file tasks with a clear spec, `high` for cross-cutting design, subtle invariants and debugging after repeated failures. You can tag a task in PLAN.md or let the main session classify it. Setting `models.forceEffort` (or the `RMT_FORCE_EFFORT` variable) forces every delegated task onto one tier, and a hook enforces it.

### Five harnesses

remontoire runs on Claude Code, Antigravity, Codex, Cursor and Copilot CLI. The state files, `rmt` and `AGENTS.md` are the same everywhere. What differs is the plumbing: Claude Code uses `.claude/agents/`, `CLAUDE.md` and the hooks in `hooks/hooks.json`; Antigravity uses `.agents/agents/`, `.agents/rules/antigravity.md` and the root `hooks.json`; Codex, Cursor and Copilot read `AGENTS.md`. The `hosts` setting lists the harnesses a repo uses and decides which files `/workflow-init` scaffolds. Gemini CLI is not supported; use Antigravity.

| | Claude Code | Antigravity | Codex (experimental) | Cursor (experimental) | Copilot CLI (experimental) |
|---|---|---|---|---|---|
| Skills, `rmt`, AGENTS.md and state files | yes | yes | yes | yes | yes |
| Session brief and goal at session start | yes | yes | yes | yes | yes |
| Git `commit-msg` guard | yes | yes | yes | yes | yes |
| Agent-side commit guard | yes | yes | no | no | yes (loads the Claude hook file) |
| Broadcast delivery | yes | yes | no | no | no |
| Effort override | yes | yes | no | no | no |
| Local `onNotify` / `onStop` hooks | yes | yes | no | no | no |
| Usage, autopilot, keepalive, budget | yes | no | no | no | no |

Claude Code and Antigravity are supported and tested live. Codex, Cursor and Copilot CLI are experimental: built from their documentation and not run against the real harness. Where a feature is missing, the rule in AGENTS.md is all that applies, and the git hook is the one enforcement that does not depend on the harness (see [Hooks](06-hooks.md#the-git-commit-msg-hook)).

### The superpowers plugin

remontoire is meant to sit next to the superpowers plugin, not replace it. superpowers supplies the thinking skills: brainstorming, writing plans, test-driven development, code review. AGENTS.md points agents to `superpowers:brainstorming` and `superpowers:writing-plans` when they are installed instead of duplicating them. remontoire supplies the repo conventions, state files, enforcement and multi-session tooling. It works without superpowers, but you lose those skills. remontoire does not bundle or copy it.

## How it fits together

```mermaid
flowchart TD
    you([you]) -->|pick a task| main["main session (orchestrator)"]
    main -->|reads| state["AGENTS.md, STATUS, PLAN, QUESTIONS"]
    main -->|writes handoff, log, decisions| state
    main --> cli1["rmt start / status / goal / budget / handoff / land"]
    main --> cli2["rmt coord / broadcast"]
    cli2 --> coord[".coord/ (locks, sessions, messages)"]
    main -->|"delegates (low / medium / high tier)"| impl[implementer]
    main -->|delegates| rev[reviewer]
    impl --> branch["task branch in worktrees/#lt;branch#gt;"]
    rev --> verdict["READY/NOT READY for specs, PASS/FAIL for diffs"]
    hooks["hooks (run by the host, around all of the above):<br/>guard commits on protected branches, session brief,<br/>broadcast inbox, usage and budget context, session goal, stop-notify"]
```

A typical flow: you pick a task from PLAN.md. The main session sets a goal, writes or checks the spec, and has the reviewer confirm the design. It briefs an implementer, which works on a task branch in its own worktree. The main session runs the gate itself, has the diff reviewed, and lands the branch with `rmt land`; once the merge is on the base branch it ticks the box in PLAN.md and adds a line to STATUS.md (or commits them on the task branch right before landing when docs are disallowed on the base branch). At the end it writes a handoff so the next session, or the same session after a compaction, can pick up cold. [Daily workflow](03-daily-workflow.md) covers this in detail.

Next: [Setup](02-setup.md).
