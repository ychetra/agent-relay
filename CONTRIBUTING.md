# Contributing to AgentRelay

Use Node.js 20 or later. From the repository root, run the following commands.

```sh
npm install
npm test
npm run typecheck
```

Keep runtime code dependency-free Node.js ESM (`.mjs`) with `// @ts-check`
and JSDoc types. Use the vocabulary in [GLOSSARY.md](GLOSSARY.md) in code,
messages, and tests.

Use `node:test` to run the CLI as a subprocess against a temporary Git
repository. Set `AGENT_RELAY_CODEX_COMPANION` to
`tests/fixtures/fake-companion.mjs` and assert on JSON output and on-disk state.

Track tickets as Markdown files under `.scratch/agent-relay/issues/`. Read the
ticket's dependencies and acceptance criteria before starting. Record
architecture decisions in [docs/adr/](docs/adr/).

Never commit secrets. Pull requests require passing tests and type checking.

## Manual smoke test

With the official Codex plugin installed and ready (`/codex:setup`), run
`node scripts/smoke.mjs` to exercise real Codex delegation, an intentional
rejection and correction, and a simulated quota error in a disposable Git
repository. The quota stage verifies the Sonnet handoff. Claude Code is
needed to run the subagent itself. The script prints a JSON summary and exits
nonzero on failure. Use `--keep` to retain the temporary repository for
inspection. This check runs outside `npm test` and CI.
