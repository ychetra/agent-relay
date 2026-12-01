---
description: Continue an AgentRelay task from its current status
argument-hint: "<task-id> [--extend <n>]"
---

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/relay.mjs" resume $ARGUMENTS` and follow the returned action using step 4 of the `agent-relay:relay` skill. Pass `--extend` when the user asked for extra attempts on a blocked, interrupted or cancelled task.
