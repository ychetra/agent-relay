// @ts-check

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** @typedef {import('./lib/store.mjs').Task} Task */
/** @typedef {{
 *   id?: string, action?: string, task?: Task, agent?: string, workspace?: string,
 *   attempts?: Task['attempts'], allPassed?: boolean, secretsDetected?: boolean,
 *   verify?: {command: string, exitCode: number, timedOut: boolean}[]
 * }} RelayResponse */
/** @typedef {{name: string, passed: boolean, durationMs: number, attempts: number, error?: string, note?: string}} StageResult */

const cli = fileURLToPath(new URL('./relay.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('../tests/fixtures/fake-companion.mjs', import.meta.url));
const verifyCommand = 'node --test';
const correction = 'Also export a `sumAll(numbers)` function and test it';
const author = 'agent-relay-smoke@localhost';

// Use the installed companion for real stages and keep inherited Git settings out of the test repo.
const smokeEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.startsWith('GIT_') && !key.startsWith('FAKE_CODEX_') &&
    key !== 'AGENT_RELAY_CODEX_COMPANION' && key !== 'AGENT_RELAY_NOW')),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'AgentRelay Smoke',
  GIT_AUTHOR_EMAIL: author,
  GIT_COMMITTER_NAME: 'AgentRelay Smoke',
  GIT_COMMITTER_EMAIL: author,
};

class SmokeFailure extends Error {}

/** @param {unknown} condition @param {string} message @returns {asserts condition} */
function requireCheck(condition, message) {
  if (!condition) throw new SmokeFailure(message);
}

/** @param {unknown} error */
function failureMessage(error) {
  // Provider output, subprocess errors and assertion contents can include account details.
  return error instanceof SmokeFailure ? error.message : 'Unexpected smoke test error.';
}

/** @param {string} root @param {string[]} args @param {NodeJS.ProcessEnv} [overrides] */
function relay(root, args, overrides) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: root, env: { ...smokeEnv, ...overrides }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  requireCheck(result.status === 0, `relay ${args[0]} failed.`);
  try {
    return /** @type {RelayResponse} */ (JSON.parse(result.stdout));
  } catch {
    throw new SmokeFailure(`relay ${args[0]} returned invalid JSON.`);
  }
}

/** @param {string} root @param {string[]} args */
function git(root, args) {
  const result = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: root, env: smokeEnv, stdio: 'ignore',
  });
  requireCheck(result.status === 0, `Git ${args[0]} failed in the disposable repository.`);
}

/** @param {string} root */
function prepareRepo(root) {
  git(root, ['init', '--initial-branch=smoke']);
  writeFileSync(join(root, 'sum.mjs'), 'export const sum = (a, b) => a - b;\n');
  writeFileSync(join(root, 'sum.test.mjs'), [
    "import assert from 'node:assert/strict';",
    "import { test } from 'node:test';",
    "import { sum } from './sum.mjs';",
    '',
    "test('sum adds two numbers', () => assert.equal(sum(2, 3), 5));",
    '',
  ].join('\n'));
  git(root, ['add', 'sum.mjs', 'sum.test.mjs']);
  git(root, ['commit', '--no-gpg-sign', '-m', 'Seed smoke test with a failing sum']);
  relay(root, ['init']);
  relay(root, ['config', 'set', 'verify', JSON.stringify([verifyCommand])]);
}

/** @param {string} root @param {string} id @param {number} n */
function delegateToCodex(root, id, n) {
  const { action, task } = relay(root, ['delegate', id]);
  const attempt = task?.attempts.at(-1);
  requireCheck(action === 'evaluate' && task?.status === 'awaiting-evaluation',
    'Codex did not reach evaluation. Check /codex:setup and provider availability.');
  requireCheck(attempt?.n === n && attempt.executor === 'codex' && attempt.backend === 'codex-plugin' &&
    'outcome' in attempt && attempt.outcome === 'completed', 'The real Codex attempt did not complete successfully.');
  return task.workspace;
}

/** @param {string} root @param {string} id */
function checkEvidence(root, id) {
  const evidence = relay(root, ['evidence', id]);
  requireCheck(evidence.allPassed && !evidence.secretsDetected && evidence.verify?.some(({ command, exitCode, timedOut }) =>
    command === verifyCommand && exitCode === 0 && !timedOut), 'Evidence did not include a passing node --test run.');
}

/** @param {string} workspace @param {string} source @param {string} message */
function checkModule(workspace, source, message) {
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', source], {
    cwd: workspace, env: smokeEnv, stdio: 'ignore', timeout: 10_000, killSignal: 'SIGKILL',
  });
  requireCheck(result.status === 0, message);
}

/** @param {string} root @param {string} id */
function accept(root, id) {
  const { action, task } = relay(root, ['verdict', id, 'accept']);
  requireCheck(action === 'done' && task?.status === 'accepted', 'The task was not accepted.');
}

