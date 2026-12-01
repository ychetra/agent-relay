# Configuration

Run `/agent-relay:config` in Claude Code to see the effective settings for the
repository. The CLI stores project settings in `.relay/config.json`. Pass each
value as JSON when changing it from a terminal.

```sh
node /path/to/agent-relay/scripts/relay.mjs config set verify '["npm test"]'
node /path/to/agent-relay/scripts/relay.mjs config set executors.codex.effort '"high"'
```

## Tasks and workspaces

| Key | Default | Valid values | When to change it |
| --- | --- | --- | --- |
| `maxAttempts` | `3` | Integer 1–10 | Change the default budget for completed attempts and executor errors. Provider errors are exempt. To add attempts to one stopped task, use `resume <id> --extend <n>`. |
| `maxParallel` | `2` | Integer 1–8 | Keep `2` for most projects. Consider `3` only when at least three independent tickets touch disjoint areas. Use isolated worktrees for parallel tasks. |
| `verify` | `[]` | Array of nonblank shell command strings | Set the checks that every task should pass. Task-level `--verify` flags replace this list. An empty list runs zero commands. |
| `verifyTimeoutSeconds` | `600` | Integer 1–7200 | Change the per-command timeout for verification and worktree setup when a check legitimately takes longer or needs a shorter limit. |
| `worktreeSetup` | `[]` | Array of nonblank shell command strings | Prepare each new isolated worktree when it needs dependencies or generated files, for example `["npm ci"]` in a repo with a lockfile. |
| `protectedBranches` | `["main","master"]` | Array of branch names as strings | Add default, release or other branches that require explicit integration approval. Matching uses exact branch names. |
| `autoOrchestrate` | `true` | `true` or `false` | Set `false` when you want to opt in to orchestration per request with `/agent-relay:run`. |

`worktreeSetup` runs commands in order in a newly created isolated worktree,
before its first attempt. Commands receive `RELAY_ROOT` (the main repository
path) and `RELAY_TASK_ID`. A timeout or nonzero exit removes the new worktree
and branch and stops task creation. Fix the command and create the task again.

## Codex and Sonnet fallback

| Key | Default | Valid values | When to change it |
| --- | --- | --- | --- |
| `codexCooldownMinutes` | `30` | Integer 1–1440 | Adjust the cooldown for quota errors. Rate limits and outages use 5 minutes. Auth and missing-companion errors use 24 hours, or clear sooner when `doctor` confirms readiness. |
| `codexFailureThreshold` | `2` | Integer 1–10 | Change how many Codex rejections or executor errors on a task trigger Sonnet routing. An attempt that both returns an executor error and is rejected counts once. |
| `executors.codex.model` | `null` | `null` or a Codex-style model ID (see below) | Pin a specific model for this project. `null` uses the Codex configuration. |
| `executors.codex.effort` | `null` | `null`, `none`, `minimal`, `low`, `medium`, `high`, `xhigh` | Override the reasoning effort for project tasks. `null` uses the Codex configuration. |
| `executors.fallback.enabled` | `true` | `true` or `false` | Set `false` when automatic Sonnet fallback should stop the task with `no-executor`. |
| `executors.fallback.model` | `"sonnet"` | `sonnet`, `opus`, `haiku`, or a Claude model ID (see below) | Select the model that Claude Code uses for the Sonnet executor handoff. |

A Codex-style model ID is 1–64 characters, starts with an ASCII letter or
digit, and may contain letters, digits, `.`, `_`, `:` or `-`. A Claude model
ID here begins with `claude-`, uses lowercase ASCII letters, digits and
hyphens after that prefix, and can end in `[1m]`. The config setter validates
the format. The provider determines model availability.

## Sandcastle opt-in

Sandcastle is off by default. The CLI stores these settings while backend
integration is in progress. The per-task sandbox selection and preflight
are described in [ADR 0003](adr/0003-sandcastle-is-opt-in.md).

| Key | Default | Valid values for `config set` | When to change it |
| --- | --- | --- | --- |
| `sandcastle.enabled` | `false` | `true` or `false` | Enable only if you intend to opt specific tasks into OS sandboxing. |
| `sandcastle.sandbox` | `null` | `seatbelt`, `bwrap`, `docker`, `podman` | Select an installed sandbox supported by your host. `null` is the unset default and is currently refused by the setter. |
| `sandcastle.agent` | `"codex"` | `codex`, `claudeCode` | Choose the agent to run inside the sandbox. |
| `sandcastle.model` | `null` | `null`, a Codex-style model ID, or a Claude model ID | Pin a model for the chosen Sandcastle agent, or keep the agent default. |

For `claudeCode`, run `claude setup-token` once on the host and save the token
as `CLAUDE_CODE_OAUTH_TOKEN` in `.sandcastle/.env`. Keep that file private and
gitignored. Sandcastle's Codex agent needs its own env-based authentication
(`CODEX_API_KEY` in the upstream configuration). The default Codex plugin
and Sonnet executor reuse your existing logins.
