// @ts-check

import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, rmdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export { repoRoot } from './git.mjs';

/**
 * @typedef {{
 *   n: number, startedAt: string, workspace?: string, routing?: import('./router.mjs').Routing
 * } & (
 *   { executor: 'codex', backend: 'codex-plugin', pid: number | null }
 *   | { executor: 'sonnet', backend: 'claude-subagent', model?: string }
 *   | { executor: import('./sandcastle.mjs').SandcastleAgent, backend: 'sandcastle' }
 * )} RunningAttempt
 * @typedef {{decision: 'accept', at: string} | {decision: 'reject', feedback: string, at: string}} Verdict
 * @typedef {'attempts-exhausted' | 'no-progress' | 'no-executor' | 'sandcastle-preflight'} BlockedReason
 * @typedef {RunningAttempt & {
 *   endedAt: string, durationMs: number, exitCode?: number,
 *   outcome: 'completed' | 'executor-error' | 'cancelled' | 'interrupted' | `provider-error:${import('./codex.mjs').ProviderError}`,
 *   report: import('./report.mjs').RelayReport | null, outputTail: string, commits?: number,
 *   evidence?: import('./evidence.mjs').Evidence, verdict?: Verdict, checkpoint?: string
 * }} FinishedAttempt
 * @typedef {{command: string, exitCode: number, durationMs: number}} SetupResult
 * @typedef {{
 *   id: string, title: string, kind: string, criteria: string[], brief?: string,
 *   verify: string[] | null, baseCommit: string, workspace: string,
 *   isolated?: true, sandbox?: true, branch?: string, isolationReason?: 'dirty-main-tree', setup?: SetupResult[], mergeCommit?: string,
 *   status: 'planned' | 'correcting' | 'executing' | 'awaiting-executor' | 'awaiting-evaluation'
 *     | 'accepted' | 'blocked' | 'interrupted' | 'cancelled' | 'integrated',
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
  if (!Number.isInteger(pid) || pid <= 0) return false;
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
  return task.status === 'executing' && !processIsAlive(task.pid ?? 0);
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
  return withTaskLock(root, id, () => withWorkspaceGate(root, () => {
    const current = recoverTask(root, loadTask(root, id));
    if (current.status === 'interrupted') releaseWorkspace(root, current);
    return current;
  }));
}

/** @param {string} root */
function taskIds(root) {
  let files;
  try {
    files = readdirSync(relayPath(root, 'tasks'));
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return [];
    throw error;
  }
  return files.map((name) => name.endsWith('.json') ? name.slice(0, -5) : '')
    .filter((id) => taskId.test(id))
    .sort((a, b) => a.length - b.length || a.localeCompare(b));
}

/** @param {string} root */
export async function listTasks(root) {
  return Promise.all(taskIds(root).map((id) => readTask(root, id)));
}

/** @param {string} root @param {(id: string) => Promise<Omit<Task, 'id'>>} fieldsFor */
export async function createTask(root, fieldsFor) {
  mkdirSync(relayPath(root, 'tasks'), { recursive: true });

  for (let n = 1; ; n++) {
    const id = `t${String(n).padStart(3, '0')}`;
    const path = taskPath(root, id);
    const reservation = relayPath(root, 'tasks', `.${id}.reserve`);
    if (existsSync(path) || !writeNew(reservation, '')) continue;
    try {
      // A competing creator may have saved this id before we acquired the reservation.
      if (existsSync(path)) continue;
      const task = { id, ...await fieldsFor(id) };
      saveTask(root, task);
      return task;
    } finally {
      rmSync(reservation);
    }
  }
}

/** @template T @param {string} root @param {string} id @param {() => T} transition @param {number} [waitMs] */
export async function withTaskLock(root, id, transition, waitMs) {
  taskPath(root, id);
  return withStateLock(root, `${id}.transition`, `Task ${id} already has a transition in progress.`, transition, waitMs);
}

