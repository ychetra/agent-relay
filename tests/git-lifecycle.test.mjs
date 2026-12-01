// @ts-check

import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { cli, environment, git, json, repo, run } from './helpers.mjs';

const exec = promisify(execFile);
/** @typedef {import('../scripts/lib/store.mjs').Task} Task */

/** @param {import('node:test').TestContext} t */
function setup(t) {
  const root = repo(t);
  json(root, ['init']);
  git(root, 'add', '.relay');
  git(root, 'commit', '--quiet', '-m', 'Initialize AgentRelay');
  return root;
}

/** @param {string} root @param {string[]} flags @param {NodeJS.ProcessEnv} [env] @returns {Task} */
function plan(root, flags = [], env) {
  return json(root, ['task', 'create', '--title', 'Generate output', '--criterion', 'Writes a file', ...flags], env);
}

/** @param {string} root @param {string} file @param {string} content */
function commitFile(root, file, content) {
  writeFileSync(join(root, file), content);
  git(root, 'add', '--', file);
  git(root, 'commit', '--quiet', '-m', `Update ${file}`);
}

/** @param {string} root @param {string} id @param {NodeJS.ProcessEnv} [env] */
function accept(root, id, env) {
  assert.equal(json(root, ['delegate', id], env).action, 'evaluate');
  assert.equal(json(root, ['evidence', id]).allPassed, true);
  const { task } = json(root, ['verdict', id, 'accept']);
  assert.equal(task.status, 'accepted');
  return task;
}

/** @param {string} root @param {string} workspace */
function lockPath(root, workspace) {
  const key = createHash('sha1').update(realpathSync(workspace)).digest('hex');
  return join(root, '.relay', 'locks', `${key}.lock`);
}

/** @param {string} root @param {string} id @param {NodeJS.ProcessEnv} env */
async function delegateInBackground(root, id, env) {
  const { stdout, stderr } = await exec(process.execPath, [cli, 'delegate', id], {
    cwd: root, env: environment({ FAKE_CODEX_DELAY_MS: '1500', ...env }), timeout: 10000,
  });
  assert.equal(stderr, '');
  return JSON.parse(stdout);
}

/** @param {...string} paths */
async function waitForCompanions(...paths) {
  for (let i = 0; i < 250; i++) {
    if (paths.every((path) => existsSync(path) && readFileSync(path, 'utf8').endsWith('\n'))) return;
    await delay(20);
  }
  assert.fail(`Companions did not start: ${paths.join(', ')}`);
}

test('worktree setup runs before saving explicit and auto-isolated tasks', (t) => {
  const root = setup(t);
  commitFile(root, '.gitignore', 'node_modules\n');
  const dependencies = join(root, 'node_modules');
  mkdirSync(dependencies);
  writeFileSync(join(dependencies, 'fixture.txt'), 'available\n');
  const commands = [
    'ln -s "$RELAY_ROOT/node_modules" node_modules',
    'test ! -e "$RELAY_ROOT/.relay/tasks/$RELAY_TASK_ID.json" && test -f node_modules/fixture.txt'
      + ' && printf "%s\\n" "$RELAY_TASK_ID" "$RELAY_SETUP_FIXTURE" > setup.txt',
  ];
  const env = { RELAY_ROOT: '/unused', RELAY_TASK_ID: 'unused', RELAY_SETUP_FIXTURE: 'inherited' };
  json(root, ['config', 'set', 'worktreeSetup', JSON.stringify(commands)]);
  const inPlace = plan(root, [], env);
  assert.equal(inPlace.workspace, root);
  assert.equal(inPlace.setup, undefined);
  assert.equal(existsSync(join(root, 'setup.txt')), false);

  const explicit = plan(root, ['--isolate'], env);
  writeFileSync(join(root, 'user.txt'), 'dirty main worktree\n');
  const automatic = plan(root, [], env);
  assert.equal(automatic.isolationReason, 'dirty-main-tree');
  for (const task of [explicit, automatic]) {
    assert.equal(task.isolated, true);
    assert.equal(readlinkSync(join(task.workspace, 'node_modules')), dependencies);
    assert.equal(readFileSync(join(task.workspace, 'setup.txt'), 'utf8'), `${task.id}\ninherited\n`);
    assert.ok(task.setup);
    assert.deepEqual(task.setup.map(({ command, exitCode }) => ({ command, exitCode })),
      commands.map((command) => ({ command, exitCode: 0 })));
    assert.ok(task.setup.every(({ durationMs }) => Number.isInteger(durationMs) && durationMs >= 0));
    assert.deepEqual(json(root, ['status', task.id, '--json']).setup, task.setup);
  }
});

