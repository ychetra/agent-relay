# Project brain

## Requirements

## Decisions

- [verified] Sandcastle is opt-in per task and off by default; default backends reuse existing Codex/Claude logins (ADR 0003)

## Constraints

- [verified] Codex workspace-write sandbox has no network: install dependencies before delegating; briefs say deps are preinstalled (ticket 01)
- [verified] claude plugin update only refreshes on a version bump; bump plugin.json and package.json for every release (release)

## Conventions

- [verified] Pass criteria as --criterion="..." when the text starts with a dash; parseArgs reads a leading -- as a flag (t005)

## Design

## Lessons

- [verified] Classify Codex provider failures only from 'Codex error:' lines; the companion echoes every command Codex runs into stderr (ticket 03)
- [verified] Green tests are not sufficient evidence: tickets 01, 03 and 05 each passed their own tests and were still rejected after a targeted reproduction (tickets 01-05)
- [verified] Files created by worktreeSetup must be gitignored as files, not dirs (node_modules not node_modules/), or checkpoints commit them (t004)
- [verified] Benchmark 2026-12-01: for a ~80-line feature AgentRelay took ~153s and $0.58 Claude cost vs 42s and $0.38 single-agent, equal correctness; trivial edits are correctly done directly (benchmark)
