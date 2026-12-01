# AgentRelay

Claude Code plugin: Claude plans and verifies, Codex builds, Sonnet is the fallback. See `GLOSSARY.md` for terms and `docs/adr/` for decisions.

## Code rules

- Plain Node.js ESM (`.mjs`), Node ≥ 20, **no runtime dependencies**. Every file starts with `// @ts-check`; types via JSDoc. TypeScript is a dev dependency for `npm run typecheck` only.
- CLI entry: `scripts/relay.mjs`. Library modules: `scripts/lib/*.mjs`. Keep modules deep: small interface, logic inside.
- Tests: `node --test` in `tests/*.test.mjs`. Test the CLI as a subprocess against a temporary git repo; fake Codex via `AGENT_RELAY_CODEX_COMPANION` pointing at `tests/fixtures/fake-companion.mjs`. Assert on JSON output and on-disk state, not internals.
- Commands: `npm test`, `npm run typecheck`. Both must pass before you report done.
- Use glossary vocabulary in names, messages and tests.
- Never persist secrets or account details (emails, tokens) in `.relay/` state.
- Don't commit, push, or change git config/branches unless the task says so.

## Agent skills

### Issue tracker

Local markdown under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: `GLOSSARY.md` + `docs/adr/` at the root. See `docs/agents/domain.md`.
