// @ts-check

import { execFileSync, spawn } from 'node:child_process';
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

/** @typedef {'quota' | 'rate-limit' | 'auth' | 'outage' | 'missing'} ProviderError */

/** @param {string} stdout @param {string} stderr @returns {ProviderError | null} */
function classifyFailure(stdout, stderr) {
  const errors = stderr.split(/\r?\n/).filter((line) =>
    !line.startsWith('[codex] ') || line.startsWith('[codex] Codex error:'));
  if (!stdout.includes('<relay-report>')) errors.push(stdout);
  const output = errors.join('\n');
  if (/\busage limit\b|\bquota\b|\binsufficient_quota\b|exceeded your current|\bplan limit\b/i.test(output)) return 'quota';
  if (/\brate[- ]limit\b|\b429\b|too many requests/i.test(output)) return 'rate-limit';
  if (/\b401\b|unauthorized|not logged in|login required|codex login|authentication|invalid api key/i.test(output)) return 'auth';
  if (/service unavailable|overloaded|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|stream disconnected|network error/i.test(output)
      || (/\b(?:500|502|503|504)\b/.test(output) && /server[- ]error|bad gateway|gateway timeout/i.test(output))) {
    return 'outage';
  }
  if (/companion not found|Codex CLI is not installed/i.test(output)) return 'missing';
  return null;
}

/** @param {string} cwd */
export function checkCodex(cwd) {
  const checks = { codexCompanion: false, codexReady: false, codexAuth: false };
  try {
    const companion = resolveCompanion();
    checks.codexCompanion = true;
    const output = execFileSync(process.execPath, [companion, 'setup', '--json'], {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000, killSignal: 'SIGKILL',
    });
    const setup = JSON.parse(output);
    checks.codexReady = setup?.ready === true && setup?.codex?.available === true;
    checks.codexAuth = setup?.auth?.loggedIn === true;
  } catch {
    // Setup failures and output can contain authentication details.
  }
  return checks;
}

/** @param {string} workspace */
export function cancelCodex(workspace) {
  try {
    execFileSync(process.execPath, [resolveCompanion(), 'cancel', '--json'], {
      cwd: workspace, stdio: 'ignore', timeout: 5_000, killSignal: 'SIGKILL',
    });
  } catch {
    // The companion may already be gone or have no cancellable job.
  }
}

/**
 * @param {{
 *   workspace: string, prompt: string, model: string | null, effort: string | null, resumeLast: boolean
 * }} options
 * @param {(pid: number) => void} onPid
 * @returns {Promise<{exitCode: number, stdout: string, stderr: string, durationMs: number, providerError: ProviderError | null}>}
 */
export async function runCodex({ workspace, prompt, model, effort, resumeLast }, onPid) {
  let companion;
  try {
    companion = resolveCompanion();
  } catch (error) {
    return { exitCode: 1, stdout: '', stderr: String(error), durationMs: 0, providerError: 'missing' };
  }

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
      const exitCode = code ?? 1;
      const providerError = exitCode === 0 ? null : classifyFailure(stdout, stderr);
      finish({ exitCode, stdout, stderr, providerError, durationMs: Math.round(performance.now() - started) });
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
