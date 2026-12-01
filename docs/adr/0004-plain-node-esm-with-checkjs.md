# 4. Plain Node ESM with JSDoc types, no build step

Status: accepted

The CLI is dependency-free `.mjs` with `// @ts-check` and JSDoc types, type-checked by `tsc --noEmit` and tested with `node:test`. A Claude Code plugin is installed by cloning its repo, so shipping code that runs without `npm install` or a build keeps installation to one command. TypeScript is a dev dependency only.

Sandcastle is resolved at runtime from the target repo (`createRequire`), never bundled.
