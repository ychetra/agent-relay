# 04: Plugin shell, orchestration skill and adaptive methodology

**What to build:** AgentRelay installs as a Claude Code plugin from this repo (`claude plugin marketplace add <path>` + `claude plugin install agent-relay@agent-relay`). The `relay` skill drives the loop for natural-language requests (when `autoOrchestrate` is true), chooses a methodology by task kind (small / bug / feature / large / ui / architecture) using model-invocable Matt Pocock skills (tdd, diagnosing-bugs, domain-modeling, codebase-design, code-review, prototype, research) and only *suggesting* user-invoked ones (grill-with-docs, to-spec, to-tickets, implement, handoff, retro, wayfinder). Agent `sonnet-executor`. Commands setup/run/status/cancel/resume/config. SessionStart hook.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] `claude plugin validate` (or install into a clean config dir) succeeds
- [ ] skill text tells the orchestrator never to accept without `relay evidence`, and to read the diff file
- [ ] sonnet-executor agent works only in the given workspace and ends with `<relay-report>`
