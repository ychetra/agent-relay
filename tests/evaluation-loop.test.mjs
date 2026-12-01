// @ts-check

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { git, json, repo } from './helpers.mjs';

/** @param {string} root @param {...string} options */
function create(root, ...options) {
  json(root, ['init']);
  return json(root, ['task', 'create', '--title', 'Generate output', '--criterion', 'Writes a file', ...options]).id;
}

/** @param {string} root @param {string} id */
function checkpoint(root, id) {
  return join(root, '.relay', 'tasks', `${id}.json`);
}

test('accept requires evidence from the latest finished attempt', (t) => {
  const root = repo(t);
  const id = create(root);
  json(root, ['delegate', id]);
  assert.match(json(root, ['verdict', id, 'accept'], undefined, 1).error, /accept refused.*no evidence/i);

  json(root, ['evidence', id]);
  const first = json(root, ['status', id, '--json']).attempts[0];
  json(root, ['verdict', id, 'reject', '--feedback', 'Revise the output.']);
  const { task } = json(root, ['delegate', id]);
  assert.match(json(root, ['verdict', id, 'accept'], undefined, 1).error, /no evidence/i);

  // Simulate a checkpoint where evidence from the first attempt was carried forward.
  task.attempts[1].evidence = first.evidence;
  writeFileSync(checkpoint(root, id), JSON.stringify(task));
  assert.match(json(root, ['verdict', id, 'accept'], undefined, 1).error, /accept refused.*stale/i);
  assert.deepEqual(json(root, ['status', id, '--json']), task);
});

test('a failed task verify command prevents acceptance even with --allow-empty', (t) => {
  const root = repo(t);
  const id = create(root, '--verify', 'exit 1');
  writeFileSync(join(root, '.relay', 'config.json'), JSON.stringify({ verify: ['exit 0'] }));
  json(root, ['delegate', id]);
  const evidence = json(root, ['evidence', id]);
  assert.equal(evidence.allPassed, false);
  assert.deepEqual(evidence.verify, [{
    command: 'exit 1', exitCode: 1, timedOut: false, durationMs: evidence.verify[0].durationMs, outputTail: '',
  }]);
  assert.ok(evidence.verify[0].durationMs >= 0);
  assert.match(json(root, ['verdict', id, 'accept', '--allow-empty'], undefined, 1).error,
    /accept refused.*verify command `exit 1` failed \(exit 1\)/i);
});

test('an empty diff requires --allow-empty to accept', (t) => {
  const root = repo(t);
  const id = create(root);
  json(root, ['delegate', id], { FAKE_CODEX_MODE: 'noop' });
  const evidence = json(root, ['evidence', id]);
  assert.deepEqual(evidence.changedFiles, []);
  assert.equal(evidence.allPassed, true);
  assert.equal(readFileSync(evidence.diffPath, 'utf8'), '');
  assert.match(json(root, ['verdict', id, 'accept'], undefined, 1).error,
    /accept refused.*empty.*--allow-empty/i);
  const { action, task } = json(root, ['verdict', id, 'accept', '--allow-empty']);
  assert.equal(action, 'done');
  assert.equal(task.status, 'accepted');
  assert.deepEqual(task.attempts[0].verdict, { decision: 'accept', at: task.updatedAt });
  assert.deepEqual(JSON.parse(readFileSync(checkpoint(root, id), 'utf8')), task);
  assert.match(json(root, ['evidence', id], undefined, 1).error, /accepted/i);
  assert.match(json(root, ['verdict', id, 'reject', '--feedback', 'Revise.'], undefined, 1).error, /accepted/i);
});

