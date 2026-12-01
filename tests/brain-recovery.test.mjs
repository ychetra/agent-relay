// @ts-check

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { cli, environment, json, repo, run } from './helpers.mjs';

/** @param {string} root @param {string} id */
function checkpoint(root, id) {
  return join(root, '.relay', 'tasks', `${id}.json`);
}

/** @param {string} root @param {...string} options */
function plan(root, ...options) {
  return json(root, ['task', 'create', '--title', 'Generate output', '--criterion', 'Writes a file', ...options]);
}

test('learn stores project brain entries by kind and refuses oversized or credential-shaped text', (t) => {
  const root = repo(t);
  json(root, ['init']);
  const initial = join(root, '.relay', 'brain.md');
  const entries = [
    ['requirement', 'Requirements', 'Each attempt has a checkpoint.'],
    ['decision', 'Decisions', 'Use Node ESM.'],
    ['constraint', 'Constraints', 'Ask maintainers@example.invalid.'],
    ['convention', 'Conventions', 'Use glossary terms.'],
    ['design', 'Design', 'The CLI owns transitions.'],
    ['lesson', 'Lessons', 'Verify with subprocesses.'],
  ];
  for (const [kind, , text] of entries) {
    const assumption = kind === 'lesson';
    const args = ['learn', '--kind', kind, '--text', text, '--source', 't001', ...(assumption ? ['--assumption'] : [])];
    const entry = `- [${assumption ? 'assumption' : 'verified'}] ${text} (t001)`;
    assert.deepEqual(json(root, args), { added: true, kind, entry });
    assert.deepEqual(json(root, args), { added: false, kind, entry });
  }
  const expected = [
    '# Project brain',
    ...entries.map(([, heading, text]) =>
      `## ${heading}\n\n- [${heading === 'Lessons' ? 'assumption' : 'verified'}] ${text} (t001)`),
  ].join('\n\n') + '\n';
  assert.equal(readFileSync(initial, 'utf8'), expected);

  const shaped = ['ghp_', 'fixture123'.repeat(3)].join('');
  for (const args of [['--text', shaped], ['--text', 'Safe text', '--source', shaped]]) {
    assert.match(json(root, ['learn', '--kind', 'lesson', ...args], undefined, 1).error, /possible credential/);
  }
  assert.match(json(root, ['learn', '--kind', 'lesson', '--text', 'a'.repeat(501)], undefined, 1).error, /500/);
  assert.equal(readFileSync(initial, 'utf8'), expected);
});

