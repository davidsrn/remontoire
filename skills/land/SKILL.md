---
name: land
description: Open the PR for the current worktree branch with rmt land (--cleanup after it merged). Only when the user asks.
disable-model-invocation: true
---
Run `rmt land` from the current worktree, adding `--cleanup` only when the user says the PR has merged, and show its output, including the PR URL. If no arguments were passed, take them from the user's request.

When it prints that merge is auto, offer to start the reviewer step it describes. Never pass `--run`, never merge into main, never tag.
