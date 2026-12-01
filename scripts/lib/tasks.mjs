// @ts-check

import { mkdirSync, readFileSync } from 'node:fs';
import { briefPath, writeBrief } from './brief.mjs';
import { emptyBrain } from './brain.mjs';
import { cancelCodex, runCodex } from './codex.mjs';
import { defaults, loadConfig } from './config.mjs';
import { collectEvidence, noProgress } from './evidence.mjs';
import { parseReport } from './report.mjs';
import { route, routeAfterProviderError } from './router.mjs';
import { redact, refuseSecrets } from './secrets.mjs';
import {
  baseCommit, createTask, hasCode, loadTask, now, processIsAlive, readTask, recoverTask, relayPath, saveTask, stopAttempt,
  withTaskLock, writeNew,
} from './store.mjs';

/** @typedef {Extract<import('./store.mjs').RunningAttempt, {executor: 'sonnet'}>} SonnetAttempt */

/** @param {string} root */
export function init(root) {
  mkdirSync(relayPath(root), { recursive: true });
  const contents = {
    'config.json': JSON.stringify(defaults, null, 2) + '\n',
    'brain.md': emptyBrain,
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
  const at = now().toISOString();
  return createTask(root, {
    title, kind, criteria, brief, verify, baseCommit: baseCommit(root), workspace: root,
    status: 'planned', attempts: [], createdAt: at, updatedAt: at,
  });
}

/**
 * @param {string} root @param {import('./store.mjs').Task} task
 * @param {import('./store.mjs').RunningAttempt} attempt
 */
function startAttempt(root, task, attempt) {
  const promptFile = writeBrief(root, task, attempt);
  task.attempts.push(attempt);
  task.updatedAt = attempt.startedAt;
  task.status = attempt.executor === 'codex' ? 'executing' : 'awaiting-executor';
  saveTask(root, task);
  return promptFile;
}

/** @param {import('./store.mjs').Task} task */
function nextAttempt(task) {
  return { n: (task.attempts.at(-1)?.n ?? 0) + 1, workspace: task.workspace, startedAt: now().toISOString() };
}

/** @param {import('./store.mjs').Task} task @param {string} command */
function pendingSonnetAttempt(task, command) {
  const attempt = task.attempts.at(-1);
  if (attempt?.executor !== 'sonnet' || 'endedAt' in attempt) {
    throw new Error(`${command} refused: no pending Sonnet attempt.`);
  }
  return attempt;
}

/** @param {string} root @param {import('./store.mjs').Task} task @param {SonnetAttempt} attempt */
function sonnetHandoff(root, task, attempt) {
  return {
    action: 'spawn-subagent', agent: 'agent-relay:sonnet-executor',
    model: attempt.model ?? loadConfig(root).executors.fallback.model,
    promptFile: briefPath(root, task.id, attempt.n), workspace: attempt.workspace ?? task.workspace, task,
  };
}

/**
 * @param {string} root @param {import('./store.mjs').Task} task @param {typeof defaults} config
 * @param {import('./router.mjs').Fallback} routing
 */
function handoff(root, task, config, routing) {
  const { executor, reason } = routing;
  if (executor === null) {
    task.status = 'blocked';
    task.blockedReason = 'no-executor';
    task.updatedAt = now().toISOString();
    saveTask(root, task);
    return { action: 'blocked', reason: `no executor available: ${reason}`, task };
  }
  /** @type {SonnetAttempt} */
  const attempt = {
    ...nextAttempt(task), executor, backend: 'claude-subagent', model: config.executors.fallback.model,
    routing: { executor, reason },
  };
  startAttempt(root, task, attempt);
  return sonnetHandoff(root, task, attempt);
}

/** @param {string} root @param {string} id @param {import('./router.mjs').Routing['executor']} [explicitExecutor] */
export async function delegate(root, id, explicitExecutor) {
  const config = loadConfig(root);
  const started = await withTaskLock(root, id, () => {
    const task = recoverTask(root, loadTask(root, id));
    if (task.status !== 'planned' && task.status !== 'correcting') {
      throw new Error(`Cannot delegate task ${id} from status ${task.status}.`);
    }
    const { executor, reason } = route(root, task, config, explicitExecutor);
    if (executor !== 'codex') return handoff(root, task, config, { executor, reason });
    const previous = task.attempts.at(-1);
    // Attempts from ticket 01 ran in place and did not store a workspace.
    const resumeLast = task.status === 'correcting' && previous?.executor === 'codex'
      && (previous.workspace ?? root) === task.workspace;
    /** @type {Extract<import('./store.mjs').RunningAttempt, {executor: 'codex'}>} */
    const attempt = {
      ...nextAttempt(task), executor, backend: 'codex-plugin', pid: null, routing: { executor, reason },
    };
    task.pid = process.pid;
    const prompt = startAttempt(root, task, attempt);
    const completion = runCodex({
      workspace: task.workspace, prompt, ...config.executors.codex, resumeLast,
    }, (pid) => {
      attempt.pid = pid;
      saveTask(root, task);
    });
    return { attempt, completion };
  });
  if ('action' in started) return started;

  const { attempt, completion } = started;
  const { exitCode, stdout, stderr, durationMs, providerError } = await completion;
  return withTaskLock(root, id, () => {
    const task = loadTask(root, id);
    if (task.status === 'cancelled') return { action: 'cancelled', task };
    if (task.status !== 'executing' || task.pid !== process.pid || task.attempts.at(-1)?.n !== attempt.n) {
      throw new Error(`Task ${id} is no longer executing attempt ${attempt.n}.`);
    }
    const endedAt = now().toISOString();
    task.attempts[task.attempts.length - 1] = {
      ...attempt, endedAt, durationMs, exitCode,
      outcome: providerError ? `provider-error:${providerError}` : exitCode === 0 ? 'completed' : 'executor-error',
      report: parseReport(stdout), outputTail: redact(stdout + stderr).slice(-4000),
    };
    delete task.pid;
    if (providerError) return handoff(root, task, config, routeAfterProviderError(root, providerError, config, endedAt));
    return awaitEvaluation(root, task, endedAt);
  });
}

/** @param {number} target */
function terminate(target) {
  try {
    process.kill(target, 'SIGTERM');
  } catch (error) {
    if (!hasCode(error, 'ESRCH')) throw error;
  }
}

/** @param {string} root @param {string} id */
export function cancel(root, id) {
  return withTaskLock(root, id, () => {
    const task = loadTask(root, id);
    if (task.status === 'accepted' || task.status === 'cancelled') {
      throw new Error(`Cannot cancel task ${id} from status ${task.status}.`);
    }
    const executing = task.status === 'executing';
    const { pid } = task;
    const attempt = task.attempts.at(-1);
    if (executing && attempt?.executor === 'codex' && !('endedAt' in attempt)
        && attempt.pid && Number.isInteger(attempt.pid) && attempt.pid > 0) {
      terminate(-attempt.pid);
    }
    stopAttempt(task, 'cancelled');
    saveTask(root, task);
    if (executing) {
      if (pid && Number.isInteger(pid) && pid > 0 && pid !== process.pid && processIsAlive(pid)) terminate(pid);
      cancelCodex(task.workspace);
    }
    return { action: 'cancelled', task };
  });
}

/** @param {string} root @param {import('./store.mjs').Task} task */
function resumeAction(root, task) {
  switch (task.status) {
    case 'planned':
    case 'correcting':
      return { action: 'delegate', task };
    case 'awaiting-evaluation':
      return { action: 'evaluate', task };
    case 'awaiting-executor':
      return sonnetHandoff(root, task, pendingSonnetAttempt(task, 'resume'));
    case 'executing':
      return { action: 'wait', task };
    case 'accepted':
      throw new Error('already accepted');
    case 'blocked':
    case 'interrupted':
    case 'cancelled':
      return undefined;
    default:
      throw new Error(`Cannot resume task ${task.id} from status ${task.status}.`);
  }
}

/** @param {string} root @param {string} id @param {string} [extend] */
export async function resume(root, id, extend) {
  const extra = Number(extend ?? 0);
  if (extend !== undefined && (!/^\d+$/.test(extend) || extra < 1 || extra > 10)) {
    throw new Error('resume refused: --extend must be an integer from 1 to 10.');
  }
  const next = resumeAction(root, await readTask(root, id));
  if (next) return next;
  return withTaskLock(root, id, () => {
    const task = recoverTask(root, loadTask(root, id));
    const next = resumeAction(root, task);
    if (next) return next;
    if (task.status === 'blocked' && task.blockedReason === 'attempts-exhausted' && !extra) {
      throw new Error('resume refused: attempts exhausted. Pass --extend <n> to add attempts.');
    }
    if (extra) task.extraAttempts = (task.extraAttempts ?? 0) + extra;
    task.status = task.attempts.some((attempt) => 'endedAt' in attempt && (attempt.evidence || attempt.verdict))
      ? 'correcting' : 'planned';
    delete task.blockedReason;
    task.updatedAt = now().toISOString();
    saveTask(root, task);
    return { action: 'delegate', task };
  });
}

/** @param {string} root @param {import('./store.mjs').Task} task @param {string} endedAt */
function awaitEvaluation(root, task, endedAt) {
  task.status = 'awaiting-evaluation';
  task.updatedAt = endedAt;
  saveTask(root, task);
  return { action: 'evaluate', task };
}

/** @param {string} root @param {string} id @param {string} reportFile */
export function record(root, id, reportFile) {
  return withTaskLock(root, id, () => {
    const task = loadTask(root, id);
    if (task.status !== 'awaiting-executor') {
      throw new Error(`record refused: task ${id} is ${task.status}, expected awaiting-executor.`);
    }
    const attempt = pendingSonnetAttempt(task, 'record');
    const output = readFileSync(reportFile, 'utf8');
    const endedAt = now().toISOString();
    task.attempts[task.attempts.length - 1] = {
      ...attempt, endedAt, durationMs: Math.max(0, Date.parse(endedAt) - Date.parse(attempt.startedAt)),
      outcome: 'completed', report: parseReport(output), outputTail: redact(output).slice(-4000),
    };
    return awaitEvaluation(root, task, endedAt);
  });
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
    const { collectedAt, changedFiles, diffStat, diffPath, verify, allPassed, secretsDetected } = attempt.evidence;
    task.updatedAt = collectedAt;
    saveTask(root, task);
    return {
      task: id, attempt: attempt.n, changedFiles, diffStat, diffPath, verify, allPassed, secretsDetected,
      noProgress: noProgress(task),
    };
  });
}

/** @param {import('./store.mjs').FinishedAttempt} attempt @param {boolean} [allowEmpty] */
function requirePassingEvidence(attempt, allowEmpty) {
  const evidence = attempt.evidence;
  if (!evidence) throw new Error('accept refused: the latest attempt has no evidence.');
  if (evidence.secretsDetected) throw new Error('accept refused: the diff contains a possible credential');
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
    const at = now().toISOString();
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