test('context returns the brain, document paths, and unfinished tasks', (t) => {
  const root = repo(t);
  json(root, ['init']);
  json(root, ['learn', '--kind', 'decision', '--text', 'Use Node ESM.']);
  mkdirSync(join(root, 'docs', 'adr'), { recursive: true });
  for (const doc of ['AGENTS.md', 'GLOSSARY.md', 'docs/adr/002.md', 'docs/adr/001.md', 'docs/adr/notes.txt']) {
    writeFileSync(join(root, doc), 'Document body\n');
  }
  const completed = plan(root);
  json(root, ['delegate', completed.id]);
  json(root, ['evidence', completed.id]);
  json(root, ['verdict', completed.id, 'accept']);
  const pending = plan(root);
  const result = json(root, ['context', '--json']);
  assert.equal(result.brain, readFileSync(join(root, '.relay', 'brain.md'), 'utf8'));
  assert.deepEqual(result.docs, ['AGENTS.md', 'GLOSSARY.md', 'docs/adr/001.md', 'docs/adr/002.md']);
  assert.deepEqual(result.unfinishedTasks, [{
    id: pending.id, status: 'planned', title: pending.title, blockedReason: null, attemptCount: 0,
    branch: pending.branch, workspace: pending.workspace,
  }]);
  const plain = run(root, ['context']);
  assert.equal(plain.status, 0);
  assert.match(plain.stdout, /## Decisions\n\n- \[verified\] Use Node ESM\./);
  assert.match(plain.stdout, /docs\/adr\/002\.md/);
  assert.match(plain.stdout, /t002.*planned.*Generate output/);
  assert.doesNotMatch(plain.stdout, /Document body|t001/);
});

test('the session hook is silent when unavailable and caps the unfinished task summary', (t) => {
  const root = repo(t);
  const outside = mkdtempSync(join(tmpdir(), 'agent-relay-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  for (const cwd of [outside, root]) {
    const result = run(cwd, ['context', '--hook']);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
  }

  json(root, ['init']);
  assert.equal(run(root, ['context', '--hook']).stdout, 'AgentRelay: 0 unfinished tasks\n');
  json(root, ['learn', '--kind', 'lesson', '--text', 'Keep task checkpoints.']);
  const task = plan(root);
  for (let n = 2; n <= 45; n++) {
    const id = `t${String(n).padStart(3, '0')}`;
    writeFileSync(checkpoint(root, id), JSON.stringify({ ...task, id, status: n === 2 ? 'cancelled' : 'planned' }));
  }
  const hook = run(root, ['context', '--json', '--hook']);
  assert.equal(hook.status, 0);
  assert.equal(hook.stderr, '');
  assert.match(hook.stdout, /^AgentRelay: 44 unfinished tasks\n/);
  assert.match(hook.stdout, /\/agent-relay:resume t001/);
  assert.match(hook.stdout, /\.relay\/brain\.md/);
  assert.doesNotMatch(hook.stdout, /Keep task checkpoints|resume t002/);
  assert.ok(hook.stdout.trimEnd().split('\n').length <= 40);

  writeFileSync(checkpoint(root, task.id), '{');
  for (const args of [['context', '--hook'], ['context', '--bad-option', '--hook']]) {
    const failedHook = run(root, args);
    assert.equal(failedHook.status, 0);
    assert.equal(failedHook.stdout, '');
    assert.equal(failedHook.stderr, '');
  }
});

test('status, context, delegate and resume recover a dead relay process', (t) => {
  const root = repo(t);
  json(root, ['init']);
  const { pid, status } = spawnSync(process.execPath, ['-e', '']);
  assert.equal(status, 0);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  const startedAt = '2026-11-30T10:00:00.000Z';
  const endedAt = '2026-11-30T10:01:00.000Z';
  const clock = { AGENT_RELAY_NOW: endedAt };
  const task = plan(root);
  const path = checkpoint(root, task.id);
  const dead = JSON.stringify({
    ...task, status: 'executing', pid,
    attempts: [{ n: 1, startedAt, executor: 'codex', backend: 'codex-plugin', pid: null }],
  });

  writeFileSync(path, dead);
  const { tasks: [interrupted] } = json(root, ['status', '--json'], clock);
  assert.equal(interrupted.status, 'interrupted');
  assert.equal(interrupted.pid, undefined);
  assert.equal(interrupted.attempts[0].outcome, 'interrupted');
  assert.equal(interrupted.attempts[0].endedAt, endedAt);
  assert.equal(interrupted.attempts[0].durationMs, 60_000);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), interrupted);
  const resumed = json(root, ['resume', task.id]);
  assert.equal(resumed.action, 'delegate');
  assert.equal(resumed.task.status, 'planned');

  writeFileSync(path, dead);
  assert.equal(json(root, ['context', '--json'], clock).unfinishedTasks[0].status, 'interrupted');
  writeFileSync(path, dead);
  assert.match(json(root, ['delegate', task.id], clock, 1).error, /interrupted/);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).status, 'interrupted');
  writeFileSync(path, dead);
  assert.equal(json(root, ['resume', task.id], clock).task.status, 'planned');

  const { task: sonnet } = json(root, ['delegate', task.id, '--executor', 'sonnet']);
  writeFileSync(path, JSON.stringify({ ...sonnet, pid }));
  const awaiting = json(root, ['status', task.id, '--json']);
  assert.equal(awaiting.status, 'awaiting-executor');
  assert.equal(awaiting.attempts.at(-1).endedAt, undefined);
});

test('resuming exhausted attempts requires an extension and returns to correcting', (t) => {
  const root = repo(t);
  json(root, ['init']);
  json(root, ['config', 'set', 'maxAttempts', '1']);
  const { id } = plan(root);
  json(root, ['delegate', id]);
  json(root, ['evidence', id]);
  const { task: blocked } = json(root, ['verdict', id, 'reject', '--feedback', 'Update the generated file.']);
  assert.equal(blocked.blockedReason, 'attempts-exhausted');
  assert.match(json(root, ['resume', id], undefined, 1).error, /--extend/);
  for (const invalid of ['0', '11', '1.5', 'NaN']) {
    assert.match(json(root, ['resume', id, '--extend', invalid], undefined, 1).error, /1.*10/);
  }
  assert.deepEqual(json(root, ['status', id, '--json']), blocked);
  const resumed = json(root, ['resume', id, '--extend', '2']);
  assert.equal(resumed.action, 'delegate');
  assert.equal(resumed.task.status, 'correcting');
  assert.equal(resumed.task.extraAttempts, 2);
  assert.equal(resumed.task.blockedReason, undefined);
});

