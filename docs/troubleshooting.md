# Troubleshooting

In the examples below, `relay` means
`node /path/to/agent-relay/scripts/relay.mjs` from your repository.

## Codex is unavailable

- **Codex is not ready.** Run `/codex:setup` in Claude Code and then
  `/agent-relay:setup` or `relay doctor`. If `codexCompanion` is false, check
  that `codex@openai-codex` is installed in the Claude Code configuration
  you are using. `doctor` checks readiness and authentication without
  printing provider account details.
- **Codex is in cooldown.** Check `relay doctor` for `health.codex.reason`
  and `health.codex.unavailableUntil`. `relay status <id> --json` shows the
  routing reason saved on the task's attempts. The cooldown stops affecting
  routing automatically after that timestamp. When sign-in or installation
  is fixed, a successful `doctor` clears an `auth` or `missing` cooldown
  immediately. A task can still route to Sonnet after repeated Codex failures
  on that task.

## Acceptance is refused

| Refusal | Why it exists and how to continue |
| --- | --- |
| Task is outside `awaiting-evaluation` or has no finished attempt | A verdict requires a concrete finished attempt. Use `relay resume <id>` and follow its action. For a pending Sonnet handoff, record the final message first. |
| Evidence is missing or stale | The verdict needs evidence collected for the latest attempt after it ended. Run `relay evidence <id>` and review the diff and checks. Recollect evidence if the workspace has changed since collection. |
| Verify command failed or timed out | A failing or incomplete check cannot clear acceptance. Read its exit code and output tail, then reject with specific correction feedback. Adjust `verifyTimeoutSeconds` for a legitimately slow check and rerun evidence. |
| Diff is empty | The rule catches attempts that leave no change against the task base. Use `--allow-empty` when the criteria genuinely permit an empty diff. |
| Possible credential in the diff or checkpoint | The rule keeps likely credentials out of saved evidence and checkpoint commits. Inspect locally, remove the credential from the task changes, then recollect evidence. |
| Feedback passed with `accept` | Feedback belongs to a rejection and becomes part of a correction brief. Use `reject --feedback <text>` if further work is required. |

Passing these checks makes acceptance possible. The orchestrator still needs
to verify each acceptance criterion.

## Task is blocked

Inspect `relay status <id> --json` for `blockedReason` and attempt history.

| Reason | Recovery |
| --- | --- |
| `attempts-exhausted` | Review the prior attempts and use `relay resume <id> --extend <n>` to add 1–10 attempts. Then follow the returned action. |
| `no-progress` | Consecutive attempts produced the same evidence diff hash and the latest was rejected. Check the brief, the reproduction and the rejection feedback before resuming. |
| `no-executor` | Check Codex health with `relay doctor` and the project setting `executors.fallback.enabled`. Restore Codex readiness, wait out cooldown, or enable fallback if appropriate. Then run `relay resume <id>`. Claude Code handles the Sonnet handoff. |
| `sandcastle-preflight` (Sandcastle integration in progress) | Check that the target repo can resolve Sandcastle, the chosen sandbox works on your host, and the chosen agent has env-based login. Correct the preflight issue before retrying. The sandboxed design stops the attempt when preflight fails. |

## Workspace is locked

Check the owning task with `relay status <id>`. Wait for an active attempt, or
cancel it if it is safe to stop. For a Sonnet handoff, let the subagent finish
and record its result, or stop the subagent in Claude Code before cancelling
the relay task. Use separate isolated worktrees for concurrent tasks. If you
hit `maxParallel`, wait for an active attempt to finish before delegating again.

## Session closed during a task

Run `/agent-relay:status` in the reopened Claude Code session. Relay marks a
Codex task `interrupted` when its recorded relay process has died. Use
`/agent-relay:resume <id>` to continue with the existing workspace. An
`awaiting-executor` task still has its handoff saved. Resume it in Claude Code
and check whether the Sonnet executor is already running before starting it.

## Integration hit a merge conflict

Relay aborts the merge in the main checkout, brings the current branch into
the task worktree and puts the task back in `correcting` with the conflict
files in its feedback. Delegate the correction, collect evidence, accept it
again, and retry `relay integrate <id>`. Start integration with a clean main
checkout and get explicit approval before integrating into a protected branch.

## Isolated worktree is missing dependencies

A worktree starts at a Git commit, so untracked or ignored dependencies from
the main checkout are absent. Set `worktreeSetup` to the project's setup
commands before creating a new task. For an existing worktree, run the setup
there and rerun the relevant checks. A failing setup command during task
creation is reported immediately. See [configuration](configuration.md#tasks-and-workspaces).

## Seatbelt fails inside another sandbox

Sandcastle's macOS Seatbelt sandbox can fail with `Operation not permitted`
when the parent process is already sandboxed. macOS refuses to nest Seatbelt
sandboxes. Run from a host session that permits Seatbelt, or choose an
available container backend such as Docker. See the [opt-in setup](configuration.md#sandcastle-opt-in).
