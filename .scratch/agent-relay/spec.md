# Spec: AgentRelay

Status: ready-for-agent

## Problem Statement

A developer using Claude Code wants Claude to plan and judge, Codex to write the code, and Sonnet to step in when Codex can't, without babysitting each hand-off. Today they must copy context between tools by hand, nothing stops Claude from accepting an executor's "done" without proof, retries are unbounded, a Codex quota error ends the session's progress, and what was learned disappears when the session ends.

## Solution

AgentRelay is a Claude Code plugin. Its `relay` skill turns a normal request into a closed loop: the orchestrator plans acceptance criteria, creates a **task**, delegates it to **Codex** through the official Codex plugin (or to the **Sonnet executor** on fallback, or **Sandcastle** when a task asks for a sandbox), collects independent **evidence**, and records a **verdict**. Rejections carry feedback into a **correction**; the loop is capped at three attempts. Every transition goes through a deterministic CLI (`relay`) that persists the task file as a checkpoint, so work survives restarts, provider outages and cancellation. Verified knowledge goes to a compact **project brain** that points at the repo's existing docs.

## User Stories

1. As a developer, I want to ask Claude for a change in plain language, so that the whole plan → delegate → verify loop runs without me typing commands.
2. As a developer, I want Claude to write measurable acceptance criteria before delegating, so that "done" means something checkable.
3. As a developer, I want implementation to go to Codex by default, so that I use my Codex subscription for code writing.
4. As a developer, I want Codex to use my configured model and reasoning effort unless I set others, so that AgentRelay respects my Codex setup.
5. As a developer, I want Claude to read the actual diff and test results before accepting, so that an executor's claim alone never completes a task.
6. As a developer, I want acceptance refused by code when tests fail or evidence is stale, so that a hurried orchestrator can't accept broken work.
7. As a developer, I want a rejected attempt to come back with specific feedback, so that the executor fixes the actual problem.
8. As a developer, I want corrections to continue the same Codex thread, so that Codex keeps its context and spends fewer tokens.
9. As a developer, I want at most three attempts per task by default, so that a stuck task stops instead of burning quota.
10. As a developer, I want repeated identical attempts detected as no progress, so that the loop stops early.
11. As a developer, I want a stopped task to leave a checkpoint I can resume, so that no work is lost.
12. As a developer, I want Codex quota, rate-limit, auth and outage errors to switch the attempt to Sonnet automatically, so that work continues.
13. As a developer, I want the fallback to reuse the same workspace, task, feedback and evidence, so that partial progress isn't thrown away.
14. As a developer, I want Codex preferred again after a cooldown, so that fallback is temporary.
15. As a developer, I want a task whose Codex attempts keep failing to move to Sonnet, so that one executor's blind spot doesn't block me.
16. As a developer, I want a clear blocked status when no executor is available, so that I know exactly what to fix.
17. As a developer, I want every fallback recorded in the task, so that nothing is replaced silently.
18. As a developer, I want model names validated when I configure them, so that typos don't reach a provider.
19. As a developer, I want small changes to skip heavy planning, so that simple work stays fast.
20. As a developer, I want bugs handled with reproduce → diagnose → fix → regression test, so that fixes are proven.
21. As a developer, I want features to get requirements, plan, implementation and review, so that they match intent.
22. As a developer, I want big projects split into dependency-aware tickets that can run two at a time, so that independent work goes faster.
23. As a developer, I want UI work verified against a reference, so that it looks right, not just compiles.
24. As a developer, I want architecture changes to get regression coverage first, so that refactors are safe.
25. As a developer, I want user-invoked Matt Pocock skills suggested, not auto-run, so that their invocation contract is respected.
26. As a developer, I want concurrent tasks in separate git worktrees on `relay/<task>` branches, so that they can't overwrite each other.
27. As a developer, I want a second writer on the same workspace refused, so that two executors never collide.
28. As a developer, I want only accepted tasks to integrate, and never into a protected branch without my say-so, so that nothing lands prematurely.
29. As a developer, I want Sandcastle used only for tasks that ask for a sandbox, so that simple tasks don't pay its cost.
30. As a developer, I want Sandcastle's preflight to fail loudly on missing login or sandbox support, so that isolation is never silently disabled.
31. As a developer, I want to cancel a running task, so that I can stop a runaway executor.
32. As a developer, I want tasks interrupted by a crash or closed session detected and resumable, so that recovery is one command.
33. As a developer, I want a short summary of unfinished tasks when a session starts, so that I pick up where I left off.
34. As a developer, I want verified decisions, constraints and lessons stored in one compact file that points at my existing docs, so that agents share knowledge without duplication.
35. As a developer, I want assumptions labelled apart from verified facts, so that agents don't treat guesses as truth.
36. As a developer, I want secrets refused from the project brain and task state, so that credentials are never persisted.
37. As a developer, I want each attempt's duration, executor and outcome recorded, so that I can see where time goes.
38. As a developer, I want one command to install the plugin and one to check my setup, so that onboarding is quick.
39. As a developer, I want to turn automatic orchestration off, so that I can use Claude Code normally when I prefer.
40. As a maintainer, I want deterministic tests with a fake Codex, so that failure paths are covered without spending quota.

