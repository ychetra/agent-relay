# 2. Delegate to Codex through the official plugin's companion script

Status: accepted

The default backend runs `codex-companion.mjs task --write` from the installed `codex@openai-codex` plugin instead of calling `codex exec` directly. That reuses its auth checks, app-server/broker runtime, job tracking, `--resume-last` threads and `cancel`.

We run it **without `--json`**: in JSON mode the companion drops the turn's failure message, which we need to classify quota/rate-limit/auth/outage errors. We capture stdout and stderr instead, and compute changed files ourselves from git, so evidence never depends on the executor's own claims.

The script path is discovered from `~/.claude/plugins/installed_plugins.json`, overridable with `AGENT_RELAY_CODEX_COMPANION` (used by tests to inject a fake Codex).

## Considered

- `codex exec` directly: simpler, but duplicates the plugin's runtime and session handling.
- Sandcastle's `codex()` agent for every task: its native sandbox hides `~/.codex`, so ChatGPT-subscription logins don't work inside it; it's the advanced backend, not the default (ADR 3).
