# 3. Sandcastle is an opt-in backend, chosen per task

Status: accepted

Sandcastle runs only when a task is created with `--sandbox` **and** `sandcastle.enabled` is true in `.relay/config.json`. Simple tasks never touch it. Parallel tasks get isolation from plain git worktrees on the Codex backend; they do not need Sandcastle.

When chosen, Sandcastle runs the executor directly (`codex()` or `claudeCode()` agent inside `seatbelt()`/`bwrap()`/`docker()`); it never wraps the Codex plugin, so backends are not nested. Sandcastle returns commits and stdout; the orchestrator still evaluates.

Preflight is strict: missing package, unsupported sandbox or missing env-based login for the agent stops the attempt with a clear error. AgentRelay never falls back to `noSandbox()` or to an unsandboxed backend on its own.
