# remontoire user guide

This guide is for developers who install remontoire on their own repository and want to understand how it works and how to use it day to day. It explains concepts and workflows with examples, and ends with the full command reference. The [project README](../../README.md) is the short front page.

Read the pages in order the first time. Later, jump to the page you need.

1. [Concepts](01-concepts.md): what remontoire is for, the moving parts and how they fit together.
2. [Setup](02-setup.md): requirements, installing on each supported harness, `/workflow-init`, `rmt doctor` and a first session.
3. [Daily workflow](03-daily-workflow.md): a session from brief to handoff, delegation, branches, `rmt land`.
4. [Coordination](04-coordination.md): several sessions in one repo, locks, broadcasts, `/welcome`, multi-repo mode.
5. [Usage limits, session budget and autopilot](05-usage-and-autopilot.md): pacing work around usage limits and running unattended.
6. [Hooks](06-hooks.md): what each hook does and when it fires.
7. [Configuration](07-configuration.md): the `.remontoire.json` keys explained.
8. [Troubleshooting](08-troubleshooting.md): `rmt doctor` and common problems.
9. [Command reference](09-reference.md): every slash command and `rmt` subcommand, with flags and exit codes.