test('rejection requires feedback and the correction brief resumes Codex with feedback and changed files', (t) => {
  const root = repo(t);
  const id = create(root);
  const log = join(root, '.relay', 'companion.log');
  const env = { FAKE_CODEX_LOG: log, FAKE_CODEX_FILE: 'result.txt' };
  assert.match(json(root, ['evidence', id], undefined, 1).error, /planned/i);
  json(root, ['delegate', id], env);
  json(root, ['evidence', id]);
  for (const args of [[], ['--feedback', '   ']]) {
    assert.match(json(root, ['verdict', id, 'reject', ...args], undefined, 1).error, /reject refused.*feedback/i);
  }
  const feedback = 'Include a second line.';
  const feedbackFile = join(root, '.relay', 'feedback.txt');
  writeFileSync(feedbackFile, feedback);
  const { action, task } = json(root, ['verdict', id, 'reject', '--feedback-file', feedbackFile]);
  assert.equal(action, 'delegate');
  assert.equal(task.status, 'correcting');
  assert.deepEqual(task.attempts[0].verdict, { decision: 'reject', feedback, at: task.updatedAt });
  json(root, ['delegate', id], env);

  const calls = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(!calls[0].argv.includes('--resume-last'));
  assert.ok(calls[1].argv.includes('--resume-last'));
  const brief = readFileSync(calls[1].argv[calls[1].argv.indexOf('--prompt-file') + 1], 'utf8');
  assert.match(brief, /## Previous[- ]attempt feedback/i);
  assert.ok(brief.includes(feedback));
  assert.ok(brief.includes('result.txt'));
  assert.ok(brief.includes("The sandbox may have no network access: dependencies are already installed; don't install packages — if one is truly needed, stop and say so in the report."));
});

test('a correction in a different workspace starts a new Codex thread and collects evidence there', (t) => {
  const root = repo(t);
  const id = create(root, '--verify', 'test -f correction.txt && test ! -f fake-output.txt');
  json(root, ['delegate', id]);
  const { task } = json(root, ['verdict', id, 'reject', '--feedback', 'Revise in the new workspace.']);
  const workspace = join(root, '.relay', 'worktrees', id);
  git(root, 'worktree', 'add', '--quiet', '--detach', workspace);
  writeFileSync(checkpoint(root, id), JSON.stringify({ ...task, workspace }));

  const log = join(root, '.relay', 'companion.log');
  json(root, ['delegate', id], { FAKE_CODEX_LOG: log, FAKE_CODEX_FILE: 'correction.txt' });
  const call = JSON.parse(readFileSync(log, 'utf8'));
  assert.equal(call.cwd, workspace);
  assert.ok(!call.argv.includes('--resume-last'));
  const evidence = json(root, ['evidence', id]);
  assert.deepEqual(evidence.changedFiles, ['correction.txt']);
  assert.equal(evidence.allPassed, true);
});

test('three rejected attempts exhaust the default limit even when the third executor fails', (t) => {
  const root = repo(t);
  const id = create(root);
  json(root, ['config', 'set', 'codexFailureThreshold', '3']);
  for (const n of [1, 2, 3]) {
    const result = json(root, ['delegate', id], { FAKE_CODEX_MODE: n === 3 ? 'crash' : 'success' });
    assert.equal(result.action, 'evaluate');
    assert.equal(result.task.attempts[n - 1].outcome, n === 3 ? 'executor-error' : 'completed');
    const evidence = json(root, ['evidence', id]);
    assert.equal(evidence.noProgress, n === 3);
    const rejected = json(root, ['verdict', id, 'reject', '--feedback', 'Try again.']);
    if (n < 3) {
      assert.equal(rejected.action, 'delegate');
    } else {
      assert.equal(rejected.action, 'blocked');
      assert.equal(rejected.reason, 'attempts-exhausted');
      assert.equal(rejected.task.status, 'blocked');
      assert.equal(rejected.task.blockedReason, 'attempts-exhausted');
      assert.match(json(root, ['delegate', id], undefined, 1).error, /blocked/i);
    }
  }
});

test('configured maxAttempts and extraAttempts set the rejection limit', (t) => {
  const root = repo(t);
  const id = create(root);
  writeFileSync(join(root, '.relay', 'config.json'), JSON.stringify({ maxAttempts: 1 }));
  const path = checkpoint(root, id);
  const task = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...task, extraAttempts: 1 }));
  json(root, ['delegate', id]);
  assert.equal(json(root, ['verdict', id, 'reject', '--feedback', 'First rejection.']).action, 'delegate');
  json(root, ['delegate', id]);
  assert.equal(json(root, ['verdict', id, 'reject', '--feedback', 'Second rejection.']).reason, 'attempts-exhausted');
});

