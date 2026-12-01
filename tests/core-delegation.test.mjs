// @ts-check

import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import { cli, environment, fakeCompanion, git, json, repo, run } from './helpers.mjs';

const exec = promisify(execFile);

/** @param {string} path */
function read(path) {
  return readFileSync(path, 'utf8');
}

test('initializes a repo, plans a task, and delegates it to Codex for evaluation', (t) => {
  const root = repo(t);
  const relay = join(root, '.relay');
  const created = json(root, ['init']);
  assert.deepEqual(created, { ok: true, root, created: [
    '.relay/config.json', '.relay/brain.md', '.relay/.gitignore',
  ] });
  const defaults = JSON.parse(read(join(relay, 'config.json')));
  assert.equal(defaults.maxAttempts, 3);
  assert.equal(defaults.executors.codex.model, null);
  assert.equal(defaults.executors.codex.effort, null);
  assert.equal(read(join(relay, '.gitignore')), 'tasks/\nruns/\nlocks/\nworktrees/\nhealth.json\n');
  assert.equal(read(join(relay, 'brain.md')), [
    '# Project brain', '## Requirements', '## Decisions', '## Constraints',
    '## Conventions', '## Design', '## Lessons',
  ].join('\n\n') + '\n');

  const config = { executors: { codex: { model: 'configured-model', effort: 'high' } } };
  const configPath = join(relay, 'config.json');
  writeFileSync(configPath, JSON.stringify(config));
  assert.deepEqual(json(root, ['init']), { ok: true, root, created: [] });
  assert.deepEqual(JSON.parse(read(configPath)), config);

  const contextText = 'Context bodies should stay here.';
  writeFileSync(join(root, 'AGENTS.md'), contextText);
  writeFileSync(join(root, 'GLOSSARY.md'), contextText);
  mkdirSync(join(root, 'docs', 'adr'), { recursive: true });
  writeFileSync(join(root, 'goal.md'), 'Add the requested output.\n');
  git(root, 'add', 'AGENTS.md', 'GLOSSARY.md', 'goal.md');
  git(root, 'commit', '--quiet', '-m', 'Add task planning documents');
  const task = json(root, [
    'task', 'create', '--title', 'Generate output', '--criterion', 'Writes a file',
    '--criterion', 'Reports changes', '--kind', 'small', '--brief-file', 'goal.md',
    '--verify', 'node --test', '--verify', 'git diff --check',
  ]);
  const taskPath = join(relay, 'tasks', 't001.json');
  assert.deepEqual(task, {
    id: 't001', title: 'Generate output', kind: 'small', criteria: ['Writes a file', 'Reports changes'],
    brief: 'Add the requested output.\n', verify: ['node --test', 'git diff --check'],
    baseCommit: git(root, 'rev-parse', 'HEAD'), workspace: root, status: 'planned',
    attempts: [], createdAt: task.createdAt, updatedAt: task.createdAt,
  });
  assert.ok(Number.isFinite(Date.parse(task.createdAt)));
  assert.deepEqual(JSON.parse(read(taskPath)), task);

  const log = join(root, 'companion.log');
  const result = json(root, ['delegate', 't001'], { FAKE_CODEX_LOG: log });
  const prompt = join(relay, 'runs', 't001', 'attempt-1.prompt.md');
  assert.deepEqual(JSON.parse(read(log)), { argv: [
    'task', '--write', '--prompt-file', prompt, '--model', 'configured-model', '--effort', 'high',
  ], cwd: root });
  const brief = read(prompt);
  assert.match(brief, /t001.*Generate output/);
  assert.ok(brief.includes(root));
  assert.match(brief, /only edit files inside/i);
  assert.match(brief, /Add the requested output\./);
  assert.match(brief, /1\. Writes a file\n2\. Reports changes/);
  for (const pointer of ['AGENTS.md', 'GLOSSARY.md', 'docs/adr/', '.relay/brain.md']) {
    assert.ok(brief.includes(pointer), `Missing pointer ${pointer}`);
  }
  assert.doesNotMatch(brief, /CLAUDE\.md|Context bodies should stay here/);
  assert.match(brief, /previous.attempt feedback/i);
  assert.match(brief, /commit.*push.*branch/i);
  assert.match(brief, /no secrets/i);
  assert.match(brief, /run relevant tests/i);
  assert.ok(brief.includes('<relay-report>{"summary": string, "filesChanged": string[], "testsRun": [{"command": string, "passed": boolean}], "notes": string}</relay-report>'));

  assert.equal(read(join(root, 'fake-output.txt')), 'attempt 1\n');
  assert.equal(result.action, 'evaluate');
  assert.equal(result.task.status, 'awaiting-evaluation');
  assert.equal(result.task.attempts.length, 1);
  const [attempt] = result.task.attempts;
  assert.equal(attempt.n, 1);
  assert.equal(attempt.executor, 'codex');
  assert.equal(attempt.backend, 'codex-plugin');
  assert.equal(attempt.exitCode, 0);
  assert.equal(attempt.outcome, 'completed');
  assert.ok(attempt.pid > 0);
  assert.ok(attempt.durationMs >= 0);
  assert.ok(Date.parse(attempt.endedAt) >= Date.parse(attempt.startedAt));
  assert.deepEqual(attempt.report, {
    summary: 'Wrote attempt 1', filesChanged: ['fake-output.txt'], testsRun: [], notes: '',
  });
  assert.match(attempt.outputTail, /<relay-report>/);
  assert.deepEqual(JSON.parse(read(taskPath)), result.task);
  assert.deepEqual(json(root, ['status', 't001', '--json']), result.task);
  assert.deepEqual(json(root, ['status', '--json']), { tasks: [result.task] });
  assert.equal(run(root, ['status']).stdout, 't001 awaiting-evaluation 1 Generate output\n');
});