test('a failed or timed-out worktree setup removes the worktree and branch without saving the task', (t) => {
  const root = setup(t);
  const worktrees = git(root, 'worktree', 'list', '--porcelain');
  const branches = git(root, 'branch', '--list');
  const workspace = join(root, '.relay', 'worktrees', 't001');
  const create = ['task', 'create', '--title', 'Generate output', '--criterion', 'Writes a file', '--isolate'];
  json(root, ['config', 'set', 'verifyTimeoutSeconds', '1']);
  for (const { command, exitCode, tail } of [
    { command: "touch partial; printf 'prefix%0600dfailed' 0 >&2; exit 7", exitCode: 7, tail: '0'.repeat(494) + 'failed' },
    { command: 'touch partial; printf waiting; sleep 30', exitCode: 124, tail: 'waiting' },
  ]) {
    const commands = [command, 'touch "$RELAY_ROOT/.relay/setup-continued"'];
    json(root, ['config', 'set', 'worktreeSetup', JSON.stringify(commands)]);
    assert.deepEqual(json(root, create, undefined, 1), {
      error: `worktree setup failed: ${command} (exit ${exitCode}): ${tail}`,
    });
    assert.equal(existsSync(workspace), false);
    assert.equal(git(root, 'worktree', 'list', '--porcelain'), worktrees);
    assert.equal(git(root, 'branch', '--list'), branches);
    assert.deepEqual(readdirSync(join(root, '.relay', 'tasks')), []);
    assert.equal(existsSync(join(root, '.relay', 'setup-continued')), false);
  }
  json(root, ['config', 'set', 'worktreeSetup', '[]']);
  assert.equal(plan(root, ['--isolate']).id, 't001');
});

test('dirty main auto-isolates and preserves staged, unstaged, and untracked user work', (t) => {
  const root = setup(t);
  commitFile(root, 'user.txt', 'base\n');
  const base = git(root, 'rev-parse', 'HEAD');
  writeFileSync(join(root, 'user.txt'), 'staged\n');
  git(root, 'add', 'user.txt');
  writeFileSync(join(root, 'user.txt'), 'unstaged\n');
  writeFileSync(join(root, 'personal.txt'), 'untracked\n');
  const before = git(root, 'status', '--porcelain');
  const task = plan(root, ['--verify', 'test -f fake-output.txt && test ! -e personal.txt']);
  assert.equal(task.isolated, true);
  assert.equal(task.isolationReason, 'dirty-main-tree');
  assert.equal(task.workspace, join(root, '.relay', 'worktrees', task.id));
  assert.equal(task.branch, `relay/${task.id}`);
  assert.equal(task.baseCommit, base);
  assert.equal(git(task.workspace, 'branch', '--show-current'), task.branch);
  assert.equal(readFileSync(join(task.workspace, 'user.txt'), 'utf8'), 'base\n');

  accept(task.workspace, task.id);
  assert.match(json(root, ['integrate', task.id, '--allow-protected'], undefined, 1).error, /main worktree is dirty/);
  assert.equal(json(root, ['rollback', task.id, '--to', '0']).task.status, 'planned');
  assert.equal(git(task.workspace, 'rev-parse', 'HEAD'), base);
  assert.equal(git(root, 'rev-parse', 'HEAD'), base);
  assert.equal(git(root, 'status', '--porcelain'), before);
  assert.equal(git(root, 'show', ':user.txt'), 'staged');
  assert.equal(readFileSync(join(root, 'user.txt'), 'utf8'), 'unstaged\n');
  assert.equal(readFileSync(join(root, 'personal.txt'), 'utf8'), 'untracked\n');
  assert.equal(existsSync(join(root, 'fake-output.txt')), false);
});

