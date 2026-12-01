// @ts-check

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { briefPath, writeBrief } from './brief.mjs';
import { emptyBrain } from './brain.mjs';
import { cancelCodex, runCodex } from './codex.mjs';
import { defaults, loadConfig } from './config.mjs';
import { collectEvidence, noProgress, runShellCommand } from './evidence.mjs';
import {
  addWorktree, checkpoint, currentBranch, deleteBranch, head, integrateBranch, isDirty, merge, mergeInProgress,
  removeWorktree, requireWorktreeBranch, resetWorktree, workspaceDiff,
} from './git.mjs';
import { parseReport } from './report.mjs';
import { route, routeAfterProviderError } from './router.mjs';
import { prepareSandcastle } from './sandcastle.mjs';
import { containsCredentials, redact, refuseSecrets } from './secrets.mjs';
import {
  acquireWorkspace, createTask, hasCode, loadTask, now, processIsAlive, readTask, recoverTask,
  relayPath, releaseWorkspace, requireFreeWorkspace, saveTask, stopAttempt, withTaskLock, withWorkspaceGate, writeNew,
} from './store.mjs';

/** @typedef {Extract<import('./store.mjs').RunningAttempt, {executor: 'sonnet'}>} SonnetAttempt */
/** @typedef {import('./store.mjs').Task} Task */
/** @typedef {import('./store.mjs').FinishedAttempt} FinishedAttempt */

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
 * @param {{title?: string, criterion?: string[], 'brief-file'?: string, kind?: string, verify?: string[], isolate?: boolean, sandbox?: boolean}} options
 */