/** @param {string} cwd @param {string} [title] */
function create(cwd, title = 'Generate output') {
  return json(cwd, ['task', 'create', '--title', title, '--criterion', 'Writes a file']);
}

test('init preserves all existing files and restores individually missing files', (t) => {
  const root = repo(t);
  mkdirSync(join(root, '.relay'));
  writeFileSync(join(root, '.relay', 'brain.md'), 'Existing project brain\n');
  writeFileSync(join(root, '.relay', '.gitignore'), 'local/\n');
  assert.deepEqual(json(root, ['init']).created, ['.relay/config.json']);
  assert.equal(read(join(root, '.relay', 'brain.md')), 'Existing project brain\n');
  assert.equal(read(join(root, '.relay', '.gitignore')), 'local/\n');
  assert.deepEqual(JSON.parse(read(join(root, '.relay', 'config.json'))), {
    maxAttempts: 3, maxParallel: 2, verify: [], verifyTimeoutSeconds: 600, worktreeSetup: [],
    protectedBranches: ['main', 'master'], autoOrchestrate: true,
    codexCooldownMinutes: 30, codexFailureThreshold: 2,
    executors: { codex: { model: null, effort: null }, fallback: { enabled: true, model: 'sonnet' } },
    sandcastle: { enabled: false, sandbox: null, agent: 'codex', model: null },
  });
});

test('refuses to initialize outside git, and refuses invalid task plans', (t) => {
  const root = repo(t, false);
  const outside = root + '-outside';
  mkdirSync(outside);
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  assert.match(json(outside, ['init'], undefined, 1).error, /git repository/i);
  assert.match(json(root, ['task', 'create', '--title', 'Task', '--criterion', 'Check'], undefined, 1).error, /relay init/);
  json(root, ['init']);
  assert.match(json(root, ['task', 'create', '--title', 'Task'], undefined, 1).error, /--criterion/);
  assert.match(json(root, ['task', 'create', '--title', 'Task', '--criterion', 'Check', '--kind', 'typo'], undefined, 1).error, /kind/i);
  assert.match(json(root, ['task', 'create', '--title', 'Task', '--criterion', 'Check'], undefined, 1).error, /no commits/i);
  assert.deepEqual(json(root, ['status', '--json']), { tasks: [] });
});

test('a linked worktree uses the main task store, base commit, and workspace', (t) => {
  const root = repo(t);
  const linked = join(root, '.relay', 'worktrees', 'linked');
  git(root, 'worktree', 'add', '--quiet', '--detach', linked);
  git(linked, 'commit', '--quiet', '--allow-empty', '-m', 'Worktree commit');
  assert.equal(json(linked, ['init']).root, root);
  const task = create(linked);
  assert.equal(task.workspace, root);
  assert.equal(task.baseCommit, git(root, 'rev-parse', 'HEAD'));
  assert.equal(task.kind, 'feature');
  assert.equal(task.verify, null);
  assert.equal(json(linked, ['delegate', task.id]).task.status, 'awaiting-evaluation');
  assert.equal(read(join(root, 'fake-output.txt')), 'attempt 1\n');
  assert.equal(existsSync(join(linked, '.relay')), false);
  assert.equal(existsSync(join(linked, 'fake-output.txt')), false);
});

