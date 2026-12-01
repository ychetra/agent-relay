// @ts-check

import { readFileSync } from 'node:fs';
import { hasCode, relayPath } from './store.mjs';

/** @type {{
 *   maxAttempts: number, maxParallel: number, verify: string[], verifyTimeoutSeconds: number,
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

/** @param {string} root @returns {typeof defaults} */
export function loadConfig(root) {
  /** @type {DeepPartial<typeof defaults>} */
  let config;
  try {
    config = JSON.parse(readFileSync(relayPath(root, 'config.json'), 'utf8'));
  } catch (error) {
    if (hasCode(error, 'ENOENT')) throw new Error('Run relay init first.');
    throw new Error('Could not read .relay/config.json. Check that it is readable and contains valid JSON.');
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('.relay/config.json must contain a JSON object.');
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