test('checkpoints rejected and accepted attempts while evidence stays cumulative; rollback stays in the task worktree', (t) => {
  const root = setup(t);
  const inPlace = plan(root);
  assert.equal(inPlace.workspace, root);
  assert.equal(inPlace.branch, undefined);
  assert.match(json(root, ['rollback', inPlace.id], undefined, 1).error, /rollback only applies to isolated tasks/);
  assert.equal(git(root, 'branch', '--list', `relay/${inPlace.id}`), '');
  const task = plan(root, ['--isolate']);
  const sibling = plan(root, ['--isolate']);
  const firstFile = join(task.workspace, 'first.txt');
  const secondFile = join(task.workspace, 'second.txt');
  const otherFile = join(sibling.workspace, 'other.txt');
  writeFileSync(otherFile, 'other worktree\n');
  assert.equal(task.isolationReason, undefined);

  const status = run(task.workspace, ['status', task.id]);
  assert.equal(status.status, 0);
  assert.ok(status.stdout.includes(`${task.branch}, ${task.workspace}`));
  assert.ok(run(task.workspace, ['context']).stdout.includes(`${task.branch}, ${task.workspace}`));
  const listed = json(task.workspace, ['context', '--json']).unfinishedTasks[1];
  assert.equal(listed.branch, task.branch);
  assert.equal(listed.workspace, task.workspace);

  assert.equal(json(task.workspace, ['delegate', task.id], { FAKE_CODEX_FILE: 'first.txt' }).action, 'evaluate');
  assert.equal(existsSync(join(task.workspace, '.relay', 'runs')), false);
  assert.ok(existsSync(join(root, '.relay', 'runs', task.id, 'attempt-1.prompt.md')));
  const initial = json(task.workspace, ['evidence', task.id]);
  assert.equal(initial.diffPath, join(root, '.relay', 'runs', task.id, 'attempt-1.diff'));
  const rejected = json(root, ['verdict', task.id, 'reject', '--feedback', 'Add a second file.']).task;
  const first = rejected.attempts[0];
  assert.equal(first.checkpoint, git(task.workspace, 'rev-parse', 'HEAD'));
  assert.equal(git(task.workspace, 'log', '-1', '--format=%s'),
    `relay(${task.id}): attempt 1 reject [codex] diff:${first.evidence.diffHash.slice(0, 12)}`);
  assert.equal(git(task.workspace, 'log', '-1', '--format=%an'), 'Relay Test');

  const accepted = accept(root, task.id, { FAKE_CODEX_FILE: 'second.txt' });
  const second = accepted.attempts[1];
  assert.deepEqual(second.evidence.changedFiles, ['first.txt', 'second.txt']);
  assert.equal(second.checkpoint, git(task.workspace, 'rev-parse', 'HEAD'));
  assert.equal(git(task.workspace, 'rev-parse', 'HEAD^'), first.checkpoint);
  assert.equal(git(task.workspace, 'log', '-1', '--format=%s'),
    `relay(${task.id}): attempt 2 accept [codex] diff:${second.evidence.diffHash.slice(0, 12)}`);
  assert.equal(json(root, ['rollback', task.id, '--to', '1']).task.status, 'correcting');
  assert.equal(git(task.workspace, 'rev-parse', 'HEAD'), first.checkpoint);
  assert.ok(existsSync(firstFile));
  assert.equal(existsSync(secondFile), false);
  writeFileSync(join(task.workspace, 'discard.txt'), 'discard\n');
  assert.equal(json(root, ['rollback', task.id]).task.status, 'correcting');
  assert.equal(git(task.workspace, 'rev-parse', 'HEAD'), second.checkpoint);
  assert.equal(existsSync(join(task.workspace, 'discard.txt')), false);
  assert.ok(existsSync(secondFile));
  assert.equal(git(root, 'rev-parse', 'HEAD'), task.baseCommit);
  assert.equal(git(sibling.workspace, 'rev-parse', 'HEAD'), sibling.baseCommit);
  assert.equal(readFileSync(otherFile, 'utf8'), 'other worktree\n');
});

test('unchanged evidence has the same hash after a checkpoint tracks new files', (t) => {
  const root = setup(t);
  commitFile(root, 'z.txt', 'base\n');
  const { id, workspace } = plan(root, ['--isolate']);
  for (const n of [1, 2]) {
    json(root, ['delegate', id], { FAKE_CODEX_MODE: 'same', FAKE_CODEX_FILE: 'a.txt' });
    writeFileSync(join(workspace, 'z.txt'), 'updated\n');
    assert.equal(json(root, ['evidence', id]).noProgress, n === 2);
    const result = json(root, ['verdict', id, 'reject', '--feedback', 'Change both files.']);
    if (n === 2) {
      assert.equal(result.reason, 'no-progress');
      assert.equal(result.task.attempts[1].checkpoint, undefined);
    }
  }
});