/** @template T @param {string} root @param {string} name @param {string} busy @param {() => T} transition @param {number} [waitMs] */
export async function withStateLock(root, name, busy, transition, waitMs = 0) {
  const directory = relayPath(root, 'locks');
  mkdirSync(directory, { recursive: true });
  const lock = join(directory, name);
  const pending = mkdtempSync(join(directory, '.transition-'));
  const owner = `${process.pid}-${randomUUID()}`;
  try {
    writeFileSync(join(pending, owner), '');
    const deadline = performance.now() + waitMs;
    for (;;) {
      try {
        // A non-empty directory cannot be replaced by rename, so the owner is visible atomically.
        renameSync(pending, lock);
        break;
      } catch (error) {
        if (!['ENOTEMPTY', 'EEXIST', 'ENOTDIR'].some((code) => hasCode(error, code))) throw error;
        if (reapTransition(lock)) continue;
        if (performance.now() >= deadline) throw new Error(busy);
        await delay(10);
      }
    }
    try {
      return await transition();
    } finally {
      removeTransition(lock, owner);
    }
  } finally {
    rmSync(pending, { recursive: true, force: true });
  }
}

/** @param {string} lock @param {string} [owner] */
function removeTransition(lock, owner) {
  if (owner) rmSync(join(lock, owner), { force: true });
  try {
    rmdirSync(lock);
  } catch (error) {
    // Another process may have claimed the lock after the last owner marker was removed.
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].some((code) => hasCode(error, code))) throw error;
  }
}

/** @param {string} lock */
function reapTransition(lock) {
  let entries;
  try {
    entries = readdirSync(lock);
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return true;
    if (hasCode(error, 'ENOTDIR')) return false;
    throw error;
  }
  const owner = entries[0];
  if (owner) {
    const pid = Number(owner.split('-', 1)[0]);
    if (processIsAlive(pid)) return false;
  }
  removeTransition(lock, owner);
  return true;
}

/** @template T @param {string} root @param {() => T} transition */
export function withWorkspaceGate(root, transition) {
  // These transitions check or update workspace ownership and the running task count together.
  return withStateLock(root, 'workspaces.transition', 'Another workspace transition is in progress.', transition, 5000);
}

/** @param {string} root @param {string} workspace */
function workspaceLockPath(root, workspace) {
  const key = createHash('sha1').update(realpathSync(workspace)).digest('hex');
  return relayPath(root, 'locks', `${key}.lock`);
}

/** @param {string} lock @returns {{taskId: string, pid: number, at: string} | undefined} */
function lockOwner(lock) {
  try {
    const owner = JSON.parse(readFileSync(lock, 'utf8'));
    if (owner && typeof owner.taskId === 'string' && Number.isInteger(owner.pid) && typeof owner.at === 'string') return owner;
    return undefined;
  } catch (error) {
    if (!hasCode(error, 'ENOENT') && !(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

/** @param {string} root */
function activeTasks(root) {
  return taskIds(root).map((id) => loadTask(root, id)).filter((task) =>
    task.status === 'awaiting-executor' || (task.status === 'executing' && !isInterrupted(task))
    || (task.status === 'cancelled' && task.pid && processIsAlive(task.pid)));
}

/** @param {string} root @param {string} workspace @param {Task[]} [active] */
export function requireFreeWorkspace(root, workspace, active = activeTasks(root)) {
  const lock = workspaceLockPath(root, workspace);
  const owner = lockOwner(lock);
  const owned = owner && active.find((task) => task.id === owner.taskId);
  // Tasks already running before workspace locks were introduced still own their workspace.
  const writer = owned ?? active.find((task) => existsSync(task.workspace) && workspaceLockPath(root, task.workspace) === lock);
  if (writer) throw new Error(`workspace locked by ${writer.id}`);
  rmSync(lock, { force: true });
  return lock;
}

/** @param {string} root @param {Task} task @param {number} maxParallel */
export function acquireWorkspace(root, task, maxParallel) {
  const active = activeTasks(root);
  const lock = requireFreeWorkspace(root, task.workspace, active);
  if (active.length >= maxParallel) throw new Error(`maxParallel limit reached (${maxParallel})`);
  if (!writeNew(lock, JSON.stringify({ taskId: task.id, pid: process.pid, at: now().toISOString() }))) {
    throw new Error(`workspace locked by ${lockOwner(lock)?.taskId ?? 'another task'}`);
  }
}

/** @param {string} root @param {Task} task */
export function releaseWorkspace(root, task) {
  if (!existsSync(task.workspace)) return;
  const lock = workspaceLockPath(root, task.workspace);
  if (lockOwner(lock)?.taskId === task.id) rmSync(lock, { force: true });
}
