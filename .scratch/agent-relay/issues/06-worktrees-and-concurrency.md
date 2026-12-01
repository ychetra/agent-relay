# 06: Git lifecycle — worktrees, checkpoints, rollback, concurrency, integration

**What to build:** Git is the source of truth for task history. `task create --isolate` makes `.relay/worktrees/<id>` on `relay/<id>`; a task created while the main working tree has uncommitted user changes is isolated automatically (protects user work without extra machinery). Each accepted-or-rejected attempt in an isolated worktree gets a local **checkpoint commit** on `relay/<id>` (message carries task id, attempt, executor, diff hash). `relay rollback <id> [--to <attempt>]` resets only that task's worktree to a checkpoint (never touches the main tree or other tasks). Workspace locks refuse a second writer; `maxParallel` caps running tasks. `relay integrate` merges only accepted isolated tasks, refuses a dirty main tree and protected branches without `--allow-protected`; on merge conflict it aborts the merge (main tree left clean), merges the current branch into the task worktree, and moves the task to `correcting` with "resolve conflicts" feedback so an executor resolves them. Never pushes, never rewrites history outside `relay/*` branches. Trivial in-place tasks get no branch, no commit.

**Blocked by:** 05

**Status:** ready-for-agent

- [ ] dirty main tree at task create → task auto-isolated; user's uncommitted files untouched after delegate/rollback
- [ ] checkpoint commit per attempt on `relay/<id>`; `rollback` restores a checkpoint in that worktree only
- [ ] two isolated tasks delegated concurrently both succeed and touch only their own worktrees
- [ ] two in-place tasks delegated concurrently: second refused with lock error
- [ ] third concurrent task refused when maxParallel=2
- [ ] integrate refused for non-accepted, protected branch, dirty tree; succeeds otherwise
- [ ] integrate conflict → main tree clean, task `correcting` with conflict feedback; after resolution, integrate succeeds
