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

/** @param {string} workspace @param {string[]} args @returns {Promise<Buffer>} */
function git(workspace, args) {
  return new Promise((finish, fail) => {
    const child = spawn('git', args, {
      cwd: workspace, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    /** @type {Buffer[]} */
    const output = [];
    let stderr = '';
    child.stdout.on('data', (chunk) => output.push(chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => fail(new Error(`evidence refused: git ${args[0]}: ${error.message}`)));
    child.on('close', (code, signal) => {
      if (code === 0 || (code === 1 && args.includes('--no-index'))) {
        finish(Buffer.concat(output));
      } else {
        fail(new Error(`evidence refused: git ${args[0]} failed: ${stderr.trim() || signal || code}`));
      }
    });
  });
}

/** @param {string} workspace @param {string} baseCommit */
async function workspaceDiff(workspace, baseCommit) {
  const pathspec = ['--', '.', ':(exclude).relay'];
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-color'];
  const tracked = (await git(workspace, [...diff, '--name-status', '-z', baseCommit, ...pathspec])).toString().split('\0');
  /** @type {Set<string>} */
  const changed = new Set();
  for (let i = 0; i < tracked.length - 1;) {
    const status = tracked[i++];
    changed.add(tracked[i++]);
    if (status.startsWith('R') || status.startsWith('C')) changed.add(tracked[i++]);
  }
  const untracked = (await git(workspace, ['ls-files', '--others', '--exclude-standard', '-z', ...pathspec]))
    .toString().split('\0').filter(Boolean);
  const parts = [await git(workspace, [...diff, '--binary', baseCommit, ...pathspec])];
  for (const path of untracked) {
    parts.push(await git(workspace, [...diff, '--binary', '--no-index', '--', '/dev/null', path]));
    changed.add(path);
  }
  const stat = (await git(workspace, [...diff, '--stat', baseCommit, ...pathspec])).toString().trimEnd();
  return {
    changedFiles: [...changed],
    diff: Buffer.concat(parts),
    diffStat: [stat, `${untracked.length} untracked file${untracked.length === 1 ? '' : 's'}`].filter(Boolean).join('\n'),
  };
}

/** @param {string} workspace @param {string} command @param {number} timeoutMs @returns {Promise<Verification>} */
function runVerification(workspace, command, timeoutMs) {
  return new Promise((finish, fail) => {
    const started = performance.now();
    const child = spawn('sh', ['-c', command], { cwd: workspace, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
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
 * @param {string[]} commands @param {number} timeoutSeconds @returns {Promise<Evidence>}
 */
export async function collectEvidence(root, task, n, commands, timeoutSeconds) {
  const timeoutMs = timeoutSeconds * 1000;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new Error('evidence refused: verifyTimeoutSeconds is outside the supported timeout range.');
  }
  const { diff, changedFiles, diffStat } = await workspaceDiff(task.workspace, task.baseCommit);
  const secretsDetected = containsCredentials(diff.toString());
  const directory = relayPath(root, 'runs', task.id);
  const diffPath = join(directory, `attempt-${n}.diff`);
  if (secretsDetected) rmSync(diffPath, { force: true });
  /** @type {Verification[]} */
  const verify = [];
  for (const command of commands) {
    verify.push(await runVerification(task.workspace, command, timeoutMs));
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