test('two isolated delegates overlap and maxParallel refuses a third without changing its task', async (t) => {
  const root = setup(t);
  json(root, ['config', 'set', 'maxParallel', '2']);
  const first = plan(root, ['--isolate']);
  const second = plan(root, ['--isolate']);
  const third = plan(root, ['--isolate']);
  const logs = ['first.log', 'second.log'].map((file) => join(root, '.relay', file));
  const completed = Promise.all([first, second].map((task, i) => delegateInBackground(root, task.id, {
    FAKE_CODEX_FILE: `${task.id}.txt`, FAKE_CODEX_LOG: logs[i],
  })));
  try {
    await waitForCompanions(...logs);
    assert.equal(json(root, ['status', first.id, '--json']).status, 'executing');
    assert.equal(json(root, ['status', second.id, '--json']).status, 'executing');
    assert.match(json(root, ['rollback', first.id, '--to', '0'], undefined, 1).error, /executing/);
    assert.match(json(root, ['delegate', third.id], undefined, 1).error, /maxParallel.*2/);
    assert.deepEqual(json(root, ['status', third.id, '--json']), third);
  } finally {
    const results = await completed;
    assert.deepEqual(results.map((result) => result.action), ['evaluate', 'evaluate']);
  }
  for (const [i, task] of [first, second].entries()) {
    assert.equal(JSON.parse(readFileSync(logs[i], 'utf8')).cwd, task.workspace);
    assert.equal(readFileSync(join(task.workspace, `${task.id}.txt`), 'utf8'), 'attempt 1\n');
    assert.equal(existsSync(join(task.workspace, `${[second, first][i].id}.txt`)), false);
    assert.equal(existsSync(join(root, `${task.id}.txt`)), false);
    assert.equal(existsSync(lockPath(root, task.workspace)), false);
  }
  assert.equal(json(root, ['delegate', third.id]).action, 'evaluate');
});

test('overlapping in-place delegates reject the second writer and release on evaluation', async (t) => {
  const root = setup(t);
  const first = plan(root);
  const second = plan(root);
  const lock = lockPath(root, root);
  const log = join(root, '.relay', 'companion.log');
  const completed = delegateInBackground(root, first.id, { FAKE_CODEX_LOG: log });
  try {
    await waitForCompanions(log);
    const running = json(root, ['status', first.id, '--json']);
    const { at, ...owner } = JSON.parse(readFileSync(lock, 'utf8'));
    assert.deepEqual(owner, { taskId: first.id, pid: running.pid });
    assert.ok(Number.isFinite(Date.parse(at)));
    assert.deepEqual(json(root, ['delegate', second.id], undefined, 1), { error: `workspace locked by ${first.id}` });
    assert.deepEqual(json(root, ['status', second.id, '--json']), second);
  } finally {
    assert.equal((await completed).task.status, 'awaiting-evaluation');
  }
  assert.equal(existsSync(lock), false);
  assert.equal(json(root, ['delegate', second.id]).action, 'evaluate');
  assert.equal(existsSync(lock), false);
});

test('Sonnet fallback holds a lock and a parallel slot until record or cancel', (t) => {
  const root = setup(t);
  const first = plan(root);
  const second = plan(root);
  const isolated = plan(root, ['--isolate']);
  const lock = lockPath(root, root);
  json(root, ['config', 'set', 'maxParallel', '1']);
  assert.equal(json(root, ['delegate', first.id], { FAKE_CODEX_MODE: 'prefixed-quota' }).action, 'spawn-subagent');
  assert.deepEqual(json(root, ['delegate', second.id], undefined, 1), { error: `workspace locked by ${first.id}` });
  assert.match(json(root, ['delegate', isolated.id], undefined, 1).error, /maxParallel.*1/);
  const report = join(root, '.relay', 'sonnet-report.txt');
  writeFileSync(report, 'Completed\n');
  assert.equal(json(root, ['record', first.id, '--report-file', report]).action, 'evaluate');
  assert.equal(existsSync(lock), false);
  assert.equal(json(root, ['delegate', second.id, '--executor', 'sonnet']).action, 'spawn-subagent');
  assert.equal(json(root, ['cancel', second.id]).task.status, 'cancelled');
  assert.equal(existsSync(lock), false);
  assert.equal(json(root, ['delegate', isolated.id, '--executor', 'sonnet']).action, 'spawn-subagent');
  assert.match(json(root, ['rollback', isolated.id, '--to', '0'], undefined, 1).error, /awaiting-executor/);
});

