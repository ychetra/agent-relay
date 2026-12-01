// @ts-check

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const cli = fileURLToPath(new URL('../scripts/relay.mjs', import.meta.url));
export const fakeCompanion = fileURLToPath(new URL('./fixtures/fake-companion.mjs', import.meta.url));

/** @param {string} cwd @param {...string} args */
export function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

/** @param {import('node:test').TestContext} t @param {boolean} [commit] */
export function repo(t, commit = true) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-relay-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, 'init', '-q');
  git(root, 'config', '--local', 'user.name', 'Relay Test');
  git(root, 'config', '--local', 'user.email', 'relay-test@example.invalid');
  if (commit) git(root, 'commit', '--quiet', '--allow-empty', '-m', 'Initial commit');
  return root;
}

/** @param {NodeJS.ProcessEnv} [overrides] */
export function environment(overrides = {}) {
  const env = {
    ...process.env,
    AGENT_RELAY_CODEX_COMPANION: fakeCompanion,
    FAKE_CODEX_MODE: 'success',
    FAKE_CODEX_FILE: 'fake-output.txt',
    FAKE_CODEX_LOG: undefined,
    ...overrides,
  };
  return env;
}

/** @param {string} cwd @param {string[]} args @param {NodeJS.ProcessEnv} [env] */
export function run(cwd, args, env) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd, env: environment(env), encoding: 'utf8', timeout: 10_000,
  });
  if (result.error) throw result.error;
  return result;
}

/** @param {string} cwd @param {string[]} args @param {NodeJS.ProcessEnv} [env] @param {number} [exitCode] */
export function json(cwd, args, env, exitCode = 0) {
  const result = run(cwd, args, env);
  assert.equal(result.status, exitCode, result.stderr || result.stdout);
  assert.equal(result.stderr, '');
  return JSON.parse(result.stdout);
}
