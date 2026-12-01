---
description: Show AgentRelay tasks, attempts and Codex health
argument-hint: "[task-id]"
allowed-tools: Bash(node:*)
---

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/relay.mjs" status $ARGUMENTS` and show the output as-is. If a task is blocked or interrupted, add one line with the command that continues it.
