---
description: Open the PR for the current worktree branch with rmt land (--cleanup after it merged)
argument-hint: [--cleanup]
---
Run `rmt land $ARGUMENTS` from the current worktree and show its output, including the PR URL.

When it prints that merge is auto, offer to start the reviewer step it describes. Never pass `--run`, never merge into main, never tag.