## Implementation Decisions

- **Modules.** One dependency-free Node CLI (`relay`) split into deep modules: *store* (atomic JSON reads/writes, task ids, locks), *config* (defaults, validation), *git* (worktrees, diffs, integrate), *router* (which executor/backend for the next attempt, provider health), *codex backend* (runs the companion, classifies failures), *sandcastle backend*, *evidence* (diff, hash, verify commands), *brain* (learn/context, secret guard). A thin command layer maps CLI arguments to these.
- **Plugin shell.** `.claude-plugin/plugin.json` + `marketplace.json` at the repo root; skill `relay` (model-invocable orchestration loop); agent `sonnet-executor` (model `sonnet`, coding tools); commands `/agent-relay:setup|run|status|cancel|resume|config`; `SessionStart` hook prints unfinished tasks.
- **State layout** (repo root, never inside a worktree): `.relay/config.json` and `.relay/brain.md` are committed; `.relay/tasks/`, `.relay/runs/`, `.relay/locks/`, `.relay/worktrees/`, `.relay/health.json` are gitignored by a generated `.relay/.gitignore`.
- **CLI contract.** Every command prints one JSON object to stdout (except `status` and `context`, which print text unless `--json`) and exits non-zero with `{"error": "..."}` on refusal.
  - `init` — create `.relay/` with defaults; idempotent.
  - `doctor` — git repo, Node ≥ 20, Codex companion found and `setup --json` ready (booleans only; never store account details), Sandcastle resolvable when enabled. Clears Codex auth cooldown when ready.
  - `config get [key]` / `config set <key> <json>` — validated keys: `maxAttempts` (1–10, default 3), `maxParallel` (1–8, default 2), `verify` (array of shell commands, default `[]`), `verifyTimeoutSeconds` (default 600), `protectedBranches` (default `["main","master"]`), `autoOrchestrate` (default true), `codexCooldownMinutes` (default 30), `codexFailureThreshold` (default 2), `executors.codex.model` / `.effort` (null = user's Codex config; effort ∈ none|minimal|low|medium|high|xhigh), `executors.fallback.enabled` (default true), `executors.fallback.model` (sonnet|opus|haiku or `claude-…` id, default sonnet), `sandcastle.enabled` (default false), `sandcastle.sandbox` (seatbelt|bwrap|docker|podman), `sandcastle.agent` (codex|claudeCode), `sandcastle.model`.
  - `task create --title <t> (--criterion <c>)+ [--brief-file <f>] [--kind small|bug|feature|large|ui|architecture] [--isolate] [--sandbox] [--verify <cmd>]*` — records `baseCommit`, workspace; `--isolate`/`--sandbox` create worktree `.relay/worktrees/<id>` on branch `relay/<id>`.
  - `delegate <id> [--executor codex|sonnet]` — the router picks the executor; builds the brief file; runs it. Result `action`: `evaluate` (attempt finished), `spawn-subagent` (orchestrator must run the Sonnet executor with the given agent, model, workspace and brief file, then call `record`), or `blocked` (with reason).
  - `record <id> --report-file <f>` — store a Sonnet-executor attempt's report; task → awaiting-evaluation.
  - `evidence <id>` — diff vs `baseCommit` including untracked files, diff hash, verify-command results; writes the full diff to a file and returns its path plus a diff stat.
  - `verdict <id> accept|reject [--feedback <text>|--feedback-file <f>] [--allow-empty]` — enforces evidence rules, attempt limit and no-progress.
  - `status [id] [--json]`, `cancel <id>`, `resume <id> [--extend <n>]`, `rollback <id> [--to <n>]`, `integrate <id> [--allow-protected]`.
  - `learn --kind decision|constraint|convention|lesson|requirement|design --text <t> [--assumption] [--source <s>]`, `context [--hook] [--json]`.
- **Task state machine.** `planned → executing → awaiting-evaluation → accepted`; `awaiting-evaluation → correcting → executing`; `executing → awaiting-executor` (Sonnet handoff) `→ awaiting-evaluation`; any non-terminal → `cancelled`; `executing` with a dead pid → `interrupted`; limits/no executor → `blocked`. `resume` moves `blocked|interrupted|cancelled` back to `correcting` or `planned`.
- **Attempts.** Each attempt records executor, backend, start/end, duration, exit code, outcome (`completed`, `executor-error`, `provider-error:<kind>`, `cancelled`), the parsed `<relay-report>` JSON from the executor's final message, and evidence. Provider errors don't count against `maxAttempts`.
- **Routing.** Explicit `--executor` wins; a `--sandbox` task uses Sandcastle; otherwise Codex unless it's in cooldown or has `codexFailureThreshold` counted failures on this task, then Sonnet (if enabled), else `blocked: no executor available`. Codex failure classes: quota, rate-limit, auth, outage, missing; each sets a cooldown in `health.json`.
- **Evidence rules for accept.** Latest attempt has evidence collected after it ended; every verify command exited 0; diff non-empty unless `--allow-empty`. Reject requires feedback. Same diff hash as the previous attempt → no progress → `blocked`.
- **Concurrency.** A workspace lock file is created exclusively; a second writer is refused. At most `maxParallel` tasks are `executing|awaiting-executor`. An in-place task and any other in-place task share the repo-root workspace, so they serialize.
- **Git lifecycle.** Git is the source of truth: `baseCommit` at task create; a dirty main tree auto-isolates the task; isolated attempts get local checkpoint commits on `relay/<id>`; `rollback <id> [--to <n>]` resets only that task's worktree. Routine git work is deterministic code, never an AI call.
- **Integrate.** Only `accepted` isolated tasks; on conflict abort the merge, merge the current branch into the task worktree and send the task back to `correcting` for an executor to resolve; commits the worktree on `relay/<id>`, refuses a dirty main worktree, refuses a protected current branch without `--allow-protected`, merges `--no-ff`, removes the worktree, keeps the branch. Never pushes.
- **Brain.** `.relay/brain.md` has fixed sections (Requirements, Decisions, Constraints, Conventions, Design, Lessons) with entries `- [verified|assumption] text (source)`; `context` prints the brain, which of `AGENTS.md`, `CLAUDE.md`, `GLOSSARY.md`, `docs/adr/*` exist, and unfinished tasks. Text matching common secret patterns is refused everywhere AgentRelay persists text.

## Testing Decisions

- Test external behaviour only: run the CLI as a subprocess against a fresh temporary git repo, with `AGENT_RELAY_CODEX_COMPANION` pointing at a fake companion script whose behaviour (succeed and edit a file, fail with quota/rate-limit/auth text, hang) is chosen by an env var. Assert on JSON output and files on disk.
- One test file per ticket; `node --test`; `tsc --noEmit` over JSDoc types.
- Real-provider smoke tests are a separate script (`scripts/smoke.mjs`) run manually against a disposable repo; never part of `npm test`.
- Prior art: the Codex plugin's `tests/fake-codex-fixture.mjs`.

## Out of Scope

Dashboards, databases, MCP servers, remote services, Docker as a requirement, pushing/publishing/deploying, GitHub issue sync, cost accounting beyond what providers report, a custom Codex prompt-tuning layer.

## Further Notes

Upstream: `codex@openai-codex` (Apache-2.0), `mattpocock/skills` (MIT), `@ai-hero/sandcastle` (MIT). AgentRelay calls them through their public interfaces and vendors none of their code.
