# AgentRelay

Claude plans. Codex builds. Claude verifies. The project remembers.

AgentRelay is a Claude Code plugin for delegating implementation while keeping
planning and acceptance with the Claude session you are already using.

```mermaid
flowchart TD
    Plan[Claude plans a task and writes a brief] --> Route{Route the attempt}
    Route -->|Primary| Codex[Codex implements]
    Route -->|Fallback| Sonnet[Sonnet executor implements]
    Route -->|No executor available| Blocked[Save a blocked checkpoint]
    Codex --> Evidence[Relay collects the diff and runs checks]
    Sonnet --> Evidence
    Codex -->|Provider unavailable| Route
    Evidence --> Verdict{Claude checks the acceptance criteria}
    Verdict -->|Accept| Done[Accept the task and save durable lessons]
    Verdict -->|Reject with feedback| Retry{Can the task continue?}
    Retry -->|Correction| Route
    Retry -->|Limit or no progress| Blocked
```

## Prerequisites

- Claude Code, Node.js 20 or newer, and Git.
- The official Codex plugin for Claude Code. Install it from your terminal.

  ```sh
  claude plugin marketplace add openai/codex-plugin-cc
  claude plugin install codex@openai-codex
  ```

  Run `/codex:setup` inside Claude Code to check Codex readiness and sign in if needed.

The default backends reuse your existing Codex and Claude Code logins. AgentRelay
requires no additional login for them.

## Install and start

```sh
claude plugin marketplace add ychetra/agent-relay
claude plugin install agent-relay@agent-relay
```

1. Open Claude Code in a Git repository with an initial commit and run `/agent-relay:setup`.
2. Ask for a code change normally or use `/agent-relay:run <request>`.

Before your first task, you can set project checks with
`/agent-relay:config set verify ["npm test"]`, using commands appropriate to
your repository. Individual tasks can also specify their own checks.

## How the loop works

- Claude, the **orchestrator**, creates a **task** with measurable acceptance criteria
  and a compact **brief** pointing to relevant files. Each executor run is an **attempt**.
- Relay collects **evidence** from Git and runs the verify commands in the task's
  workspace. Claude reads the diff and checks each criterion before recording a
  **verdict**. A rejection carries feedback into the next attempt, a **correction**.
  A Codex correction in the same workspace resumes the previous Codex thread.
- A task has a budget of **three counted attempts by default**, including corrections.
  Provider errors are exempt. A rejection after two consecutive attempts with the
  same evidence diff hash can stop the task early as `no-progress`.
- Codex is preferred. When it hits quota, a rate limit, an auth or availability
  issue, or the task's repeated failure threshold, relay records the reason and
  can hand off the same workspace to the **Sonnet executor**. Codex becomes eligible
  again when the provider cooldown expires. The failure threshold is per task.
- Independent tasks can run in **isolated worktrees** on `relay/<id>` branches.
  A dirty checkout also triggers isolation at task creation. Each workspace allows
  one active task. `maxParallel` defaults to two. After acceptance, `integrate`
  merges an isolated task into the current branch with explicit authorization
  required for protected branches.
- The **project brain** in `.relay/brain.md` keeps verified decisions and lessons,
  with unverified entries labelled as assumptions. The session-start hook surfaces
  unfinished tasks so you can resume from their saved checkpoints.

Sandcastle is an optional OS sandbox backend (`task create --sandbox`). It is off
by default and never used for ordinary tasks. For its Claude Code agent, the one-time login is
`claude setup-token`, with the token kept in a private `.sandcastle/.env`.
See the [Sandcastle configuration](docs/configuration.md#sandcastle-opt-in).

## Commands

### In Claude Code

| Slash command | What it does |
| --- | --- |
| `/agent-relay:setup` | Initialize relay state and check readiness. |
| `/agent-relay:run <request>` | Plan, delegate, verify and correct a change. |
| `/agent-relay:status [id]` | Show tasks and their attempt counts. |
| `/agent-relay:cancel <id>` | Cancel a task and keep its workspace. |
| `/agent-relay:resume <id> [--extend <n>]` | Continue from a checkpoint and optionally add attempts. |
| `/agent-relay:config [get <key> or set <key> <json>]` | View or change project settings. |

### CLI

`relay` below means `node /path/to/agent-relay/scripts/relay.mjs`. Run it from
the project repository. It emits JSON except for the default `status` and
`context` views and the `context --hook` summary. Refusals return an error and a
nonzero exit code. `context --hook` is quiet when there is no relay context.

| Command after `relay` | What it does |
| --- | --- |
| `init` | Create `.relay/` state without overwriting existing files. |
| `doctor` | Check Git, Node and Codex readiness, and show provider health. |
| `config get [key]` / `config set <key> <json>` | Read or update settings. |
| `task create --title <title> --criterion=<text>` | Plan a task. Repeat `--criterion=` as needed (use the `=` form; a value starting with `-` is otherwise read as a flag). Optional flags are `--brief-file <path>`, `--kind <kind>`, `--isolate`, `--sandbox`, and repeatable `--verify=<command>`. |
| `delegate <id> [--executor <executor>]` | Run an attempt or return a Sonnet handoff. The executor override takes `codex` or `sonnet`. |
| `record <id> --report-file <path>` | Record the pending Sonnet executor's final message. |
| `evidence <id>` | Collect the diff and verify-command results for the latest finished attempt. |
| `verdict <id> accept [--allow-empty]` | Accept a task with passing evidence. |
| `verdict <id> reject --feedback <text>` | Record a rejection. Use `--feedback-file <path>` for file-based feedback. |
| `status [id] [--json]` | Show task status or inspect saved task details. |
| `cancel <id>` / `resume <id> [--extend <n>]` | Stop or continue a task. |
| `rollback <id> [--to <n>]` | Reset an isolated task to a checkpoint. `--to 0` restores its base commit. |
| `integrate <id> [--allow-protected]` | Merge an accepted isolated task into the current branch. |
| `learn --kind <kind> --text <text> [--assumption] [--source <ref>]` | Add a project brain entry. |
| `context [--json] [--hook]` | Show project brain, doc pointers and unfinished tasks, or print the session-start summary. |

Task kinds are `small`, `bug`, `feature`, `large`, `ui`, and `architecture`.
Project brain kinds are `decision`, `constraint`, `convention`, `lesson`,
`requirement`, and `design`.

## More information

- [Architecture and state](docs/architecture.md)
- [Configuration](docs/configuration.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Contributing and manual smoke test](CONTRIBUTING.md)
- [Security policy](SECURITY.md)

## Credits and license

AgentRelay integrates with OpenAI's Codex plugin for Claude Code, references
Matt Pocock's skills, and credits Sandcastle for its optional sandbox backend.
See [NOTICE](NOTICE) for upstream projects and licenses. AgentRelay is licensed
under the [MIT License](LICENSE).
