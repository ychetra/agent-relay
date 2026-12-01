// @ts-check

import { mkdirSync, readFileSync } from 'node:fs';
import { writeBrief } from './brief.mjs';
import { resolveCompanion, runCodex } from './codex.mjs';
import { defaults, loadConfig } from './config.mjs';
import { collectEvidence, noProgress } from './evidence.mjs';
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
  const { task, companion, attempt, prompt, resumeLast } = await withTaskLock(root, id, () => {
    const task = loadTask(root, id);
    if (task.status !== 'planned' && task.status !== 'correcting') {
      throw new Error(`Cannot delegate task ${id} from status ${task.status}.`);
    }
    const companion = resolveCompanion();
    const previous = task.attempts.at(-1);
    // Attempts from ticket 01 ran in place and did not store a workspace.
    const resumeLast = task.status === 'correcting' && previous?.executor === 'codex'
      && (previous.workspace ?? root) === task.workspace;
    /** @type {import('./store.mjs').RunningAttempt} */
    const attempt = {
      n: (previous?.n ?? 0) + 1, executor: 'codex', backend: 'codex-plugin',
      workspace: task.workspace, startedAt: new Date().toISOString(), pid: null,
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

/** @param {import('./store.mjs').Task} task @param {string} command */
function evaluationAttempt(task, command) {
  if (task.status !== 'awaiting-evaluation') {
    throw new Error(`${command} refused: task ${task.id} is ${task.status}, expected awaiting-evaluation.`);
  }
  const attempt = task.attempts.at(-1);
  if (!attempt || !('endedAt' in attempt)) throw new Error(`${command} refused: no finished attempt.`);
  return attempt;
}

/** @param {string} root @param {string} id */
export function evidence(root, id) {
  return withTaskLock(root, id, async () => {
    const task = loadTask(root, id);
    const attempt = evaluationAttempt(task, 'evidence');
    const config = loadConfig(root);
    attempt.evidence = await collectEvidence(
      root, task, attempt.n, task.verify ?? config.verify, config.verifyTimeoutSeconds,
    );
    const { collectedAt, changedFiles, diffStat, diffPath, verify, allPassed } = attempt.evidence;
    task.updatedAt = collectedAt;
    saveTask(root, task);
    return { task: id, attempt: attempt.n, changedFiles, diffStat, diffPath, verify, allPassed, noProgress: noProgress(task) };
  });
}

/** @param {import('./store.mjs').FinishedAttempt} attempt @param {boolean} [allowEmpty] */
function requirePassingEvidence(attempt, allowEmpty) {
  const evidence = attempt.evidence;
  if (!evidence) throw new Error('accept refused: the latest attempt has no evidence.');
  if (!(Date.parse(evidence.collectedAt) >= Date.parse(attempt.endedAt))) {
    throw new Error('accept refused: the latest attempt has stale evidence.');
  }
  for (const { command, exitCode, timedOut } of evidence.verify) {
    if (timedOut) throw new Error(`accept refused: verify command \`${command}\` timed out.`);
    if (exitCode !== 0) throw new Error(`accept refused: verify command \`${command}\` failed (exit ${exitCode}).`);
  }
  if (!evidence.changedFiles.length && !allowEmpty) {
    throw new Error('accept refused: the diff is empty. Use --allow-empty to accept it.');
  }
}

/**
 * @param {string} root
 * @param {string} id
 * @param {'accept' | 'reject'} decision
 * @param {{'allow-empty'?: boolean, feedback?: string, 'feedback-file'?: string}} options
 */
export function verdict(root, id, decision, options) {
  return withTaskLock(root, id, () => {
    const task = loadTask(root, id);
    const attempt = evaluationAttempt(task, decision);
    const at = new Date().toISOString();
    task.updatedAt = at;
    if (decision === 'accept') {
      requirePassingEvidence(attempt, options['allow-empty']);
      attempt.verdict = { decision, at };
      task.status = 'accepted';
      saveTask(root, task);
      return { action: 'done', task };
    }

    const feedbackFile = options['feedback-file'];
    if (options.feedback !== undefined && feedbackFile !== undefined) {
      throw new Error('reject refused: provide either --feedback or --feedback-file.');
    }
    const feedback = feedbackFile === undefined ? options.feedback : readFileSync(feedbackFile, 'utf8');
    if (!feedback?.trim()) throw new Error('reject refused: provide non-empty feedback with --feedback or --feedback-file.');
    refuseSecrets([feedback]);
    attempt.verdict = { decision, feedback: redact(feedback), at };

    const counted = task.attempts.filter((item) =>
      'outcome' in item && (item.outcome === 'completed' || item.outcome === 'executor-error')).length;
    const limit = loadConfig(root).maxAttempts + (task.extraAttempts ?? 0);
    const reason = counted >= limit ? 'attempts-exhausted' : noProgress(task) ? 'no-progress' : undefined;
    task.status = reason ? 'blocked' : 'correcting';
    if (reason) task.blockedReason = reason;
    saveTask(root, task);
    return reason ? { action: 'blocked', task, reason } : { action: 'delegate', task };
  });
}
