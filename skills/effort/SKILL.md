---
name: effort
description: Force the effort tier for delegated work (low, medium, high, or off). Only when the user asks.
disable-model-invocation: true
---
If no arguments were passed, take them from the user's request. With no tier, run `rmt config get models.forceEffort` and tell the user the current value (an empty string means no forced tier).

With `low`, `medium` or `high`, run `rmt config set models.forceEffort <tier>`. With `off`, run `rmt config unset models.forceEffort`. Show the output.

Tell the user that the `RMT_FORCE_EFFORT` environment variable overrides this setting, and that `.remontoire.json` is tracked and needs a commit.

If `rmt` is not on PATH, run `node "<plugin-root>/bin/rmt"` (`../../bin/rmt` relative to this `SKILL.md`) with the same arguments.
