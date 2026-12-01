// @ts-check

import { spawn } from 'node:child_process';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** @param {string} path */
function readableFile(path) {
  try {
    accessSync(path, constants.R_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function resolveCompanion() {
  const override = process.env.AGENT_RELAY_CODEX_COMPANION;
  if (override) {
    const path = resolve(override);
    if (readableFile(path)) return path;
    throw new Error('Codex companion not found or unreadable. Check AGENT_RELAY_CODEX_COMPANION.');
  }

  const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  const registry = join(configDir, 'plugins', 'installed_plugins.json');
  let installed;
  try {
    installed = JSON.parse(readFileSync(registry, 'utf8'))?.plugins?.['codex@openai-codex'];
  } catch {
    throw new Error('Codex companion not found. Check Claude Code\'s installed_plugins.json or set AGENT_RELAY_CODEX_COMPANION.');
  }
  if (Array.isArray(installed)) {
    for (const entry of installed) {
      if (typeof entry?.installPath !== 'string') continue;
      const path = resolve(entry.installPath, 'scripts', 'codex-companion.mjs');
      if (readableFile(path)) return path;
    }
  }
  throw new Error('Codex companion not found. Install the codex@openai-codex plugin or set AGENT_RELAY_CODEX_COMPANION.');
}

/**
 * @param {string} companion
 * @param {{
 *   workspace: string, prompt: string, model: string | null, effort: string | null, resumeLast: boolean
 * }} options
 * @param {(pid: number) => void} onPid
 * @returns {Promise<{exitCode: number, stdout: string, stderr: string, durationMs: number}>}
 */
export function runCodex(companion, { workspace, prompt, model, effort, resumeLast }, onPid) {
  const args = [companion, 'task', '--write', '--prompt-file', prompt];
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  if (resumeLast) args.push('--resume-last');

  return new Promise((finish, fail) => {
    const started = performance.now();
    const child = spawn(process.execPath, args, {
      cwd: workspace, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => { stderr += error.message; });
    child.on('close', (code) => {
      finish({ exitCode: code ?? 1, stdout, stderr, durationMs: Math.round(performance.now() - started) });
    });
    if (child.pid !== undefined) {
      try {
        onPid(child.pid);
      } catch (error) {
        try {
          process.kill(-child.pid, 'SIGTERM');
        } catch {
          child.kill();
        }
        fail(error);
      }
    }
  });
}