export function plan(root, options) {
  const { sandcastle, worktreeSetup, verifyTimeoutSeconds } = loadConfig(root);
  if (options.sandbox && sandcastle.enabled !== true) {
    throw new Error('--sandbox requires sandcastle.enabled to be true.');
  }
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
  const baseCommit = head(root);
  const autoIsolate = !options.isolate && !options.sandbox && isDirty(root, true);
  return createTask(root, async (id) => {
    /** @type {Omit<Task, 'id'>} */
    const fields = {
      title, kind, criteria, brief, verify, baseCommit, workspace: root,
      status: 'planned', attempts: [], createdAt: at, updatedAt: at,
    };
    if (options.sandbox) fields.sandbox = true;
    if (options.isolate || options.sandbox || autoIsolate) {
      fields.workspace = relayPath(root, 'worktrees', id);
      fields.branch = `relay/${id}`;
      fields.isolated = true;
      if (autoIsolate) fields.isolationReason = 'dirty-main-tree';
      addWorktree(root, fields.workspace, fields.branch, baseCommit);
      try {
        fields.setup = [];
        const env = { ...process.env, RELAY_ROOT: root, RELAY_TASK_ID: id };
        for (const command of worktreeSetup) {
          const result = await runShellCommand(fields.workspace, command, verifyTimeoutSeconds * 1000, env);
          if (result.timedOut || result.exitCode !== 0) {
            const exitCode = result.timedOut ? 124 : result.exitCode;
            throw new Error(`worktree setup failed: ${result.command} (exit ${exitCode}): ${result.outputTail.slice(-500)}`);
          }
          fields.setup.push({ command: result.command, exitCode: result.exitCode, durationMs: result.durationMs });
        }
      } catch (error) {
        removeWorktree(root, fields.workspace);
        deleteBranch(root, fields.branch);
        throw error;
      }
    }
    return fields;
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
  task.status = attempt.backend === 'claude-subagent' ? 'awaiting-executor' : 'executing';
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
    releaseWorkspace(root, task);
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
  const started = await withTaskLock(root, id, () => withWorkspaceGate(root, async () => {
    const config = loadConfig(root);
    const task = recoverTask(root, loadTask(root, id));
    if (task.status !== 'planned' && task.status !== 'correcting') {
      throw new Error(`Cannot delegate task ${id} from status ${task.status}.`);
    }
    const routing = route(root, task, config, explicitExecutor);
    if (task.isolated || task.sandbox) requireTaskWorktree(root, task);
    acquireWorkspace(root, task, config.maxParallel);
    try {
      if ('backend' in routing) {
        const prepared = await prepareSandcastle(root, config.sandcastle);
        if ('reason' in prepared) {
          task.status = 'blocked';
          task.blockedReason = 'sandcastle-preflight';
          task.updatedAt = now().toISOString();
          saveTask(root, task);
          releaseWorkspace(root, task);
          return { action: 'blocked', reason: `sandcastle preflight: ${prepared.reason}`, task };
        }
        try {
          /** @type {Extract<import('./store.mjs').RunningAttempt, {backend: 'sandcastle'}>} */
          const attempt = { ...nextAttempt(task), executor: prepared.agent, backend: 'sandcastle' };
          task.pid = process.pid;
          const prompt = readFileSync(startAttempt(root, task, attempt), 'utf8');
          return { attempt, completion: prepared.run(id, task.workspace, attempt.n, prompt), config, close: prepared.close };
        } catch (error) {
          await prepared.close();
          throw error;
        }
      }
      const { executor, reason } = routing;
      if (executor !== 'codex') return handoff(root, task, config, { executor, reason });
      const previous = task.attempts.at(-1);
      // Attempts from ticket 01 ran in place and did not store a workspace.
      const resumeLast = task.status === 'correcting' && previous?.backend === 'codex-plugin'
        && (previous.workspace ?? root) === task.workspace;
      /** @type {Extract<import('./store.mjs').RunningAttempt, {backend: 'codex-plugin'}>} */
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
      return { attempt, completion, config };
    } catch (error) {
      releaseWorkspace(root, task);
      throw error;
    }
  }));
  if ('action' in started) return started;

  const { attempt, completion, config } = started;
  const result = await completion;
  const finished = withTaskLock(root, id, () => withWorkspaceGate(root, () => {
    const task = loadTask(root, id);
    if (task.status === 'cancelled') {
      if (attempt.backend === 'sandcastle' && task.pid === process.pid) {
        delete task.pid;
        saveTask(root, task);
        releaseWorkspace(root, task);
      }
      return { action: 'cancelled', task };
    }
    if (task.status !== 'executing' || task.pid !== process.pid || task.attempts.at(-1)?.n !== attempt.n) {
      throw new Error(`Task ${id} is no longer executing attempt ${attempt.n}.`);
    }
    const endedAt = now().toISOString();
    delete task.pid;
    if ('providerError' in result) {
      const { exitCode, stdout, stderr, durationMs, providerError } = result;
      task.attempts[task.attempts.length - 1] = {
        ...attempt, endedAt, durationMs, exitCode,
        outcome: providerError ? `provider-error:${providerError}` : exitCode === 0 ? 'completed' : 'executor-error',
        report: parseReport(stdout), outputTail: redact(stdout + stderr).slice(-4000),
      };
      if (providerError) return handoff(root, task, config, routeAfterProviderError(root, providerError, config, endedAt));
    } else {
      task.attempts[task.attempts.length - 1] = { ...attempt, endedAt, ...result };
    }
    return awaitEvaluation(root, task, endedAt);
  }), attempt.backend === 'sandcastle' ? 5000 : 0);
  return started.close ? finished.finally(started.close) : finished;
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
  return withTaskLock(root, id, () => withWorkspaceGate(root, () => {
    const task = loadTask(root, id);
    if (['accepted', 'cancelled', 'integrated'].includes(task.status)) {
      throw new Error(`Cannot cancel task ${id} from status ${task.status}.`);
    }
    const executing = task.status === 'executing';
    const { pid } = task;
    const attempt = task.attempts.at(-1);
    if (executing && attempt?.backend === 'codex-plugin' && !('endedAt' in attempt)
        && attempt.pid && Number.isInteger(attempt.pid) && attempt.pid > 0) {
      terminate(-attempt.pid);
    }
    stopAttempt(task, 'cancelled');
    const stoppingSandcastle = executing && attempt?.backend === 'sandcastle' && pid && processIsAlive(pid);
    if (stoppingSandcastle) task.pid = pid;
    saveTask(root, task);
    if (!stoppingSandcastle) releaseWorkspace(root, task);
    if (executing) {
      if (pid && Number.isInteger(pid) && pid > 0 && pid !== process.pid && processIsAlive(pid)) terminate(pid);
      if (attempt?.backend !== 'sandcastle') cancelCodex(task.workspace);
    }
    return { action: 'cancelled', task };
  }));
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
      return undefined;
    case 'cancelled':
      return task.pid && processIsAlive(task.pid) ? { action: 'wait', task } : undefined;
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
    delete task.pid;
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
  releaseWorkspace(root, task);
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
    return withWorkspaceGate(root, () => awaitEvaluation(root, task, endedAt));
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
    const snapshot = await workspaceDiff(task.workspace, task.baseCommit, task);
    attempt.evidence = await collectEvidence(
      root, task, attempt.n, snapshot, task.verify ?? config.verify, config.verifyTimeoutSeconds,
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
  return withTaskLock(root, id, async () => {
    const task = loadTask(root, id);
    const attempt = evaluationAttempt(task, decision);
    const at = now().toISOString();
    task.updatedAt = at;
    if (decision === 'accept') {
      requirePassingEvidence(attempt, options['allow-empty']);
      attempt.verdict = { decision, at };
      await checkpointAttempt(root, task, attempt, decision);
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
    await checkpointAttempt(root, task, attempt, decision);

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

/** @param {string} root @param {Task} task */
function requireTaskWorktree(root, task) {
  const branch = `relay/${task.id}`;
  if (task.branch !== branch || task.workspace !== relayPath(root, 'worktrees', task.id)) {
    throw new Error(`Expected task ${task.id} to have an isolated worktree on ${branch}.`);
  }
  requireWorktreeBranch(task.workspace, branch);
}

/** @param {string} root @param {Task} task @param {FinishedAttempt} attempt @param {'accept' | 'reject'} decision */
async function checkpointAttempt(root, task, attempt, decision) {
  if (!task.isolated) return;
  requireTaskWorktree(root, task);
  const { workspace, baseCommit } = task;
  if (!isDirty(workspace) && !mergeInProgress(workspace)) {
    if (attempt.backend === 'sandcastle') {
      const sha = head(workspace);
      if (sha !== baseCommit) attempt.checkpoint = sha;
    }
    return;
  }

  const { diff } = await workspaceDiff(workspace, head(workspace), { excludeRelay: false });
  if (containsCredentials(diff.toString())) {
    if (decision === 'reject') return;
    throw new Error('Checkpoint refused: the worktree diff contains a possible credential.');
  }
  const hash = attempt.evidence?.diffHash ?? createHash('sha256')
    .update((await workspaceDiff(workspace, baseCommit, task)).diff).digest('hex');
  const message = `relay(${task.id}): attempt ${attempt.n} ${decision} [${attempt.executor}] diff:${hash.slice(0, 12)}`;
  const sha = checkpoint(workspace, message);
  if (sha) attempt.checkpoint = sha;
}

/** @param {string} root @param {string} id @param {string} [to] */
export function rollback(root, id, to) {
  return withTaskLock(root, id, () => {
    const task = recoverTask(root, loadTask(root, id));
    if (!task.isolated) throw new Error('rollback only applies to isolated tasks.');
    if (['executing', 'awaiting-executor', 'integrated'].includes(task.status)
        || (task.status === 'cancelled' && task.pid && processIsAlive(task.pid))) {
      throw new Error(`rollback refused: task ${id} is ${task.status}.`);
    }
    if (to !== undefined && (!/^\d+$/.test(to) || !Number.isSafeInteger(Number(to)))) {
      throw new Error('rollback refused: --to must be a non-negative attempt number.');
    }
    const n = to === undefined ? undefined : Number(to);
    const attempt = task.attempts.slice().reverse().find((item) =>
      'endedAt' in item && item.checkpoint && (n === undefined || n === item.n));
    const target = n === 0 ? task.baseCommit : attempt && 'endedAt' in attempt ? attempt.checkpoint : undefined;
    if (!target) throw new Error('rollback refused: no matching checkpoint. Use --to 0 to restore the base commit.');
    requireTaskWorktree(root, task);
    resetWorktree(task.workspace, target);
    task.status = n === 0 ? 'planned' : 'correcting';
    delete task.blockedReason;
    task.updatedAt = now().toISOString();
    saveTask(root, task);
    return { action: 'delegate', task };
  });
}

/** @param {string} root @param {string} id @param {boolean} [allowProtected] */
export function integrate(root, id, allowProtected) {
  return withTaskLock(root, id, () => withWorkspaceGate(root, async () => {
    const task = loadTask(root, id);
    if (task.status !== 'accepted' || !task.isolated) {
      throw new Error('integrate only applies to accepted isolated tasks.');
    }
    requireFreeWorkspace(root, root);
    const branch = currentBranch(root);
    if (!branch) throw new Error('integrate refused: the main worktree has a detached HEAD.');
    if (!allowProtected && loadConfig(root).protectedBranches.includes(branch)) {
      throw new Error(`integrate refused: branch ${branch} is protected. Pass --allow-protected to integrate.`);
    }
    if (isDirty(root, true) || mergeInProgress(root)) throw new Error('integrate refused: the main worktree is dirty.');
    const attempt = task.attempts.at(-1);
    if (!attempt || !('endedAt' in attempt) || attempt.verdict?.decision !== 'accept') {
      throw new Error('integrate refused: the task has no accepted attempt.');
    }
    await checkpointAttempt(root, task, attempt, 'accept');
    saveTask(root, task);

    const conflicts = integrateBranch(root, `relay/${id}`, `relay: integrate ${id} ${task.title}`);
    if (conflicts.length) {
      const reverseConflicts = merge(task.workspace, branch);
      const files = (reverseConflicts.length ? reverseConflicts : conflicts).map(redact);
      const at = now().toISOString();
      attempt.verdict = { decision: 'reject', at, feedback: redact(`Resolve merge conflicts with ${branch} in: ${files.join(', ')}`) };
      task.status = 'correcting';
      task.updatedAt = at;
      saveTask(root, task);
      return { action: 'delegate', reason: 'merge-conflict', files };
    }

    const mergeCommit = head(root);
    removeWorktree(root, task.workspace);
    task.status = 'integrated';
    task.mergeCommit = mergeCommit;
    task.updatedAt = now().toISOString();
    saveTask(root, task);
    return { action: 'done', mergeCommit };
  }));
}