/** @type {{name: string, title: string, criterion: string, run: (root: string, id: string) => void, note?: string}[]} */
const stages = [
  {
    name: 'real-delegation', title: 'fix sum', criterion: 'sum(2, 3) returns 5 and the existing tests pass',
    run(root, id) {
      const workspace = delegateToCodex(root, id, 1);
      checkEvidence(root, id);
      checkModule(workspace, `
        import assert from 'node:assert/strict';
        import { sum } from './sum.mjs';
        assert.equal(sum(2, 3), 5);
      `, 'sum did not add two numbers.');
      accept(root, id);
      // The next task starts from the accepted fix in the disposable repo.
      requireCheck(relay(root, ['integrate', id]).action === 'done', 'The accepted fix did not integrate.');
    },
  },
  {
    name: 'rejection-and-correction', title: 'add input validation',
    criterion: 'sum throws TypeError for non-number input',
    run(root, id) {
      delegateToCodex(root, id, 1);
      relay(root, ['evidence', id]);
      const rejected = relay(root, ['verdict', id, 'reject', '--feedback', correction]);
      requireCheck(rejected.action === 'delegate' && rejected.task?.status === 'correcting',
        'The intentional rejection did not start a correction.');
      const workspace = delegateToCodex(root, id, 2);
      checkEvidence(root, id);
      checkModule(workspace, `
        import assert from 'node:assert/strict';
        import { sum, sumAll } from './sum.mjs';
        assert.throws(() => sum('1', 2), TypeError);
        assert.throws(() => sum(1, '2'), TypeError);
        assert.equal(sumAll([1, 2, 3]), 6);
      `, 'The correction did not provide input validation and a working sumAll export.');
      accept(root, id);
    },
  },
  {
    name: 'simulated-quota-handoff', title: 'preserve changes after quota',
    criterion: 'Partial Codex changes survive the fallback handoff',
    note: 'Stopped at the handoff. Claude Code is needed to spawn the Sonnet executor.',
    run(root, id) {
      const { action, agent, workspace, task } = relay(root, ['delegate', id, '--executor', 'codex'], {
        AGENT_RELAY_CODEX_COMPANION: fixture, FAKE_CODEX_MODE: 'quota',
      });
      requireCheck(action === 'spawn-subagent' && agent === 'agent-relay:sonnet-executor' &&
        task?.status === 'awaiting-executor' && workspace === task.workspace, 'Expected a Sonnet handoff in the task workspace.');
      const [failed, pending] = task.attempts;
      requireCheck(failed?.workspace === workspace && 'outcome' in failed && failed.outcome === 'provider-error:quota' &&
        pending?.executor === 'sonnet' && pending.routing?.reason === 'codex-cooldown:quota' &&
        !('endedAt' in pending), 'Expected a recorded quota error and a pending Sonnet attempt.');
      const partialFile = join(workspace, 'partial-output.txt');
      requireCheck(existsSync(partialFile) && readFileSync(partialFile, 'utf8') === 'Partial Codex changes\n',
        'The quota handoff did not preserve the partial changes.');
    },
  },
];

/** @param {string} root @param {(typeof stages)[number]} stage @returns {StageResult} */
function runStage(root, stage) {
  const started = performance.now();
  /** @type {StageResult} */
  const result = { name: stage.name, passed: false, durationMs: 0, attempts: 0 };
  let id;
  console.error(`Running ${stage.name}…`);
  try {
    ({ id } = relay(root, ['task', 'create', '--title', stage.title, '--criterion', stage.criterion, '--isolate']));
    requireCheck(id, 'Task creation did not return a task id.');
    stage.run(root, id);
    result.passed = true;
    if (stage.note) result.note = stage.note;
  } catch (error) {
    result.error = failureMessage(error);
  }
  if (id) {
    try {
      const { attempts } = relay(root, ['status', id, '--json']);
      requireCheck(Array.isArray(attempts), 'Task status did not include attempt history.');
      result.attempts = attempts.length;
    } catch (error) {
      result.passed = false;
      result.error ??= failureMessage(error);
    }
  }
  result.durationMs = Math.round(performance.now() - started);
  console.error(`${stage.name} ${result.passed ? 'passed' : 'failed'}.`);
  return result;
}

/** @param {boolean} keep */
function smoke(keep) {
  const started = performance.now();
  /** @type {StageResult[]} */
  const results = [];
  let root;
  let error;
  try {
    root = mkdtempSync(join(tmpdir(), 'agent-relay-smoke-'));
    root = realpathSync(root);
    prepareRepo(root);
    for (const stage of stages) results.push(runStage(root, stage));
  } catch (failure) {
    error = failureMessage(failure);
  } finally {
    if (root && !keep) {
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {
        error ??= 'Could not remove the disposable repository.';
      }
    }
  }
  for (const { name } of stages.slice(results.length)) {
    results.push({ name, passed: false, durationMs: 0, attempts: 0, error: 'Stage did not start.' });
  }
  const passed = !error && results.every((result) => result.passed);
  console.log(JSON.stringify({
    passed, durationMs: Math.round(performance.now() - started), stages: results,
    ...(error && { error }), ...(keep && root && { repository: root }),
  }, null, 2));
  if (!passed) process.exitCode = 1;
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log('Usage: node scripts/smoke.mjs [--keep]\n\nRun real Codex delegation and correction, then verify a simulated quota handoff.\nRequires the official Codex plugin and a ready Codex login.\nUse --keep to retain the disposable Git repository.');
} else if (args.length === 0 || (args.length === 1 && args[0] === '--keep')) {
  smoke(args.includes('--keep'));
} else {
  console.error('Usage: node scripts/smoke.mjs [--keep]');
  process.exitCode = 1;
}
