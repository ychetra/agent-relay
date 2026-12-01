---
description: View or change AgentRelay settings (models, attempts, parallelism, verify commands, Sandcastle)
argument-hint: "[get <key> | set <key> <json-value>]"
allowed-tools: Bash(node:*)
---

With no arguments run `node "${CLAUDE_PLUGIN_ROOT}/scripts/relay.mjs" config get` and summarise the settings. Otherwise run `node "${CLAUDE_PLUGIN_ROOT}/scripts/relay.mjs" config $ARGUMENTS` and report the result. Values are JSON (`set maxAttempts 3`, `set executors.codex.model "gpt-6.2-sol"`, `set verify ["npm test"]`). Model ids are validated; never set a model the user didn't ask for.