test('two consecutive attempts with identical evidence block for no progress', (t) => {
  const root = repo(t);
  const id = create(root);
  for (const n of [1, 2]) {
    json(root, ['delegate', id], { FAKE_CODEX_MODE: 'same' });
    assert.equal(json(root, ['evidence', id]).noProgress, n === 2);
    const rejected = json(root, ['verdict', id, 'reject', '--feedback', 'Change the output.']);
    assert.equal(rejected.action, n === 2 ? 'blocked' : 'delegate');
    if (n === 2) {
      assert.equal(rejected.reason, 'no-progress');
      assert.equal(rejected.task.status, 'blocked');
      assert.equal(rejected.task.blockedReason, 'no-progress');
    }
  }
});

test('evidence includes tracked and untracked diffs, excludes .relay, and preserves the index', (t) => {
  const root = repo(t);
  writeFileSync(join(root, 'tracked.txt'), 'original\n');
  git(root, 'add', 'tracked.txt');
  git(root, 'commit', '--quiet', '-m', 'Add tracked file');
  const id = create(root);
  const config = { verify: ["test -f 'new file.txt' && printf 'verified\\n'"] };
  writeFileSync(join(root, '.relay', 'config.json'), JSON.stringify(config));
  json(root, ['delegate', id], { FAKE_CODEX_FILE: 'new file.txt' });
  writeFileSync(join(root, 'tracked.txt'), 'staged\n');
  git(root, 'add', 'tracked.txt', '.relay/config.json');
  writeFileSync(join(root, 'tracked.txt'), 'unstaged\n');
  writeFileSync(join(root, 'binary.dat'), Buffer.from([0, 1, 2, 0, 255]));
  const index = readFileSync(join(root, '.git', 'index'));
  const result = json(root, ['evidence', id]);
  assert.deepEqual([...result.changedFiles].sort(), ['binary.dat', 'new file.txt', 'tracked.txt']);
  assert.equal(result.task, id);
  assert.equal(result.attempt, 1);
  assert.equal(result.diffPath, join(root, '.relay', 'runs', id, 'attempt-1.diff'));
  assert.match(result.diffStat, /tracked\.txt[\s\S]*2 untracked/i);
  assert.doesNotMatch(result.diffStat, /\.relay\//);
  const diff = readFileSync(result.diffPath);
  assert.match(diff.toString(), /diff --git a\/tracked\.txt b\/tracked\.txt[\s\S]*-original\n\+unstaged/);
  assert.match(diff.toString(), /--- \/dev\/null\n\+\+\+ b\/new file\.txt[\s\S]*\+attempt 1/);
  assert.match(diff.toString(), /diff --git a\/binary\.dat b\/binary\.dat[\s\S]*GIT binary patch/);
  assert.doesNotMatch(diff.toString(), /\.relay\//);
  assert.deepEqual(readFileSync(join(root, '.git', 'index')), index);
  assert.equal(result.verify[0].outputTail, 'verified\n');
  assert.equal(result.allPassed, true);

  const attempt = json(root, ['status', id, '--json']).attempts[0];
  assert.ok(Date.parse(attempt.evidence.collectedAt) >= Date.parse(attempt.endedAt));
  assert.deepEqual(attempt.evidence, {
    collectedAt: attempt.evidence.collectedAt, changedFiles: result.changedFiles,
    diffStat: result.diffStat, diffPath: result.diffPath, verify: result.verify,
    diffHash: createHash('sha256').update(diff).digest('hex'), allPassed: true,
  });
  assert.equal(json(root, ['verdict', id, 'accept']).task.status, 'accepted');
});

test('verification times out the process group, keeps the last 3000 characters, and continues', async (t) => {
  const root = repo(t);
  const id = create(root,
    '--verify', "sh -c 'sleep 2; touch late' >/dev/null 2>&1 & wait",
    '--verify', "node -e \"process.stderr.write('a'.repeat(3100) + 'tail')\"");
  writeFileSync(join(root, '.relay', 'config.json'), JSON.stringify({ verifyTimeoutSeconds: 1 }));
  json(root, ['delegate', id]);
  const result = json(root, ['evidence', id]);
  assert.equal(result.verify[0].timedOut, true);
  assert.equal(result.verify[1].exitCode, 0);
  assert.equal(result.verify[1].outputTail.length, 3000);
  assert.match(result.verify[1].outputTail, /tail$/);
  assert.equal(result.allPassed, false);
  assert.match(json(root, ['verdict', id, 'accept'], undefined, 1).error, /timed out/i);
  await setTimeout(1100);
  assert.ok(!existsSync(join(root, 'late')), 'The background process survived the timeout');
});
