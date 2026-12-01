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
The planned `scripts/smoke.mjs` will exercise real providers manually in a
disposable repository, outside `npm test` and CI.
