---
description: Set up AgentRelay in this repo and check Codex, fallback and Sandcastle readiness
allowed-tools: Bash(node:*)
---

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/relay.mjs" init` then `node "${CLAUDE_PLUGIN_ROOT}/scripts/relay.mjs" doctor` from the repo root. Report in a few lines: what was created, whether Codex is ready (if not, tell the user to run `/codex:setup`), whether the Sonnet fallback is enabled, and whether Sandcastle is enabled and ready. Never print account details.
