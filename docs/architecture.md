# Architecture

The Claude Code session is the **orchestrator**. It plans, chooses acceptance
criteria, inspects evidence and records the verdict. Executors implement one
brief at a time. A dependency-free Node CLI owns the state transitions.

| Component | Responsibility |
| --- | --- |
| Command layer (`scripts/relay.mjs`, `tasks.mjs`) | Parse CLI arguments, return JSON actions, and coordinate transitions, attempt budgets and recovery. The relay skill drives the loop. The slash commands and session-start hook expose it in Claude Code. |
| Store (`store.mjs`) | Persist task checkpoints with atomic writes. Allocate task IDs, serialize transitions, enforce workspace ownership and recover dead processes. |
| Config (`config.mjs`) | Layer project settings over defaults and validate CLI config changes. |
| Git (`git.mjs`) | Record task base commits, create worktrees, get diffs including untracked files, checkpoint and roll back isolated attempts, and integrate accepted branches. |
| Router (`router.mjs`) | Select the executor and record a routing reason. Track Codex provider health and use the configured failure threshold and fallback. |
| Codex backend (`codex.mjs`) | Discover the installed Codex plugin companion, run it in the task workspace, classify failures, and reuse the prior Codex thread for a correction in the same workspace. |
| Sonnet executor (`agents/sonnet-executor.md`) | Run in Claude Code when the CLI returns `spawn-subagent`. The orchestrator passes the brief and workspace to the subagent and returns its final message with `record`. |
| Sandcastle backend (in progress) | Resolve Sandcastle from the target repo for explicitly opted-in tasks. The design runs the agent directly inside the selected sandbox and requires preflight to pass. |
| Evidence (`evidence.mjs`) | Save the diff against the task base, its hash, changed files and the results of verify commands. Suppress the diff artifact if a possible credential is detected. |
| Brain (`brain.mjs`) | Write verified or assumed project knowledge. Surface the brain, project doc pointers and unfinished tasks through `context`. |

## Task state machine

```mermaid
stateDiagram-v2
    state "awaiting-executor" as awaiting_executor
    state "awaiting-evaluation" as awaiting_evaluation

    [*] --> planned: task create
    planned --> executing: delegate to Codex
    correcting --> executing: delegate to Codex
    planned --> awaiting_executor: Sonnet handoff
    correcting --> awaiting_executor: Sonnet handoff
    executing --> awaiting_executor: provider error with fallback
    executing --> awaiting_evaluation: attempt finishes
    awaiting_executor --> awaiting_evaluation: record
    awaiting_evaluation --> accepted: passing evidence and accept
    awaiting_evaluation --> correcting: reject with feedback
    awaiting_evaluation --> blocked: attempts exhausted or no progress
    planned --> blocked: no executor
    correcting --> blocked: no executor
    executing --> blocked: provider error without fallback
    executing --> interrupted: dead relay process
    blocked --> Resume: resume
    interrupted --> Resume: resume
    cancelled --> Resume: resume
    state Resume <<choice>>
    Resume --> planned: no prior evidence or verdict
    Resume --> correcting: prior evidence or verdict
    accepted --> integrated: integrate succeeds
    accepted --> correcting: integrate hits a merge conflict
```

`cancel` moves a task to `cancelled` from any state except `accepted`,
`integrated` or `cancelled`. `resume` can also return the next action for a task
in progress, such as `wait`, `evaluate` or `spawn-subagent`. `rollback` resets
an eligible isolated task to a checkpoint and moves it to `correcting`, or
to `planned` when restoring the base commit.

An attempt records its executor, backend, timing, outcome and routing reason.
Reports provide context for review. Evidence is collected independently from
Git and the verify commands. The CLI gates acceptance on that evidence, and
Claude checks the actual criteria against the diff and command results.

## Where state lives

The main repository's `.relay/` is shared by the CLI calls from all task
worktrees. `init` creates the first three files below. Task and run directories
are created as needed.

```text
.relay/
├── .gitignore       # commit: ignores machine-local relay state
├── config.json      # commit: project settings
├── brain.md         # commit: reviewed project knowledge
├── tasks/           # ignored: one JSON checkpoint per task
├── runs/            # ignored: per-attempt briefs and evidence diffs
├── locks/           # ignored: workspace and state transition locks
├── worktrees/       # ignored: isolated task checkouts
└── health.json      # ignored: Codex cooldown and reason
```

An isolated task has a local `relay/<id>` branch. Accepting or rejecting an
attempt can checkpoint its edits on that branch. Integration creates a local
merge, removes the task worktree and keeps the branch for reference.

## Decisions

- [ADR 0001 · Claude keeps the outer loop](adr/0001-claude-keeps-the-outer-loop.md)
- [ADR 0002 · Reuse the Codex companion](adr/0002-reuse-codex-companion-not-codex-cli.md)
- [ADR 0003 · Sandcastle is opt-in](adr/0003-sandcastle-is-opt-in.md)
- [ADR 0004 · Plain Node ESM with JSDoc types](adr/0004-plain-node-esm-with-checkjs.md)
