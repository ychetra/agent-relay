// @ts-check

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { cli, environment, git, json, repo, run } from './helpers.mjs';

const fake = new URL('./fixtures/fake-sandcastle.mjs', import.meta.url);
const createArgs = ['task', 'create', '--title', 'Write a file', '--criterion', 'sandboxed.txt exists'];
const platformSandbox = process.platform === 'darwin' ? 'seatbelt' : 'bwrap';

/** @param {import('node:test').TestContext} t */
function setup(t) {
  const root = repo(t);
  json(root, ['init']);
  git(root, 'add', '.relay');
  git(root, 'commit', '-qm', 'Initialize Relay');
  const imported = join(root, '.relay', 'sandcastle-import');
  const started = join(root, '.relay', 'sandcastle-run');
  const companion = join(root, '.relay', 'codex-run');
  const env = {
    AGENT_RELAY_SANDCASTLE_MODULE: fileURLToPath(fake),
    FAKE_SANDCASTLE_IMPORT: imported, FAKE_SANDCASTLE_RUN: started,
    FAKE_CODEX_LOG: companion, OPENAI_API_KEY: undefined, CODEX_API_KEY: undefined,
    CLAUDE_CODE_OAUTH_TOKEN: undefined, ANTHROPIC_API_KEY: undefined,
  };
  return { root, env, imported, started, companion };
}

/** @param {string} root */
function enable(root) {
  json(root, ['config', 'set', 'sandcastle.enabled', 'true']);
}

test('a simple task never imports Sandcastle, even when enabled', (t) => {
  const { root, env, imported, started, companion } = setup(t);
  enable(root);
  const task = json(root, createArgs, env);
  assert.equal(json(root, ['delegate', task.id], env).task.attempts[0].backend, 'codex-plugin');
  assert.equal(existsSync(companion), true);
  assert.equal(existsSync(imported), false);
  assert.equal(existsSync(started), false);
});

test('--sandbox refuses disabled config before creating a task or a worktree', (t) => {
  const { root, env, imported } = setup(t);
  assert.match(json(root, [...createArgs, '--sandbox'], env, 1).error, /--sandbox requires sandcastle\.enabled/);
  assert.deepEqual(json(root, ['status', '--json']), { tasks: [] });
  assert.equal(git(root, 'branch', '--list', 'relay/*'), '');
  assert.equal(existsSync(imported), false);
});

test('preflight blocks missing credentials and package, even with an explicit executor', (t) => {
  const { root, env, imported, started, companion } = setup(t);
  enable(root);
  json(root, ['config', 'set', 'sandcastle.agent', '"claudeCode"']);
  const task = json(root, [...createArgs, '--sandbox'], env);
  assert.equal(json(root, ['doctor'], { ...env, FAKE_CODEX_LOG: undefined }).checks.sandcastleReady, false);
  const missingAuth = json(root, ['delegate', task.id, '--executor', 'sonnet'], env);
  assert.equal(missingAuth.action, 'blocked');
  assert.match(missingAuth.reason, /^sandcastle preflight:.*claude setup-token.*CLAUDE_CODE_OAUTH_TOKEN/);
  assert.equal(missingAuth.task.blockedReason, 'sandcastle-preflight');
  assert.deepEqual(missingAuth.task.attempts, []);
  assert.equal(existsSync(imported), false);

  json(root, ['resume', task.id]);
  const noModule = { ...env, AGENT_RELAY_SANDCASTLE_MODULE: undefined, CLAUDE_CODE_OAUTH_TOKEN: randomUUID() };
  const missingPackage = json(root, ['delegate', task.id], noModule);
  assert.match(missingPackage.reason, /^sandcastle preflight:.*install @ai-hero\/sandcastle.*target repository/);
  assert.deepEqual(missingPackage.task.attempts, []);

  json(root, ['resume', task.id]);
  json(root, ['config', 'set', 'sandcastle.sandbox', '"podman"']);
  const missingProvider = json(root, ['delegate', task.id], { ...env, CLAUDE_CODE_OAUTH_TOKEN: randomUUID() });
  assert.match(missingProvider.reason, /^sandcastle preflight: sandbox podman is unavailable/);
  assert.deepEqual(missingProvider.task.attempts, []);
  assert.equal(existsSync(started), false);
  assert.equal(existsSync(companion), false);
});

