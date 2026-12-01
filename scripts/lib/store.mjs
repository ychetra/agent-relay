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
 *   n: number, executor: 'codex', backend: 'codex-plugin', startedAt: string, pid: number | null,
 *   workspace?: string
 * }} RunningAttempt
 * @typedef {{decision: 'accept', at: string} | {decision: 'reject', feedback: string, at: string}} Verdict
 * @typedef {'attempts-exhausted' | 'no-progress'} BlockedReason
 * @typedef {RunningAttempt & {
 *   endedAt: string, durationMs: number, exitCode: number, outcome: 'completed' | 'executor-error',
 *   report: import('./report.mjs').RelayReport | null, outputTail: string,
 *   evidence?: import('./evidence.mjs').Evidence, verdict?: Verdict
 * }} FinishedAttempt
 * @typedef {{
 *   id: string, title: string, kind: string, criteria: string[], brief?: string,
 *   verify: string[] | null, baseCommit: string, workspace: string,
 *   status: 'planned' | 'correcting' | 'executing' | 'awaiting-evaluation' | 'accepted' | 'blocked',
 *   blockedReason?: BlockedReason, extraAttempts?: number,
 *   attempts: (RunningAttempt | FinishedAttempt)[], pid?: number, createdAt: string, updatedAt: string
 * }} Task
 */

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

/** @param {string} root */
export function listTasks(root) {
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
  return ids.map((id) => loadTask(root, id));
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
  mkdirSync(relayPath(root, 'locks'), { recursive: true });
  const lock = relayPath(root, 'locks', `${id}.transition`);
  if (!writeNew(lock, '')) throw new Error(`Task ${id} already has a transition in progress.`);
  try {
    return await transition();
  } finally {
    rmSync(lock);
  }
}