test('concurrent planners get distinct sequential task ids', async (t) => {
  const root = repo(t);
  json(root, ['init']);
  const results = await Promise.all(Array.from({ length: 8 }, async (_, index) => {
    const { stdout, stderr } = await exec(process.execPath, [
      cli, 'task', 'create', '--title', `Task ${index}`, '--criterion', 'Check',
    ], { cwd: root, env: environment(), timeout: 10000 });
    assert.equal(stderr, '');
    return JSON.parse(stdout);
  }));
  const { tasks } = json(root, ['status', '--json']);
  assert.deepEqual(tasks.map(/** @param {{id: string}} task */ (task) => task.id),
    ['t001', 't002', 't003', 't004', 't005', 't006', 't007', 't008']);
  assert.deepEqual(tasks, results.sort((a, b) => a.id.localeCompare(b.id)));
});

test('finds the installed Codex plugin using CLAUDE_CONFIG_DIR and preserves Codex defaults', (t) => {
  const root = repo(t);
  const config = join(root, '.relay', 'claude');
  const installPath = join(root, '.relay', 'plugin');
  mkdirSync(join(config, 'plugins'), { recursive: true });
  mkdirSync(join(installPath, 'scripts'), { recursive: true });
  copyFileSync(fakeCompanion, join(installPath, 'scripts', 'codex-companion.mjs'));
  writeFileSync(join(config, 'plugins', 'installed_plugins.json'), JSON.stringify({
    version: 2, plugins: { 'codex@openai-codex': [{ installPath }] },
  }));
  json(root, ['init']);
  writeFileSync(join(root, '.relay', 'config.json'), JSON.stringify({ executors: { codex: { effort: 'low' } } }));
  const task = create(root, 'Goal from title');
  const log = join(root, 'companion.log');
  assert.equal(json(root, ['delegate', task.id], {
    AGENT_RELAY_CODEX_COMPANION: undefined, CLAUDE_CONFIG_DIR: config, FAKE_CODEX_LOG: log,
  }).task.attempts[0].outcome, 'completed');
  const prompt = join(root, '.relay', 'runs', task.id, 'attempt-1.prompt.md');
  assert.deepEqual(JSON.parse(read(log)), {
    argv: ['task', '--write', '--prompt-file', prompt, '--effort', 'low'],
    cwd: root,
  });
  assert.match(read(prompt), /## Goal\n\nGoal from title\n/);
});

test('missing companion paths record actionable provider errors and hand off to Sonnet', (t) => {
  const root = repo(t);
  json(root, ['init']);
  for (const env of [
    { AGENT_RELAY_CODEX_COMPANION: join(root, 'missing.mjs') },
    { AGENT_RELAY_CODEX_COMPANION: undefined, CLAUDE_CONFIG_DIR: join(root, 'missing-config') },
  ]) {
    const task = create(root);
    const attempt = json(root, ['delegate', task.id, '--executor', 'codex'], env);
    assert.equal(attempt.action, 'spawn-subagent');
    assert.equal(attempt.task.attempts[0].outcome, 'provider-error:missing');
    assert.match(attempt.task.attempts[0].outputTail, /Codex companion not found.*AGENT_RELAY_CODEX_COMPANION/i);
    assert.deepEqual(json(root, ['status', task.id, '--json']), attempt.task);
    json(root, ['cancel', task.id]);
  }
});

test('records executor errors and missing reports while still handing off for evaluation', (t) => {
  const root = repo(t);
  json(root, ['init']);
  const task = create(root);
  const { action, task: attempted } = json(root, ['delegate', task.id], { FAKE_CODEX_MODE: 'crash' });
  assert.equal(action, 'evaluate');
  assert.equal(attempted.status, 'awaiting-evaluation');
  assert.equal(attempted.attempts[0].exitCode, 1);
  assert.equal(attempted.attempts[0].outcome, 'executor-error');
  assert.equal(attempted.attempts[0].report, null);
  assert.match(attempted.attempts[0].outputTail, /unexpected tool failure/);
  assert.match(json(root, ['delegate', task.id], undefined, 1).error, /awaiting-evaluation/);
  assert.deepEqual(json(root, ['status', task.id, '--json']), attempted);
});

test('accepts password field descriptions in task criteria', (t) => {
  const root = repo(t);
  json(root, ['init']);
  const criterion = 'User model has password: string hashed with bcrypt';
  const task = json(root, ['task', 'create', '--title', 'Add password field', '--criterion', criterion]);
  assert.deepEqual(task.criteria, [criterion]);
});

test('accepts email examples in task criteria', (t) => {
  const root = repo(t);
  json(root, ['init']);
  const criterion = 'rejects user@example.com without TLD check';
  const task = json(root, ['task', 'create', '--title', 'Validate email', '--criterion', criterion]);
  assert.deepEqual(task.criteria, [criterion]);
});

test('refuses a criterion containing a credential-shaped token', (t) => {
  const root = repo(t);
  json(root, ['init']);
  const token = 'sk-ant-' + randomBytes(20).toString('hex');
  const { error } = json(root, ['task', 'create', '--title', 'Sensitive input', '--criterion', token], undefined, 1);
  assert.match(error, /credential/i);
  assert.ok(!error.includes(token));
  assert.deepEqual(json(root, ['status', '--json']), { tasks: [] });
});

test('refuses secret assignments only for long values containing letters and digits without spaces', (t) => {
  const root = repo(t);
  json(root, ['init']);
  const criteria = [
    'password = bcrypt',
    'key = authenticationToken',
    'secret = 1234567890123456',
    'token = "long sample phrase with 1234"',
  ];
  const task = json(root, ['task', 'create', '--title', 'Document examples',
    ...criteria.flatMap((criterion) => ['--criterion', criterion])]);
  assert.deepEqual(task.criteria, criteria);

  const value = 'fixture0' + randomBytes(4).toString('hex');
  for (const criterion of [`key = ${value}`, `token = "${value}"`, `password = '${value}'`]) {
    const { error } = json(root, ['task', 'create', '--title', 'Sensitive input', '--criterion', criterion], undefined, 1);
    assert.match(error, /credential/i);
    assert.ok(!error.includes(value));
  }
});

test('redacts email addresses from stored executor reports and output', (t) => {
  const root = repo(t);
  const email = 'account@example.invalid';
  json(root, ['init']);
  const task = create(root);
  const { task: result } = json(root, ['delegate', task.id], { FAKE_CODEX_FILE: email });
  assert.deepEqual(result.attempts[0].report.filesChanged, ['[redacted]']);
  assert.match(result.attempts[0].outputTail, /Finished writing \[redacted\]/);
  assert.ok(!read(join(root, '.relay', 'tasks', 't001.json')).includes(email));
});

test('checkpoints an executing task and its detached companion before the attempt finishes', async (t) => {
  const root = repo(t);
  json(root, ['init']);
  const task = create(root);
  const taskPath = join(root, '.relay', 'tasks', `${task.id}.json`);
  const child = spawn(process.execPath, [cli, 'delegate', task.id], {
    cwd: root, env: environment({ FAKE_CODEX_MODE: 'hang' }), stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  /** @type {number | undefined} */
  let companionPid;
  t.after(async () => {
    const pid = companionPid ?? JSON.parse(read(taskPath)).attempts[0]?.pid;
    if (pid && child.exitCode === null) {
      try { process.kill(-pid, 'SIGTERM'); } catch { /* The process group already exited. */ }
    }
    if (child.exitCode === null) child.kill();
    await closed;
  });
  let checkpoint;
  for (let i = 0; i < 200; i++) {
    checkpoint = JSON.parse(read(taskPath));
    companionPid = checkpoint.attempts[0]?.pid;
    if (companionPid) break;
    await setTimeout(10);
  }
  assert.ok(companionPid, 'Expected a checkpoint with the companion pid');
  assert.equal(checkpoint.status, 'executing');
  assert.equal(checkpoint.pid, child.pid);
  assert.equal(process.kill(-companionPid, 0), true);
  assert.match(json(root, ['delegate', task.id], undefined, 1).error, /executing/);
  process.kill(-companionPid, 'SIGTERM');
  assert.deepEqual(await closed, [0, null]);
  const finished = json(root, ['status', task.id, '--json']);
  assert.equal(finished.status, 'awaiting-evaluation');
  assert.equal(finished.attempts[0].pid, companionPid);
  assert.equal(finished.attempts[0].outcome, 'executor-error');
});

test('a correcting task resumes the previous Codex attempt with a new brief', (t) => {
  const root = repo(t);
  json(root, ['init']);
  const task = create(root);
  const { task: first } = json(root, ['delegate', task.id]);
  // Seed a ticket 01 correction checkpoint without an attempt workspace or verdict.
  delete first.attempts[0].workspace;
  writeFileSync(join(root, '.relay', 'tasks', `${task.id}.json`),
    JSON.stringify({ ...first, status: 'correcting' }));
  const log = join(root, 'companion.log');
  const { task: second } = json(root, ['delegate', task.id], { FAKE_CODEX_LOG: log });
  const prompt = join(root, '.relay', 'runs', task.id, 'attempt-2.prompt.md');
  assert.deepEqual(JSON.parse(read(log)).argv, ['task', '--write', '--prompt-file', prompt, '--resume-last']);
  assert.equal(read(join(root, 'fake-output.txt')), 'attempt 1\nattempt 2\n');
  assert.match(read(prompt), /Previous attempt feedback/);
  assert.deepEqual(second.attempts[0], first.attempts[0]);
  assert.equal(second.attempts[1].n, 2);
  assert.equal(second.status, 'awaiting-evaluation');
});
