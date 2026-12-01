# 06: Isolated worktrees, locks, parallel limit and integration

**What to build:** `task create --isolate` makes `.relay/worktrees/<id>` on `relay/<id>`; executors run there. Workspace locks refuse a second writer; `maxParallel` caps running tasks. `relay integrate` merges only accepted isolated tasks, refuses dirty main worktree and protected branches without `--allow-protected`, never pushes.

**Blocked by:** 05

**Status:** ready-for-agent

- [ ] two isolated tasks delegated concurrently both succeed and touch only their own worktrees
- [ ] two in-place tasks delegated concurrently: second refused with lock error
- [ ] third concurrent task refused when maxParallel=2
- [ ] integrate refused for non-accepted, protected branch, dirty tree; succeeds otherwise