test('Sandcastle records a committed worktree change, supports rollback, and redacts dotenv values', (t) => {
  const { root, env, started, companion } = setup(t);
  enable(root);
  json(root, ['config', 'set', 'sandcastle.agent', '"claudeCode"']);
  json(root, ['config', 'set', 'sandcastle.model', '"sonnet"']);
  const auth = randomUUID();
  const extra = `${randomUUID()}=tail"with space`;
  mkdirSync(join(root, '.sandcastle'));
  writeFileSync(join(root, '.sandcastle', '.env'), `# test values\nCLAUDE_CODE_OAUTH_TOKEN = '${auth}'\nRELAY_FIXTURE_CONFIG='${extra}'\n`, { mode: 0o600 });
  const task = json(root, [...createArgs, '--sandbox'], env);
  assert.equal(task.sandbox, true);
  assert.equal(task.isolated, true);
  assert.equal(task.branch, `relay/${task.id}`);
  assert.equal(task.workspace, join(root, '.relay', 'worktrees', task.id));
  assert.equal(existsSync(join(task.workspace, '.sandcastle', '.env')), false);
  assert.equal(json(task.workspace, ['doctor'], { ...env, FAKE_CODEX_LOG: undefined }).checks.sandcastleReady, true);
  const result = json(task.workspace, ['delegate', task.id, '--executor', 'codex'], env);
  const [attempt] = result.task.attempts;
  assert.equal(result.action, 'evaluate');
  assert.equal(attempt.backend, 'sandcastle');
  assert.equal(attempt.executor, 'claudeCode');
  assert.equal(attempt.outcome, 'completed');
  assert.equal(attempt.commits, 1);
  assert.equal(attempt.report.summary, 'Completed');
  assert.equal(attempt.report.notes, '[redacted] [redacted]');
  assert.equal(existsSync(started), true);
  assert.equal(existsSync(companion), false);
  assert.equal(existsSync(join(root, 'sandboxed.txt')), false);
  assert.equal(existsSync(join(task.workspace, 'sandboxed.txt')), true);
  assert.deepEqual(json(root, ['evidence', task.id]).changedFiles, ['sandboxed.txt']);
  const accepted = json(root, ['verdict', task.id, 'accept']).task;
  assert.equal(accepted.attempts[0].checkpoint, git(task.workspace, 'rev-parse', 'HEAD'));
  const runs = join(root, '.relay', 'runs', task.id);
  const cliResult = run(root, ['status', task.id, '--json'], env);
  const taskFile = join(root, '.relay', 'tasks', `${task.id}.json`);
  const artifacts = [JSON.stringify(result), cliResult.stdout, cliResult.stderr,
    ...[taskFile, ...readdirSync(runs).map((file) => join(runs, file))].map((file) => readFileSync(file, 'utf8'))];
  for (const artifact of artifacts) {
    assert.equal([auth, extra, JSON.stringify(extra).slice(1, -1)].some((value) => artifact.includes(value)), false,
      'a credential appeared in a Relay artifact');
  }
  const log = readFileSync(join(runs, 'attempt-1.sandcastle.log'), 'utf8');
  assert.ok(log.includes(`Provider claudeCode sonnet via ${platformSandbox}`));
  assert.match(log, /\n\[redacted\]\n\[redacted\]\n$/);
  assert.equal(json(root, ['rollback', task.id, '--to', '0']).action, 'delegate');
  assert.equal(existsSync(join(task.workspace, 'sandboxed.txt')), false);
  assert.equal(json(root, ['rollback', task.id, '--to', '1']).action, 'delegate');
  assert.equal(existsSync(join(task.workspace, 'sandboxed.txt')), true);
});

