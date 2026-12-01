# Security policy

## Protections

AgentRelay relies on the providers for authentication. Its setup check reports
readiness without storing credentials or provider account details. It refuses
text that matches known credential patterns in task input and project brain
entries. It redacts known credential patterns and email addresses from stored
executor output tails and reports.

AgentRelay's workflow requires explicit authorization for pushes, merges into
protected branches, and deployments.

Isolated Git worktrees keep task edits separate from the user's existing
changes. Worktrees separate checkouts at the Git level. The opt-in Sandcastle
backend is in progress and is designed to stop the attempt if OS isolation
cannot be established.

## Limits

Executors run with your local permissions, subject to the Codex sandbox and
Claude Code permission settings. Those controls are the security boundary.
Sandcastle's macOS Seatbelt option provides weaker isolation than a VM.

## Reporting a vulnerability

Report vulnerabilities through a private GitHub security advisory. Keep reports
out of public issues. [Report a vulnerability](https://github.com/ychetra/agent-relay/security/advisories/new)
