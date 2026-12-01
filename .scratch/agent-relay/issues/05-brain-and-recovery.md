# 05: Project brain, cancellation and session recovery

**What to build:** `relay learn` appends verified/assumption entries to `.relay/brain.md` sections, deduped, refusing secrets. `relay context` prints brain + existing doc pointers + unfinished tasks (`--hook` prints a short summary only when `.relay/` exists, silent otherwise). `relay cancel` stops a running attempt (kills the delegate process group and asks the companion to cancel running jobs), releases the lock, preserves the workspace. A task left `executing` with a dead pid is reported `interrupted`; `relay resume` moves blocked/interrupted/cancelled tasks back into the loop (`--extend n` grants extra attempts).

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] secrets (API keys, tokens, private keys) refused by `learn` and redacted from stored executor output
- [ ] a new process sees unfinished tasks via `context --hook`
- [ ] cancel of a hanging fake Codex leaves task `cancelled`, lock released, files intact
- [ ] stale `executing` → `interrupted` → `resume` → `correcting`
- [ ] (from 02 review) a diff containing a credential-shaped string no longer throws inside `evidence`: evidence is stored with `secretsDetected: true` (diff file not written, changed files listed) and `verdict accept` is refused with a clear message