test('resume continues planned, correcting and awaiting-evaluation tasks and refuses accepted tasks', (t) => {
  const root = repo(t);
  json(root, ['init']);
  const { id } = plan(root);
  const path = checkpoint(root, id);
  /** @param {string} status @param {string} action @param {...string} options */
  function expectAction(status, action, ...options) {
    const checkpointBefore = readFileSync(path, 'utf8');
    const task = JSON.parse(checkpointBefore);
    assert.equal(task.status, status);
    assert.deepEqual(json(root, ['resume', id, ...options]), { action, task });
    assert.equal(readFileSync(path, 'utf8'), checkpointBefore);
  }

  expectAction('planned', 'delegate', '--extend', '2');
  json(root, ['delegate', id]);
  assert.match(run(root, ['context', '--hook']).stdout, /awaiting-evaluation.*\/agent-relay:resume t001/);
  expectAction('awaiting-evaluation', 'evaluate');
  json(root, ['evidence', id]);
  json(root, ['verdict', id, 'reject', '--feedback', 'Append a second line.']);
  expectAction('correcting', 'delegate');

  json(root, ['delegate', id]);
  json(root, ['evidence', id]);
  json(root, ['verdict', id, 'accept']);
  const accepted = readFileSync(path, 'utf8');
  assert.deepEqual(json(root, ['resume', id], undefined, 1), { error: 'already accepted' });
  assert.equal(readFileSync(path, 'utf8'), accepted);
});

test('resume replays the open Sonnet handoff from its checkpoint', (t) => {
  const root = repo(t);
  json(root, ['init']);
  json(root, ['config', 'set', 'executors.fallback.model', '"opus"']);
  const { id } = plan(root);
  const handoff = json(root, ['delegate', id, '--executor', 'sonnet']);
  assert.equal(handoff.action, 'spawn-subagent');
  assert.equal(handoff.task.status, 'awaiting-executor');
  assert.equal(handoff.model, 'opus');
  const path = checkpoint(root, id);
  const original = readFileSync(path, 'utf8');
  const brief = readFileSync(handoff.promptFile, 'utf8');

  json(root, ['config', 'set', 'executors.fallback.model', '"haiku"']);
  assert.deepEqual(json(root, ['resume', id]), handoff);
  assert.equal(readFileSync(path, 'utf8'), original);
  assert.equal(readFileSync(handoff.promptFile, 'utf8'), brief);

  const legacyTask = JSON.parse(original);
  delete legacyTask.attempts[0].model;
  const legacyCheckpoint = JSON.stringify(legacyTask);
  writeFileSync(path, legacyCheckpoint);
  assert.deepEqual(json(root, ['resume', id]), { ...handoff, model: 'haiku', task: legacyTask });
  assert.equal(readFileSync(path, 'utf8'), legacyCheckpoint);
});

