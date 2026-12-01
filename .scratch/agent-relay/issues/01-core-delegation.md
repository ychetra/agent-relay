# 01: Core delegation to Codex

**What to build:** A developer in a git repo runs `relay init`, `relay task create` and `relay delegate <id>`; Codex (via the official companion script) edits files in the repo, and the task file records the attempt (executor, backend, duration, exit code, outcome, parsed `<relay-report>`). `relay status` lists tasks. Includes the package skeleton (package.json with `test` and `typecheck` scripts, tsconfig with checkJs), store (atomic JSON, sequential ids), config defaults, the fake companion test fixture.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `init` creates `.relay/config.json`, `.relay/brain.md`, `.relay/.gitignore`; re-running is a no-op
- [ ] `task create` stores title, criteria, kind, baseCommit, workspace; status `planned`
- [ ] `delegate` runs `codex-companion task --write [--model] [--effort] --prompt-file <brief>` in the workspace, records the attempt, task → `awaiting-evaluation`
- [ ] Brief file contains goal, criteria, context pointers, rules and the `<relay-report>` contract
- [ ] Companion path from `AGENT_RELAY_CODEX_COMPANION` or `installed_plugins.json`; missing → clear error
- [ ] Tests with the fake companion pass; `npm run typecheck` passes
