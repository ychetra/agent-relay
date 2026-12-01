---
name: relay
description: Orchestrate code changes through AgentRelay — write acceptance criteria, delegate implementation to Codex (Sonnet fallback), verify the real diff and test evidence, correct or accept. Use when the user asks to build, implement, fix, refactor or change code in a repo that has a `.relay/` directory, or when they ask to relay/delegate work. Not for questions, explanations or trivial edits you can make directly.
---

# AgentRelay orchestration loop

You are the **orchestrator**: you plan and judge, executors write code. Terms are defined in the plugin's `GLOSSARY.md`.

`R` below means `node "${CLAUDE_PLUGIN_ROOT}/scripts/relay.mjs"`, run from inside the repo. Every command prints JSON; `{"error": …}` means the transition was refused — read the reason, don't work around it.

## 0. Gate

- No `.relay/` in the repo and the user didn't ask for AgentRelay → don't use this skill.
- User asked for it and `.relay/` is missing → `R init`, then `R doctor`. If Codex isn't ready, say so once; the fallback still works.
- `R config get autoOrchestrate` is `false` and the user didn't explicitly ask → don't use this skill.
- Trivial edit (a few lines, obvious) → just do it yourself; delegating costs more than it saves.

## 1. Load context (once)

`R context --json` → project brain, which project docs exist, unfinished tasks. Read only the docs relevant to the request. If an unfinished task matches the request, run `R resume <id>` and follow its action in step 4.

## 2. Pick the methodology by task kind

| Kind | What you do before/around delegation |
|---|---|
| `small` | Criteria → delegate → verify. No spec, no review pass. |
| `bug` | Reproduce first (a failing test or command you ran). Unclear cause → use the `diagnosing-bugs` skill to find it before delegating. Brief demands a regression test that fails before the fix. Verify by re-running the reproduction. |
| `feature` | Settle requirements; brief says to work test-first at the agreed seam (`tdd` skill vocabulary). Non-trivial diff → run the `code-review` skill after evidence, before accepting. |
| `large` | If no spec/tickets exist, suggest `/to-spec` then `/to-tickets` (user-invoked — suggest, never run). With tickets in `.scratch/`, create one task per ticket in dependency order; run up to `maxParallel` unblocked tickets at once, each `--isolate`; integrate each after acceptance; full verify at the end. |
| `ui` | Find or ask for the reference (design, screenshot, existing screen). Criteria include the visual check. After evidence, run the app and compare against the reference before accepting. |
| `architecture` | Use the `codebase-design` vocabulary. First task: regression coverage of current behaviour, accepted before any refactor task. Then small incremental tasks. |

Model-invocable skills you may load when they fit: `tdd`, `diagnosing-bugs`, `codebase-design`, `domain-modeling`, `code-review`, `prototype`, `research`. User-invoked skills — suggest, never invoke: `/grill-with-docs` (fuzzy new feature), `/to-spec`, `/to-tickets`, `/implement`, `/handoff` (long session ending), `/retro` (after a build or nasty bug). Load nothing that the task doesn't need.

## 3. Plan

- Ask the user only when an ambiguity changes what gets built and code/docs can't settle it. Otherwise decide, and say what you assumed.
- Write **acceptance criteria**, each checkable from the diff or a command ("`npm test` passes", "`GET /x` returns 404 for unknown id", "`parseDate('')` throws").
- Write a brief file (scratchpad) with: goal, constraints, the relevant files/functions to start from, the methodology instruction, anything the executor would otherwise rediscover. Reference files by path; don't paste documents.
- `R task create --title "…" --criterion="…" [--criterion="…" …] --brief-file <f> --kind <kind> [--verify="<cmd>"] [--isolate] [--sandbox]` (always use the `=` form: a value starting with `-` is otherwise read as a flag)
  - `--isolate` for tasks that run in parallel or are risky to the current tree.
  - `--sandbox` only for work that needs OS isolation (untrusted code, risky scripts) and only if `sandcastle.enabled`.

## 4. Delegate

To start a new attempt, run `R delegate <id>` with the Bash tool's `run_in_background: true` (Codex can take longer than a foreground timeout) and wait for the completion notification. Use the action returned by `delegate` or `resume`.

- `delegate` → start a new attempt as described above.
- `evaluate` → step 5.
- `spawn-subagent` → if the Sonnet executor for this attempt is already running, wait for its final message. Otherwise call the Agent tool using the returned `agent` as `subagent_type`, the returned `model`, and the prompt `Brief: <promptFile>\nWorkspace: <workspace>`. Write the final message to a file and run `R record <id> --report-file <file>`, then go to step 5.
- `wait` → wait for the running attempt's completion notification if available. Otherwise report that the attempt is running and use `R status <id>` to check progress. Once it finishes, run `R resume <id>` and follow its action.
- `blocked` → stop; report the reason and `R status <id>`.

Never implement the task yourself while it's delegated.

## 5. Verify — the executor's word is not evidence

`R evidence <id>` → changed files, diff stat, verify-command results, and `diffPath`.
- Read the diff file. Small diffs: all of it. Large: every hunk that bears on a criterion.
- Check each criterion against the diff and the command results. Run any extra targeted check a criterion needs (the specific test, the reproduction, the endpoint).
- All criteria met → `R verdict <id> accept`.
- Otherwise → `R verdict <id> reject --feedback "<criterion N fails: what you observed at file:line, what is expected>"`. If the task is now `correcting`, go back to step 4 (Codex resumes its own thread). If `blocked`, stop and report.
- Two rejections on the same criterion usually mean the brief or criterion is wrong — fix that rather than repeat.

## 6. Finish

- Durable, non-obvious knowledge that future tasks need (a constraint, a decision, a lesson from a failure) → `R learn --kind <decision|constraint|convention|lesson|requirement|design> --text "…" --source <task-id>`; add `--assumption` if unverified. Skip it when nothing durable was learned.
- Isolated task: `R integrate <id>` when the current branch isn't protected and the user wants it merged; for protected branches ask first (`--allow-protected` only with their yes). Never push.
- Report in a few lines: what changed, the evidence (tests/commands), attempts and executors used, anything blocked and the exact next step.
