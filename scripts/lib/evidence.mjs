// @ts-check

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { containsCredentials, redact } from './secrets.mjs';
import { hasCode, now, relayPath, writeAtomic } from './store.mjs';

/**
 * @typedef {{
 *   command: string, exitCode: number, timedOut: boolean, durationMs: number, outputTail: string
 * }} Verification
 * @typedef {{
 *   collectedAt: string, changedFiles: string[], diffStat: string, diffHash: string, diffPath: string | null,
 *   verify: Verification[], allPassed: boolean, secretsDetected?: true
 * }} Evidence
 */

/**
 * @param {string} workspace @param {string} command @param {number} timeoutMs
 * @param {NodeJS.ProcessEnv} [env] @returns {Promise<Verification>}
 */
export function runShellCommand(workspace, command, timeoutMs, env) {
  return new Promise((finish, fail) => {
    const started = performance.now();
    const child = spawn('sh', ['-c', command], { cwd: workspace, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let timedOut = false;
    let output = '';
    /** @param {string} chunk */
    const append = (chunk) => { output = (output + chunk).slice(-12_000); };
    child.stdout.setEncoding('utf8').on('data', append);
    child.stderr.setEncoding('utf8').on('data', append);
    child.on('error', (error) => append(error.message));
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch (error) {
        if (!hasCode(error, 'ESRCH')) fail(error);
      }
    }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      finish({
        command: redact(command), exitCode: code ?? 1, timedOut,
        durationMs: Math.round(performance.now() - started), outputTail: redact(output).slice(-3000),
      });
    });
  });
}

/**
 * @param {string} root @param {import('./store.mjs').Task} task @param {number} n
 * @param {Awaited<ReturnType<typeof import('./git.mjs').workspaceDiff>>} snapshot
 * @param {string[]} commands @param {number} timeoutSeconds @returns {Promise<Evidence>}
 */
export async function collectEvidence(root, task, n, snapshot, commands, timeoutSeconds) {
  const timeoutMs = timeoutSeconds * 1000;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new Error('evidence refused: verifyTimeoutSeconds is outside the supported timeout range.');
  }
  const { diff, changedFiles, diffStat } = snapshot;
  const secretsDetected = containsCredentials(diff.toString());
  const directory = relayPath(root, 'runs', task.id);
  const diffPath = join(directory, `attempt-${n}.diff`);
  if (secretsDetected) rmSync(diffPath, { force: true });
  /** @type {Verification[]} */
  const verify = [];
  for (const command of commands) {
    verify.push(await runShellCommand(task.workspace, command, timeoutMs));
  }
  if (!secretsDetected) {
    mkdirSync(directory, { recursive: true });
    writeAtomic(diffPath, diff, 0o600);
  }
  return {
    collectedAt: now().toISOString(), changedFiles: changedFiles.map(redact), diffStat: redact(diffStat),
    diffHash: createHash('sha256').update(diff).digest('hex'), diffPath: secretsDetected ? null : diffPath, verify,
    ...(secretsDetected ? { secretsDetected: true } : {}),
    allPassed: verify.every(({ exitCode, timedOut }) => exitCode === 0 && !timedOut),
  };
}

/** @param {import('./store.mjs').Task} task */
export function noProgress(task) {
  const previous = task.attempts.at(-2);
  const latest = task.attempts.at(-1);
  return Boolean(latest && 'endedAt' in latest && latest.evidence
    && previous && 'endedAt' in previous && previous.evidence?.diffHash === latest.evidence.diffHash);
}
