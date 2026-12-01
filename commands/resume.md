---
description: Resume a blocked, interrupted or cancelled AgentRelay task
argument-hint: "<task-id> [--extend <n>]"
---

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/relay.mjs" resume $ARGUMENTS`, then continue the task with the `agent-relay:relay` skill from step 4 (delegate). Only pass `--extend` when the user asked for extra attempts.
