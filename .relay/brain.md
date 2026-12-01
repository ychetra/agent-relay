# Project brain

## Requirements

## Decisions

- [verified] Sandcastle is opt-in per task and off by default; default backends reuse existing Codex/Claude logins (ADR 0003)

## Constraints

- [verified] Codex workspace-write sandbox has no network: install dependencies before delegating; briefs say deps are preinstalled (ticket 01)

## Conventions

- [verified] Pass criteria as --criterion="..." when the text starts with a dash; parseArgs reads a leading -- as a flag (t005)

## Design

## Lessons

- [verified] Classify Codex provider failures only from 'Codex error:' lines; the companion echoes every command Codex runs into stderr (ticket 03)
- [verified] Green tests are not sufficient evidence: tickets 01, 03 and 05 each passed their own tests and were still rejected after a targeted reproduction (tickets 01-05)
