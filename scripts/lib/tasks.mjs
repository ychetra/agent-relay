// @ts-check

import { mkdirSync, readFileSync } from 'node:fs';
import { writeBrief } from './brief.mjs';
import { resolveCompanion, runCodex } from './codex.mjs';
import { defaults, loadConfig } from './config.mjs';
import { parseReport } from './report.mjs';
import { redact, refuseSecrets } from './secrets.mjs';
import { baseCommit, createTask, loadTask, relayPath, saveTask, withTaskLock, writeNew } from './store.mjs';

const brain = [
  '# Project brain', '## Requirements', '## Decisions', '## Constraints',
  '## Conventions', '## Design', '## Lessons',
].join('\n\n') + '\n';

/** @param {string} root */
export function init(root) {
  mkdirSync(relayPath(root), { recursive: true });
  const contents = {
    'config.json': JSON.stringify(defaults, null, 2) + '\n',
    'brain.md': brain,
    '.gitignore': 'tasks/\nruns/\nlocks/\nworktrees/\nhealth.json\n',
  };
  const created = Object.entries(contents)
    .filter(([name, body]) => writeNew(relayPath(root, name), body))
    .map(([name]) => `.relay/${name}`);
  return { ok: true, root, created };
}

/**
 * @param {string} root
 * @param {{title?: string, criterion?: string[], 'brief-file'?: string, kind?: string, verify?: string[]}} options
 */
export function plan(root, options) {
  loadConfig(root);
  const { title, criterion: criteria, kind = 'feature', verify = null } = options;
  if (!title?.trim()) throw new Error('Provide a task title with --title.');
  if (!criteria?.length || criteria.some((criterion) => !criterion.trim())) {
    throw new Error('Provide at least one non-empty --criterion.');
  }
  if (!['small', 'bug', 'feature', 'large', 'ui', 'architecture'].includes(kind)) {
    throw new Error('Invalid task kind. Choose small, bug, feature, large, ui, or architecture.');
  }
  const brief = options['brief-file'] === undefined ? undefined : readFileSync(options['brief-file'], 'utf8');
  refuseSecrets([root, title, brief ?? '', ...criteria, ...(verify ?? [])]);
  const now = new Date().toISOString();
  return createTask(root, {
    title, kind, criteria, brief, verify, baseCommit: baseCommit(root), workspace: root,
    status: 'planned', attempts: [], createdAt: now, updatedAt: now,
  });
}

/** @param {string} root @param {string} id */
export async function delegate(root, id) {
  const { model, effort } = loadConfig(root).executors.codex;
  const { task, companion, attempt, prompt, resumeLast } = withTaskLock(root, id, () => {
    const task = loadTask(root, id);
    if (task.status !== 'planned' && task.status !== 'correcting') {
      throw new Error(`Cannot delegate task ${id} from status ${task.status}.`);
    }
    const companion = resolveCompanion();
    const previous = task.attempts.at(-1);
    const resumeLast = task.status === 'correcting' && previous?.executor === 'codex';
    /** @type {import('./store.mjs').RunningAttempt} */
    const attempt = {
      n: (previous?.n ?? 0) + 1, executor: 'codex', backend: 'codex-plugin',
      startedAt: new Date().toISOString(), pid: null,
    };
    const prompt = writeBrief(root, task, attempt.n);
    task.status = 'executing';
    task.pid = process.pid;
    task.updatedAt = attempt.startedAt;
    task.attempts.push(attempt);
    saveTask(root, task);
    return { task, companion, attempt, prompt, resumeLast };
  });

  const { exitCode, stdout, stderr, durationMs } = await runCodex(companion, {
    workspace: task.workspace, prompt, model, effort, resumeLast,
  }, (pid) => {
    attempt.pid = pid;
    saveTask(root, task);
  });

  const endedAt = new Date().toISOString();
  task.attempts[task.attempts.length - 1] = {
    ...attempt, endedAt, durationMs, exitCode, outcome: exitCode === 0 ? 'completed' : 'executor-error',
    report: parseReport(stdout), outputTail: redact(stdout + stderr).slice(-4000),
  };
  task.status = 'awaiting-evaluation';
  task.updatedAt = endedAt;
  delete task.pid;
  saveTask(root, task);
  return { action: 'evaluate', task };
}