test('resume waits for a live Codex attempt and cancel stops it without losing workspace changes', async (t) => {
  const root = repo(t);
  json(root, ['init']);
  const { id } = plan(root);
  const log = join(root, '.relay', 'companion.log');
  const output = join(root, 'fake-output.txt');
  const env = { FAKE_CODEX_MODE: 'hang', FAKE_CODEX_LOG: log };
  const delegate = spawn(process.execPath, [cli, 'delegate', id], { cwd: root, env: environment(env), stdio: 'ignore' });
  const closed = once(delegate, 'close');
  /** @type {number | undefined} */
  let companionPid;
  t.after(async () => {
    if (companionPid) {
      try { process.kill(-companionPid, 'SIGKILL'); } catch { /* The group already exited. */ }
    }
    delegate.kill('SIGKILL');
    await closed;
  });
  const deadline = performance.now() + 5_000;
  while (performance.now() < deadline) {
    const task = JSON.parse(readFileSync(checkpoint(root, id), 'utf8'));
    if (task.status === 'executing' && task.attempts[0]?.pid) companionPid = task.attempts[0].pid;
    if (companionPid && existsSync(output)) break;
    await setTimeout(20);
  }
  assert.ok(companionPid, 'Expected a running companion PID in the task checkpoint');
  const partial = readFileSync(output, 'utf8');
  assert.equal(partial, 'Partial Codex changes\n');
  assert.doesNotThrow(() => process.kill(companionPid, 0));

  const active = readFileSync(checkpoint(root, id), 'utf8');
  assert.deepEqual(json(root, ['resume', id]), { action: 'wait', task: JSON.parse(active) });
  assert.equal(readFileSync(checkpoint(root, id), 'utf8'), active);

  const { action, task } = json(root, ['cancel', id], env);
  assert.equal(action, 'cancelled');
  assert.equal(task.status, 'cancelled');
  assert.equal(task.pid, undefined);
  assert.equal(task.attempts[0].outcome, 'cancelled');
  assert.ok(Date.parse(task.attempts[0].endedAt) >= Date.parse(task.attempts[0].startedAt));
  const stopDeadline = performance.now() + 5_000;
  while (delegate.exitCode === null && delegate.signalCode === null && performance.now() < stopDeadline) {
    await setTimeout(20);
  }
  assert.ok(delegate.exitCode !== null || delegate.signalCode !== null, 'The relay process survived cancellation');
  await closed;
  assert.throws(() => process.kill(companionPid, 0), { code: 'ESRCH' });
  assert.equal(readFileSync(output, 'utf8'), partial);
  const calls = readFileSync(log, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(calls.at(-1), { argv: ['cancel', '--json'], cwd: root });
  assert.deepEqual(json(root, ['status', id, '--json']), task);
  const resumed = json(root, ['resume', id]);
  assert.equal(resumed.action, 'delegate');
  assert.equal(resumed.task.status, 'planned');
  assert.equal(json(root, ['delegate', id]).action, 'evaluate');
});

test('resuming cancelled corrections keeps prior evidence and feedback', (t) => {
  const root = repo(t);
  json(root, ['init']);
  const { id } = plan(root);
  json(root, ['delegate', id]);
  json(root, ['evidence', id]);
  const feedback = 'Preserve the first line and add a second.';
  json(root, ['verdict', id, 'reject', '--feedback', feedback]);
  json(root, ['delegate', id, '--executor', 'sonnet']);
  const { task } = json(root, ['cancel', id]);
  assert.equal(task.attempts[1].outcome, 'cancelled');
  assert.equal(json(root, ['resume', id]).task.status, 'correcting');
  const next = json(root, ['delegate', id, '--executor', 'sonnet']);
  const brief = readFileSync(next.promptFile, 'utf8');
  assert.ok(brief.includes(feedback));
  assert.ok(brief.includes('fake-output.txt'));

  const report = join(root, '.relay', 'sonnet-report.txt');
  writeFileSync(report, 'Updated the file.\n');
  json(root, ['record', id, '--report-file', report]);
  assert.equal(json(root, ['cancel', id]).task.attempts[2].outcome, 'completed');
  assert.equal(json(root, ['resume', id]).task.status, 'correcting');
  const retry = json(root, ['delegate', id, '--executor', 'sonnet']);
  assert.ok(readFileSync(retry.promptFile, 'utf8').includes(feedback));
});

test('evidence preserves verification and blocks acceptance when a diff contains a possible credential', (t) => {
  const root = repo(t);
  json(root, ['init']);
  const { id } = plan(root, '--verify', 'cat fake-output.txt');
  json(root, ['delegate', id]);
  const clean = json(root, ['evidence', id]);
  assert.ok(existsSync(clean.diffPath));

  const shaped = ['ghp_', 'fixture456'.repeat(3)].join('');
  writeFileSync(join(root, 'fake-output.txt'), shaped + '\n');
  const result = json(root, ['evidence', id]);
  assert.equal(result.secretsDetected, true);
  assert.equal(result.diffPath, null);
  assert.deepEqual(result.changedFiles, ['fake-output.txt']);
  assert.equal(result.allPassed, true);
  assert.equal(result.verify[0].outputTail, '[redacted]\n');
  assert.equal(existsSync(clean.diffPath), false);
  const saved = readFileSync(checkpoint(root, id), 'utf8');
  assert.ok(!saved.includes(shaped));
  const { evidence } = JSON.parse(saved).attempts[0];
  assert.equal(evidence.secretsDetected, true);
  assert.equal(evidence.diffPath, null);
  assert.deepEqual(evidence.changedFiles, result.changedFiles);
  assert.match(json(root, ['verdict', id, 'accept', '--allow-empty'], undefined, 1).error,
    /accept refused: the diff contains a possible credential/);
});