test('delegation reclaims workspace locks for non-running tasks and dead executing owners', (t) => {
  const root = setup(t);
  const owner = plan(root);
  const first = plan(root);
  const second = plan(root);
  const lock = lockPath(root, root);
  mkdirSync(join(root, '.relay', 'locks'), { recursive: true });
  writeFileSync(lock, JSON.stringify({ taskId: owner.id, pid: process.pid, at: owner.createdAt }));
  assert.equal(json(root, ['delegate', first.id]).action, 'evaluate');

  const { pid, status } = spawnSync(process.execPath, ['-e', '']);
  assert.equal(status, 0);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  writeFileSync(join(root, '.relay', 'tasks', `${owner.id}.json`), JSON.stringify({
    ...owner, status: 'executing', pid,
    attempts: [{ n: 1, startedAt: owner.createdAt, executor: 'codex', backend: 'codex-plugin', pid: null }],
  }));
  writeFileSync(lock, JSON.stringify({ taskId: owner.id, pid, at: owner.createdAt }));
  const abandoned = join(root, '.relay', 'locks', 'workspaces.transition');
  mkdirSync(abandoned);
  writeFileSync(join(abandoned, `${pid}-abandoned`), '');
  assert.equal(json(root, ['delegate', second.id]).action, 'evaluate');
  assert.equal(existsSync(lock), false);
  assert.equal(existsSync(abandoned), false);
  assert.equal(json(root, ['status', owner.id, '--json']).status, 'interrupted');
});

test('integrate enforces acceptance, isolation, protected branches and attached HEAD, then keeps the task branch', (t) => {
  const root = setup(t);
  const inPlace = plan(root);
  const task = plan(root, ['--isolate']);
  const base = git(root, 'rev-parse', 'HEAD');
  const branch = git(root, 'branch', '--show-current');
  json(root, ['config', 'set', 'protectedBranches', JSON.stringify([branch])]);
  const remote = join(root, '.relay', 'remote.git');
  git(root, 'init', '--bare', '--quiet', remote);
  git(root, 'remote', 'add', 'origin', remote);
  assert.match(json(root, ['integrate', task.id], undefined, 1).error, /accepted isolated/);
  const accepted = accept(root, task.id);
  json(root, ['delegate', inPlace.id], { FAKE_CODEX_FILE: '.relay/in-place.txt' });
  json(root, ['evidence', inPlace.id]);
  const acceptedInPlace = json(root, ['verdict', inPlace.id, 'accept', '--allow-empty']).task;
  assert.equal(acceptedInPlace.attempts[0].checkpoint, undefined);
  assert.match(json(root, ['integrate', inPlace.id, '--allow-protected'], undefined, 1).error, /accepted isolated/);
  assert.equal(git(root, 'rev-parse', 'HEAD'), base);
  assert.match(json(root, ['integrate', task.id], undefined, 1).error, /protected.*--allow-protected/);
  git(root, 'switch', '--quiet', '--detach');
  assert.match(json(root, ['integrate', task.id, '--allow-protected'], undefined, 1).error, /detached HEAD/);
  git(root, 'switch', '--quiet', branch);
  assert.deepEqual(json(root, ['status', task.id, '--json']), accepted);

  git(root, 'add', '.relay/config.json');
  const staged = git(root, 'show', ':.relay/config.json');
  json(root, ['config', 'set', 'autoOrchestrate', 'false']);
  const configPath = join(root, '.relay', 'config.json');
  const unstaged = readFileSync(configPath, 'utf8');

  const final = json(root, ['integrate', task.id, '--allow-protected']);
  assert.deepEqual(final, { action: 'done', mergeCommit: git(root, 'rev-parse', 'HEAD') });
  assert.equal(git(root, 'log', '-1', '--format=%s'), `relay: integrate ${task.id} ${task.title}`);
  assert.equal(git(root, 'log', '-1', '--format=%P'), `${base} ${accepted.attempts[0].checkpoint}`);
  assert.equal(readFileSync(join(root, 'fake-output.txt'), 'utf8'), 'attempt 1\n');
  assert.equal(existsSync(task.workspace), false);
  assert.equal(git(root, 'rev-parse', `refs/heads/${task.branch}`), accepted.attempts[0].checkpoint);
  assert.equal(json(root, ['status', task.id, '--json']).status, 'integrated');
  assert.equal(git(root, 'show', ':.relay/config.json'), staged);
  assert.equal(readFileSync(configPath, 'utf8'), unstaged);
  assert.equal(git(remote, 'for-each-ref'), '');
});

