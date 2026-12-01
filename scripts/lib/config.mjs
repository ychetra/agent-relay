// @ts-check

import { readFileSync } from 'node:fs';
import { refuseSecrets } from './secrets.mjs';
import { hasCode, relayPath, withStateLock, writeAtomic } from './store.mjs';

/** @type {{
 *   maxAttempts: number, maxParallel: number, verify: string[], verifyTimeoutSeconds: number, worktreeSetup: string[],
 *   protectedBranches: string[], autoOrchestrate: boolean, codexCooldownMinutes: number,
 *   codexFailureThreshold: number,
 *   executors: {
 *     codex: { model: string | null, effort: string | null },
 *     fallback: { enabled: boolean, model: string }
 *   },
 *   sandcastle: { enabled: boolean, sandbox: string | null, agent: string, model: string | null }
 * }}
 */
export const defaults = {
  maxAttempts: 3,
  maxParallel: 2,
  verify: [],
  verifyTimeoutSeconds: 600,
  worktreeSetup: [],
  protectedBranches: ['main', 'master'],
  autoOrchestrate: true,
  codexCooldownMinutes: 30,
  codexFailureThreshold: 2,
  executors: {
    codex: { model: null, effort: null },
    fallback: { enabled: true, model: 'sonnet' },
  },
  sandcastle: { enabled: false, sandbox: null, agent: 'codex', model: null },
};

/**
 * @template T
 * @typedef {{ [K in keyof T]?: T[K] extends readonly unknown[] ? T[K]
 *   : T[K] extends object ? DeepPartial<T[K]> : T[K] }} DeepPartial
 */

/** @param {string} root @returns {Record<string, unknown>} */
function readConfig(root) {
  let config;
  try {
    config = JSON.parse(readFileSync(relayPath(root, 'config.json'), 'utf8'));
  } catch (error) {
    if (hasCode(error, 'ENOENT')) throw new Error('Run relay init first.');
    throw new Error('Could not read .relay/config.json. Check that it is readable and contains valid JSON.');
  }
  if (!isObject(config)) {
    throw new Error('.relay/config.json must contain a JSON object.');
  }
  return config;
}

/** @param {string} root @returns {typeof defaults} */
export function loadConfig(root) {
  const config = /** @type {DeepPartial<typeof defaults>} */ (readConfig(root));
  if (config.worktreeSetup !== undefined && !shellCommands(config.worktreeSetup)) {
    throw new Error('Invalid config value for worktreeSetup.');
  }
  return {
    ...defaults,
    ...config,
    executors: {
      ...config.executors,
      codex: { ...defaults.executors.codex, ...config.executors?.codex },
      fallback: { ...defaults.executors.fallback, ...config.executors?.fallback },
    },
    sandcastle: { ...defaults.sandcastle, ...config.sandcastle },
  };
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/** @param {number} min @param {number} max */
const integer = (min, max) => (/** @type {unknown} */ value) =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

/** @param {...string} options */
const oneOf = (...options) => (/** @type {unknown} */ value) =>
  typeof value === 'string' && options.includes(value);

/** @param {unknown} value */
const boolean = (value) => typeof value === 'boolean';
/** @param {unknown} value */
const shellCommands = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim() !== '');
/** @param {unknown} value */
const codexModel = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(value);
/** @param {unknown} value */
const claudeId = (value) => typeof value === 'string' && /^claude-[a-z0-9-]+(\[1m\])?$/.test(value);
const claudeAlias = oneOf('sonnet', 'opus', 'haiku');
const codexEffort = oneOf('none', 'minimal', 'low', 'medium', 'high', 'xhigh');

/** @type {Map<string, (value: unknown) => boolean>} */
const validators = new Map([
  ['maxAttempts', integer(1, 10)],
  ['maxParallel', integer(1, 8)],
  ['verify', shellCommands],
  ['verifyTimeoutSeconds', integer(1, 7200)],
  ['worktreeSetup', shellCommands],
  ['protectedBranches', (value) => Array.isArray(value) && value.every((item) => typeof item === 'string')],
  ['autoOrchestrate', boolean],
  ['codexCooldownMinutes', integer(1, 1440)],
  ['codexFailureThreshold', integer(1, 10)],
  ['executors.codex.model', (value) => value === null || codexModel(value)],
  ['executors.codex.effort', (value) => value === null || codexEffort(value)],
  ['executors.fallback.enabled', boolean],
  ['executors.fallback.model', (value) => claudeAlias(value) || claudeId(value)],
  ['sandcastle.enabled', boolean],
  ['sandcastle.sandbox', oneOf('seatbelt', 'bwrap', 'docker', 'podman')],
  ['sandcastle.agent', oneOf('codex', 'claudeCode')],
  ['sandcastle.model', (value) => value === null || codexModel(value) || claudeId(value)],
]);

/** @param {string} key */
function validatorFor(key) {
  const validate = validators.get(key);
  if (!validate) throw new Error('Unknown config key.');
  return validate;
}

/** @param {string} root @param {string} [key] */
export function getConfig(root, key) {
  if (key === undefined) return loadConfig(root);
  validatorFor(key);
  const value = key.split('.').reduce(
    (/** @type {unknown} */ parent, part) => isObject(parent) ? parent[part] : undefined, loadConfig(root),
  );
  return { key, value };
}

/** @param {string} root @param {string} key @param {string} json */
export function setConfig(root, key, json) {
  const validate = validatorFor(key);
  let value;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error(`Config value for ${key} must be valid JSON.`);
  }
  if (!validate(value)) throw new Error(`Invalid config value for ${key}.`);
  refuseSecrets(Array.isArray(value) ? value : typeof value === 'string' ? [value] : []);

  return withStateLock(root, 'config.transition', 'A config change is already in progress.', () => {
    const config = readConfig(root);
    const parts = key.split('.');
    const leaf = /** @type {string} */ (parts.pop());
    let parent = config;
    for (const part of parts) {
      const child = parent[part];
      const branch = isObject(child) ? child : {};
      parent[part] = branch;
      parent = branch;
    }
    parent[leaf] = value;
    writeAtomic(relayPath(root, 'config.json'), JSON.stringify(config, null, 2) + '\n');
    return { key, value };
  });
}
