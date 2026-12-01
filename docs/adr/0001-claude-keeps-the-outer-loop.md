# 1. The orchestrator owns the outer loop; scripts own state transitions

Status: accepted

AgentRelay splits responsibilities:

- **Judgement** (understanding, planning, choosing skills, reading diffs, deciding accept/reject) stays with the orchestrator, the Claude model the user is already talking to.
- **State transitions** (attempt counting, retry limits, fallback routing, locks, cancellation, recovery) live in a deterministic Node CLI, `relay`, that persists JSON under `.relay/`.
- **Execution** goes to an executor through exactly one backend per attempt.

The orchestrator calls the CLI for every transition, and the CLI refuses illegal ones (accepting without fresh passing evidence, a fourth attempt, two writers on one workspace). Executors and Sandcastle return results; they never mark a task complete.

## Consequences

- The workflow is a skill (Markdown) driving a CLI, not a long-running daemon. No database, server, MCP server or dashboard.
- Because a script cannot spawn a Claude Code subagent, the Sonnet fallback is a two-step handoff: `relay delegate` returns a `spawn-subagent` instruction and the orchestrator records the result with `relay record`.
