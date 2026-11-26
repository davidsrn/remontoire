# NICE_TO_HAVE

Ideas that are not in scope. Never implement from this file; note them here instead.

- 2026-11-26: `rmt index` A command that builds a code index (files, symbols, line ranges, one-line summaries) so the main session and workers can find the code for a task by lookup instead of grepping or reading whole files. Questions before a spec: how it stays fresh (rebuild on commit hook, or incremental by mtime), where it lives (gitignored file next to `.coord`), whether symbol extraction stays dependency-free (regex per language) or uses ctags or an LSP when present, and whether briefs and `docs/AGENT_CONTEXT.md` point workers at it. Compare first with existing options: Greptile's per-repo knowledge base (already available as an MCP server here) and ctags.
