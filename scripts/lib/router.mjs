// @ts-check

import { existsSync, readFileSync } from 'node:fs';
import { checkCodex } from './codex.mjs';
import { defaults, loadConfig } from './config.mjs';
import { prepareSandcastle } from './sandcastle.mjs';
import { hasCode, now, relayPath, repoRoot, writeAtomic } from './store.mjs';

/** @typedef {import('./codex.mjs').ProviderError} ProviderError */
/** @typedef {{executor: 'codex' | 'sonnet', reason: string}} Routing */
/** @typedef {{executor: 'sonnet' | null, reason: string}} Fallback */
/** @typedef {{codex: {unavailableUntil: string | null, reason: ProviderError | null, since: string | null}}} Health */

/** @returns {Health} */
function emptyHealth() {
  return { codex: { unavailableUntil: null, reason: null, since: null } };
}

/** @param {string} root @returns {Health} */
function loadHealth(root) {
  try {
    return JSON.parse(readFileSync(relayPath(root, 'health.json'), 'utf8'));
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return emptyHealth();
    throw new Error('Could not read .relay/health.json.');
  }
}

/** @param {string} root @param {Health} health */
function saveHealth(root, health) {
  writeAtomic(relayPath(root, 'health.json'), JSON.stringify(health, null, 2) + '\n');
}

/** @param {typeof defaults} config @param {string} reason @returns {Fallback} */
function fallback(config, reason) {
  return { executor: config.executors.fallback.enabled ? 'sonnet' : null, reason };
}

/** @param {string} root @param {ProviderError} reason @param {typeof defaults} config @param {string} since */
export function routeAfterProviderError(root, reason, config, since) {
  const minutes = { quota: config.codexCooldownMinutes, 'rate-limit': 5, outage: 5, auth: 1440, missing: 1440 };
  const unavailableUntil = new Date(Date.parse(since) + minutes[reason] * 60_000).toISOString();
  saveHealth(root, { codex: { unavailableUntil, reason, since } });
  return fallback(config, `codex-cooldown:${reason}`);
}

/**
 * @param {string} root
 * @param {import('./store.mjs').Task} task
 * @param {typeof defaults} config
 * @param {Routing['executor']} [explicit]
 * @returns {Routing | Fallback | {backend: 'sandcastle'}}
 */
export function route(root, task, config, explicit) {
  if (task.sandbox) return { backend: 'sandcastle' };
  if (explicit) return { executor: explicit, reason: 'explicit' };
  const { codex } = loadHealth(root);
  const failures = task.attempts.filter((attempt) => attempt.executor === 'codex' && 'outcome' in attempt
    && (attempt.outcome === 'executor-error' || attempt.verdict?.decision === 'reject')).length;
  const cooldown = codex.unavailableUntil !== null && Date.parse(codex.unavailableUntil) >= now().getTime();
  const reason = cooldown ? `codex-cooldown:${codex.reason}`
    : failures >= config.codexFailureThreshold ? `codex-failures:${failures}` : null;
  if (!reason) return { executor: 'codex', reason: 'primary' };
  return fallback(config, reason);
}

export async function doctor() {
  let root;
  try {
    root = repoRoot();
  } catch {
    // Report a failed git check alongside the other diagnostics.
  }
  const config = root && existsSync(relayPath(root, 'config.json')) ? loadConfig(root) : defaults;
  const checks = {
    git: root !== undefined,
    node: Number(process.versions.node.split('.')[0]) >= 20,
    ...checkCodex(root ?? process.cwd()),
    fallbackEnabled: config.executors.fallback.enabled,
    sandcastleEnabled: config.sandcastle.enabled,
  };
  const codexReady = checks.git && checks.node && checks.codexCompanion && checks.codexReady && checks.codexAuth;
  let sandcastleReady;
  if (root && config.sandcastle.enabled) {
    const prepared = await prepareSandcastle(root, config.sandcastle);
    sandcastleReady = !('reason' in prepared);
    if ('close' in prepared) await prepared.close();
  }
  let health = root ? loadHealth(root) : emptyHealth();
  if (root && codexReady && (health.codex.reason === 'auth' || health.codex.reason === 'missing')) {
    health = emptyHealth();
    saveHealth(root, health);
  }
  return { ok: codexReady && sandcastleReady !== false, checks: { ...checks, sandcastleReady }, health };
}