test('Sandcastle resolves import-only exports from the target repository and redacts failures', (t) => {
  const { root, env, companion } = setup(t);
  enable(root);
  const installed = join(root, 'node_modules', '@ai-hero', 'sandcastle');
  mkdirSync(installed, { recursive: true });
  writeFileSync(join(installed, 'package.json'), JSON.stringify({
    name: '@ai-hero/sandcastle', exports: { '.': { import: './index.mjs' }, './sandboxes/docker': { import: './docker.mjs' } },
  }));
  writeFileSync(join(installed, 'index.mjs'), `export { run, codex, claudeCode } from ${JSON.stringify(fake.href)};\n`);
  writeFileSync(join(installed, 'docker.mjs'), `import { sandboxes } from ${JSON.stringify(fake.href)};\nexport const docker = sandboxes.docker;\n`);
  json(root, ['config', 'set', 'sandcastle.sandbox', '"docker"']);
  const key = randomUUID();
  const overrides = { ...env, AGENT_RELAY_SANDCASTLE_MODULE: undefined, OPENAI_API_KEY: key, FAKE_SANDCASTLE_MODE: 'error' };
  const task = json(root, [...createArgs, '--sandbox'], overrides);
  assert.equal(json(root, ['doctor'], { ...overrides, FAKE_CODEX_LOG: undefined }).checks.sandcastleReady, true);
  const result = json(root, ['delegate', task.id], overrides);
  assert.equal(result.action, 'evaluate');
  assert.equal(result.task.attempts[0].executor, 'codex');
  assert.equal(result.task.attempts[0].outcome, 'executor-error');
  assert.equal(result.task.attempts[0].outputTail, 'executor failed with [redacted]');
  const log = readFileSync(join(root, '.relay', 'runs', task.id, 'attempt-1.sandcastle.log'), 'utf8');
  assert.match(log, /Provider codex .+ via docker/);
  assert.equal(log.includes(key), false);
  assert.equal(existsSync(companion), false);
});

test('cancelling a sandbox attempt aborts its signal', { timeout: 10_000 }, async (t) => {
  const { root, env, started, companion } = setup(t);
  enable(root);
  const overrides = { ...env, CODEX_API_KEY: randomUUID(), FAKE_SANDCASTLE_MODE: 'wait' };
  const task = json(root, [...createArgs, '--sandbox'], overrides);
  const child = spawn(process.execPath, [cli, 'delegate', task.id], { cwd: root, env: environment(overrides) });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  const closed = once(child, 'close');
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  const deadline = Date.now() + 5_000;
  while (!existsSync(started) && Date.now() < deadline) await delay(20);
  assert.equal(existsSync(started), true);
  assert.equal(json(root, ['cancel', task.id], overrides).action, 'cancelled');
  assert.deepEqual(await closed, [0, null]);
  assert.equal(JSON.parse(stdout).task.attempts[0].outcome, 'cancelled');
  assert.equal(readFileSync(join(task.workspace, 'aborted.txt'), 'utf8'), 'received abort');
  assert.equal(json(root, ['resume', task.id]).action, 'delegate');
  assert.equal(existsSync(companion), false);
});

test('real Seatbelt directs a test agent to the task worktree', {
  skip: process.env.AGENT_RELAY_SANDCASTLE_E2E !== '1',
}, async (t) => {
  const { root } = setup(t);
  enable(root);
  const task = json(root, [...createArgs, '--sandbox']);
  const { run: runSandcastle } = await import('@ai-hero/sandcastle');
  const { seatbelt } = await import('@ai-hero/sandcastle/sandboxes/seatbelt');
  const completion = '<promise>COMPLETE</promise>';
  /** @type {import('@ai-hero/sandcastle').AgentProvider} */
  const agent = {
    name: 'seatbelt-test', env: {}, captureSessions: false,
    buildPrintCommand: () => ({ command: `printf 'sandboxed\\n' > sandboxed.txt && printf '%s\\n' '${completion}'` }),
    parseStreamLine: (line) => [{ type: 'text', text: line }],
  };
  const result = await runSandcastle({
    agent, sandbox: seatbelt(), cwd: task.workspace, prompt: 'Write sandboxed.txt.', name: task.id,
    branchStrategy: { type: 'head' }, maxIterations: 1,
    logging: { type: 'file', path: join(root, '.relay', 'seatbelt.log') },
  });
  assert.equal(result.completionSignal, completion);
  assert.equal(readFileSync(join(task.workspace, 'sandboxed.txt'), 'utf8'), 'sandboxed\n');
  assert.equal(existsSync(join(root, 'sandboxed.txt')), false);
});
