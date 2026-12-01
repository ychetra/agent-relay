# 07: Optional Sandcastle backend

**What to build:** A `--sandbox` task (with `sandcastle.enabled`) runs its attempts through Sandcastle (`run()` with the configured agent and native/docker sandbox, `cwd` = the task worktree, head branch strategy), resolved from the target repo's node_modules. Preflight refuses with a clear error when the package, sandbox or env-based login is missing; never falls back to no sandbox. Simple tasks never load Sandcastle.

**Blocked by:** 06

**Status:** ready-for-agent

- [ ] simple task never imports Sandcastle (asserted)
- [ ] missing package / disabled config → clear refusal, no unsandboxed run
- [ ] real seatbelt run with a test agent writes into the task worktree only