test('integrate checkpoints final changes and uses a local fallback identity when Git has none', (t) => {
  const root = setup(t);
  commitFile(root, '.gitignore', 'artifact/\n');
  json(root, ['config', 'set', 'protectedBranches', '[]']);
  const task = plan(root, ['--isolate']);
  git(root, 'config', '--local', '--unset', 'user.name');
  git(root, 'config', '--local', '--unset', 'user.email');
  const env = {
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: undefined,
    GIT_AUTHOR_EMAIL: undefined, GIT_COMMITTER_NAME: undefined, GIT_COMMITTER_EMAIL: undefined,
  };
  json(root, ['delegate', task.id]);
  json(root, ['evidence', task.id]);
  const accepted = json(root, ['verdict', task.id, 'accept'], env).task;
  writeFileSync(join(task.workspace, 'final.txt'), 'final\n');
  mkdirSync(join(task.workspace, 'artifact'));
  writeFileSync(join(task.workspace, 'artifact', 'ignored.txt'), 'verification artifact\n');

  assert.equal(json(root, ['integrate', task.id], env).action, 'done');
  const integrated = json(root, ['status', task.id, '--json']);
  const sha = integrated.attempts[0].checkpoint;
  assert.notEqual(sha, accepted.attempts[0].checkpoint);
  assert.equal(git(root, 'log', '-1', '--format=%an <%ae>', sha), 'AgentRelay <agent-relay@localhost>');
  assert.equal(git(root, 'show', `${sha}:final.txt`), 'final');
  assert.equal(readFileSync(join(root, 'final.txt'), 'utf8'), 'final\n');
  assert.equal(existsSync(task.workspace), false);
  assert.equal(existsSync(join(root, 'artifact')), false);
});

test('integration conflict leaves main clean and a resolved retry integrates a merge checkpoint', (t) => {
  const root = setup(t);
  git(root, 'config', '--local', 'merge.ff', 'only');
  const file = 'shared file.txt';
  commitFile(root, file, 'base\n');
  const task = plan(root, ['--isolate']);
  const current = git(root, 'branch', '--show-current');
  const env = { FAKE_CODEX_MODE: 'overwrite', FAKE_CODEX_FILE: file };
  const accepted = accept(root, task.id, { ...env, FAKE_CODEX_CONTENT: 'from task\n' });
  commitFile(root, file, 'from main\n');
  const main = git(root, 'rev-parse', 'HEAD');
  const conflicting = json(root, ['integrate', task.id, '--allow-protected']);
  assert.deepEqual(conflicting, { action: 'delegate', reason: 'merge-conflict', files: [file] });
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.equal(git(root, 'rev-parse', 'HEAD'), main);
  assert.equal(readFileSync(join(root, file), 'utf8'), 'from main\n');
  assert.match(readFileSync(join(task.workspace, file), 'utf8'), /<<<<<<< HEAD\nfrom task\n=======\nfrom main\n>>>>>>> /);
  const fixing = json(root, ['status', task.id, '--json']);
  const feedback = `Resolve merge conflicts with ${current} in: ${file}`;
  assert.equal(fixing.status, 'correcting');
  assert.equal(fixing.attempts[0].verdict.decision, 'reject');
  assert.equal(fixing.attempts[0].verdict.feedback, feedback);

  const corrected = accept(root, task.id, { ...env, FAKE_CODEX_CONTENT: 'combined resolution\n' });
  assert.ok(readFileSync(join(root, '.relay', 'runs', task.id, 'attempt-2.prompt.md'), 'utf8').includes(feedback));
  assert.equal(git(task.workspace, 'log', '-1', '--format=%P'), `${accepted.attempts[0].checkpoint} ${main}`);
  const final = json(root, ['integrate', task.id, '--allow-protected']);
  assert.deepEqual(final, { action: 'done', mergeCommit: git(root, 'rev-parse', 'HEAD') });
  assert.equal(readFileSync(join(root, file), 'utf8'), 'combined resolution\n');
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.equal(git(root, 'rev-parse', `refs/heads/${task.branch}`), corrected.attempts[1].checkpoint);
  assert.equal(existsSync(task.workspace), false);
});
