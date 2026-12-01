# Glossary

Terms used across AgentRelay's code, docs, skills and tickets. Use these words; avoid the listed synonyms.

**Orchestrator** — the Claude model the user is already talking to in Claude Code. Plans, delegates, evaluates and decides. AgentRelay never replaces it. _Avoid: manager, supervisor._

**Executor** — the agent that writes code for a task. Either **Codex** (primary) or the **Sonnet executor** (fallback). An executor never decides that a task is done. _Avoid: worker (except "parallel worker" below), coder._

**Sonnet executor** — the plugin's own Claude Code subagent (`agent-relay:sonnet-executor`) that runs on Sonnet with coding tools. Spawned by the orchestrator, never by a script.

**Backend** — the mechanism that runs an executor: the **Codex plugin** (`codex-companion task`), a **native subagent**, or **Sandcastle**. One backend per attempt; backends are never nested.

**Task** — one unit of delegated work with a brief and acceptance criteria, stored as a JSON file under `.relay/tasks/`. The task file *is* the checkpoint.

**Brief** — the compact, reference-based instructions sent to an executor: goal, acceptance criteria, pointers to relevant files/docs, prior feedback. Never a copy of whole documents.

**Acceptance criteria** — measurable statements the orchestrator checks before accepting a task. Each one must be checkable from the diff or a command.

**Attempt** — one executor run on a task. A task has at most `maxAttempts` attempts (default 3): the first implementation plus corrections.

**Correction** — an attempt that follows a rejected verdict and carries the orchestrator's feedback.

**Evidence** — what `relay evidence` collects after an attempt: changed files, diff stat, diff hash, and exit codes/output tails of the configured verify commands. The executor's own report is recorded but is never evidence on its own.

**Verdict** — the orchestrator's `accept` or `reject` decision on a task, recorded with reasons. `accept` is refused by code when evidence is missing, stale or failing.

**No progress** — two consecutive attempts that produce the same diff hash. Treated as a failed attempt and stops the loop early.

**Fallback** — routing an attempt to the Sonnet executor because Codex is unavailable (quota, rate limit, auth, outage) or failed repeatedly on this task. Recorded in the task; never silent.

**Provider health** — the persisted record of when Codex was last marked unavailable and until when (cooldown). After the cooldown, Codex is preferred again.

**Workspace** — the directory an executor writes to: the repo root (in-place) or an **isolated worktree** on a `relay/<task-id>` branch.

**Lock** — an exclusive claim on a workspace by one task. Two tasks can never write to the same workspace at once.

**Integrate** — merging an accepted task's branch into the current branch. Only accepted tasks integrate; protected branches need explicit authorization.

**Project brain** — `.relay/brain.md`: verified, durable project knowledge plus pointers to existing docs (`AGENTS.md`, `CLAUDE.md`, `GLOSSARY.md`, ADRs). Entries are marked `verified` or `assumption`.

**Blocked** — a task that stopped with a recoverable checkpoint: attempts exhausted, no progress, or no executor available. `relay resume` continues it.
