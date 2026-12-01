# 02: Evidence, verdicts and bounded corrections

**What to build:** After an attempt, `relay evidence` collects the diff vs baseCommit (including untracked files), a diff hash and verify-command results, and writes the full diff to a file. `relay verdict accept` is refused unless fresh evidence passes; `reject` requires feedback, moves the task to `correcting`, and the next `delegate` includes the feedback and resumes the Codex thread (`--resume-last`). Third failed attempt or an identical diff hash → `blocked` with a checkpoint.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] accept refused with no evidence, stale evidence, or a failing verify command; refused on empty diff without `--allow-empty`
- [ ] reject without feedback refused; feedback appears in the next brief
- [ ] correction attempt after a Codex attempt passes `--resume-last`
- [ ] attempt limit (`maxAttempts`, default 3) → `blocked: attempts-exhausted`
- [ ] identical diff hash on consecutive attempts → `blocked: no-progress`
