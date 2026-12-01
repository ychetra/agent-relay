# 08: Docs, smoke tests, benchmark and release prep

**What to build:** README (install, usage, config), docs (architecture, configuration, troubleshooting, security), CONTRIBUTING, LICENSE (MIT), NOTICE with upstream attribution, CI workflow, `scripts/smoke.mjs` real-provider integration run on a disposable repo, measured comparison of simple/complex tasks vs a direct single-agent run.

**Blocked by:** 04, 07

**Status:** done

- [x] clean-environment install verified
- [x] smoke test: real Codex delegation, rejection + correction, simulated quota → Sonnet fallback
- [x] measured results recorded without invented numbers
