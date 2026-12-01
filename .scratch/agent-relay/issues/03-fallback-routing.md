# 03: Codex → Sonnet fallback

**What to build:** When the companion fails with quota, rate-limit, auth, outage or missing-runtime text, `relay delegate` records a `provider-error:<kind>` attempt (not counted), stores a cooldown in `health.json`, and returns `action: spawn-subagent` with agent `agent-relay:sonnet-executor`, model, workspace and brief file. The orchestrator runs the subagent and calls `relay record`. Codex counted failures ≥ `codexFailureThreshold` on a task also route to Sonnet. After cooldown, Codex is chosen again. Fallback disabled + Codex down → `blocked: no executor available`. Config validation for model ids.

**Blocked by:** 02

**Status:** done

- [x] simulated quota error → spawn-subagent; workspace changes from the failed attempt preserved; task/feedback intact
- [x] `record` stores the Sonnet report and evidence/verdict work as for Codex
- [x] next task after cooldown expiry routes to Codex
- [x] invalid model ids / efforts refused by `config set`
- [x] `doctor` reports readiness booleans only and clears auth cooldown when ready
