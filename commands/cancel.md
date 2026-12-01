---
description: Cancel a running AgentRelay task (workspace and progress are kept)
argument-hint: "<task-id>"
allowed-tools: Bash(node:*)
---

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/relay.mjs" cancel $ARGUMENTS` and report the result in one or two lines. If no task id was given, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/relay.mjs" status` and ask which task to cancel.
