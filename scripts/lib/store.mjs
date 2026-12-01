// @ts-check

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * @typedef {{
 *   n: number, startedAt: string, workspace?: string, routing?: import('./router.mjs').Routing
 * } & (
 *   { executor: 'codex', backend: 'codex-plugin', pid: number | null }
 *   | { executor: 'sonnet', backend: 'claude-subagent', model?: string }
 * )} RunningAttempt
 * @typedef {{decision: 'accept', at: string} | {decision: 'reject', feedback: string, at: string}} Verdict
 * @typedef {'attempts-exhausted' | 'no-progress' | 'no-executor'} BlockedReason
 * @typedef {RunningAttempt & {
 *   endedAt: string, durationMs: number, exitCode?: number,
 *   outcome: 'completed' | 'executor-error' | 'cancelled' | 'interrupted' | `provider-error:${import('./codex.mjs').ProviderError}`,
 *   report: import('./report.mjs').RelayReport | null, outputTail: string,
 *   evidence?: import('./evidence.mjs').Evidence, verdict?: Verdict
 * }} FinishedAttempt
 * @typedef {{
 *   id: string, title: string, kind: string, criteria: string[], brief?: string,
 *   verify: string[] | null, baseCommit: string, workspace: string,
 *   status: 'planned' | 'correcting' | 'executing' | 'awaiting-executor' | 'awaiting-evaluation'
 *     | 'accepted' | 'blocked' | 'interrupted' | 'cancelled',
 *   blockedReason?: BlockedReason, extraAttempts?: number,
 *   attempts: (RunningAttempt | FinishedAttempt)[], pid?: number, createdAt: string, updatedAt: string
 * }} Task
 */

export function now() {
  const override = process.env.AGENT_RELAY_NOW;
  const date = override === undefined ? new Date() : new Date(override);
  if (!Number.isFinite(date.getTime())) throw new Error('AGENT_RELAY_NOW must be a valid ISO timestamp.');
  return date;
}

/** @param {...string} args */
function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trimEnd();
}

export function repoRoot() {
  try {
    return dirname(realpathSync(git('rev-parse', '--path-format=absolute', '--git-common-dir')));
  } catch {
    throw new Error('Run relay inside a git repository.');
  }
}

/** @param {string} root */
export function baseCommit(root) {
  try {
    return git('-C', root, 'rev-parse', '--verify', 'HEAD^{commit}');
  } catch {
    throw new Error('The repository has no commits. Create a commit before planning a task.');
  }
}

/** @param {string} root @param {...string} paths */
export function relayPath(root, ...paths) {
  return join(root, '.relay', ...paths);
}

/** @param {unknown} error @param {string} code */
export function hasCode(error, code) {
  return error instanceof Error && /** @type {NodeJS.ErrnoException} */ (error).code === code;
}

/** @param {string} path @param {string} contents */
export function writeNew(path, contents) {
  try {
    writeFileSync(path, contents, { flag: 'wx' });
    return true;
  } catch (error) {
    if (hasCode(error, 'EEXIST')) return false;
    throw error;
  }
}

/** @param {string} path @param {string | Buffer} contents @param {number} [mode] */
export function writeAtomic(path, contents, mode) {
  const temporary = join(dirname(path), `.tmp-${randomUUID()}`);
  try {
    writeFileSync(temporary, contents, { flag: 'wx', mode });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

const taskId = /^t\d{3,}$/;

/** @param {string} root @param {string} id */
function taskPath(root, id) {
  if (!taskId.test(id)) throw new Error(`Invalid task id: ${id}`);
  return relayPath(root, 'tasks', `${id}.json`);
}

/** @param {string} root @param {Task} task */
export function saveTask(root, task) {
  writeAtomic(taskPath(root, task.id), JSON.stringify(task, null, 2) + '\n');
}

/** @param {string} root @param {string} id @returns {Task} */
export function loadTask(root, id) {
  try {
    return JSON.parse(readFileSync(taskPath(root, id), 'utf8'));
  } catch (error) {
    if (hasCode(error, 'ENOENT')) throw new Error(`Task ${id} was not found.`);
    throw error;
  }
}

/** @param {number} pid */
export function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (hasCode(error, 'ESRCH')) return false;
    if (hasCode(error, 'EPERM')) return true;
    throw error;
  }
}

/** @param {Task} task */
function isInterrupted(task) {
  const { pid } = task;
  return task.status === 'executing' && typeof pid === 'number' && Number.isInteger(pid) && pid > 0
    && !processIsAlive(pid);
}

/** @param {Task} task @param {'cancelled' | 'interrupted'} outcome */
export function stopAttempt(task, outcome) {
  const endedAt = now().toISOString();
  const attempt = task.attempts.at(-1);
  if (attempt && !('endedAt' in attempt)) {
    task.attempts[task.attempts.length - 1] = {
      ...attempt, endedAt, durationMs: Math.max(0, Date.parse(endedAt) - Date.parse(attempt.startedAt)),
      outcome, report: null, outputTail: '',
    };
  }
  task.status = outcome;
  task.updatedAt = endedAt;
  delete task.pid;
}

/** @param {string} root @param {Task} task */
export function recoverTask(root, task) {
  if (isInterrupted(task)) {
    stopAttempt(task, 'interrupted');
    saveTask(root, task);
  }
  return task;
}

/** @param {string} root @param {string} id */
export async function readTask(root, id) {
  const task = loadTask(root, id);
  if (!isInterrupted(task)) return task;
  return withTaskLock(root, id, () => recoverTask(root, loadTask(root, id)));
}

/** @param {string} root */
export async function listTasks(root) {
  let files;
  try {
    files = readdirSync(relayPath(root, 'tasks'));
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return [];
    throw error;
  }
  const ids = files.map((name) => name.endsWith('.json') ? name.slice(0, -5) : '')
    .filter((id) => taskId.test(id))
    .sort((a, b) => a.length - b.length || a.localeCompare(b));
  return Promise.all(ids.map((id) => readTask(root, id)));
}

/** @param {string} root @param {Omit<Task, 'id'>} fields */
export function createTask(root, fields) {
  mkdirSync(relayPath(root, 'tasks'), { recursive: true });

  for (let n = 1; ; n++) {
    const id = `t${String(n).padStart(3, '0')}`;
    const path = taskPath(root, id);
    const reservation = relayPath(root, 'tasks', `.${id}.reserve`);
    if (existsSync(path) || !writeNew(reservation, '')) continue;
    try {
      // A competing creator may have saved this id before we acquired the reservation.
      if (existsSync(path)) continue;
      const task = { id, ...fields };
      saveTask(root, task);
      return task;
    } finally {
      rmSync(reservation);
    }
  }
}

/** @template T @param {string} root @param {string} id @param {() => T} transition */
export async function withTaskLock(root, id, transition) {
  taskPath(root, id);
  return withStateLock(root, `${id}.transition`, `Task ${id} already has a transition in progress.`, transition);
}

/** @template T @param {string} root @param {string} name @param {string} busy @param {() => T} transition */
export async function withStateLock(root, name, busy, transition) {
  mkdirSync(relayPath(root, 'locks'), { recursive: true });
  const lock = relayPath(root, 'locks', name);
  if (!writeNew(lock, '')) throw new Error(busy);
  try {
    return await transition();
  } finally {
    rmSync(lock);
  }
}
