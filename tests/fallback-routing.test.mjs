// @ts-check

import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { json, repo } from './helpers.mjs';

const at = '2026-01-01T00:00:00.000Z';
const clock = { AGENT_RELAY_NOW: at };
const fakeProgressCrash = fileURLToPath(new URL('./fixtures/fake-progress-crash.mjs', import.meta.url));

/** @param {string} root */
function create(root) {
  json(root, ['init']);
  return json(root, ['task', 'create', '--title', 'Generate output', '--criterion', 'Writes a file'], clock).id;
}

/** @param {string} root */
function health(root) {
  return JSON.parse(readFileSync(join(root, '.relay', 'health.json'), 'utf8'));
}

/** @param {string} root @param {string} id @param {string} [message] @param {NodeJS.ProcessEnv} [env] */
function record(root, id, message = 'Implemented the task.', env = clock) {
  const file = join(root, '.relay', 'sonnet-report.txt');
  writeFileSync(file, message);
  return json(root, ['record', id, '--report-file', file], env);
}

test('quota during a Codex correction preserves the workspace and hands off with feedback', (t) => {
  const root = repo(t);
  const id = create(root);
  json(root, ['config', 'set', 'maxAttempts', '3']);
  json(root, ['config', 'set', 'codexCooldownMinutes', '45']);
  json(root, ['config', 'set', 'executors.fallback.model', '"claude-sonnet-4-6[1m]"']);
  assert.equal(json(root, ['delegate', id], clock).task.createdAt, at);
  json(root, ['evidence', id], clock);
  json(root, ['verdict', id, 'reject', '--feedback', 'Add a second result.'], clock);

  const result = json(root, ['delegate', id], { ...clock, FAKE_CODEX_MODE: 'quota' });
  assert.equal(result.action, 'spawn-subagent');
  assert.equal(result.agent, 'agent-relay:sonnet-executor');
  assert.equal(result.model, 'claude-sonnet-4-6[1m]');
  assert.equal(result.workspace, root);
  assert.equal(result.task.status, 'awaiting-executor');
  assert.equal(result.task.attempts.length, 3);
  const [first, failed, pending] = result.task.attempts;
  assert.deepEqual(first.routing, { executor: 'codex', reason: 'primary' });
  assert.equal(first.verdict.feedback, 'Add a second result.');
  assert.equal(first.evidence.collectedAt, at);
  assert.equal(failed.outcome, 'provider-error:quota');
  assert.equal(failed.exitCode, 1);
  assert.equal(pending.n, 3);
  assert.equal(pending.backend, 'claude-subagent');
  assert.equal(pending.executor, 'sonnet');
  assert.equal(pending.startedAt, at);
  assert.equal('endedAt' in pending, false);
  assert.deepEqual(pending.routing, { executor: 'sonnet', reason: 'codex-cooldown:quota' });
  assert.deepEqual(health(root), { codex: { unavailableUntil: '2026-01-01T00:45:00.000Z', reason: 'quota', since: at } });
  assert.equal(readFileSync(join(root, 'fake-output.txt'), 'utf8'), 'attempt 1\n');
  assert.equal(readFileSync(join(root, 'partial-output.txt'), 'utf8'), 'Partial Codex changes\n');
  assert.match(readFileSync(result.promptFile, 'utf8'), /earlier partial changes may exist/i);
  assert.match(readFileSync(result.promptFile, 'utf8'), /Previous attempt feedback[\s\S]*Add a second result\.[\s\S]*fake-output.txt/);
  assert.match(json(root, ['delegate', id], clock, 1).error, /awaiting-executor/);
  assert.match(json(root, ['evidence', id], clock, 1).error, /awaiting-executor/);

  const report = { summary: 'Revised the results', filesChanged: ['fake-output.txt'], testsRun: [], notes: '' };
  writeFileSync(join(root, 'fake-output.txt'), 'attempt 1\nsonnet correction\n');
  const recorded = record(root, id, `Reviewed by fixture@example.invalid.\n<relay-report>${JSON.stringify(report)}</relay-report>`,
    { AGENT_RELAY_NOW: '2026-01-01T00:01:00.000Z' });
  assert.equal(recorded.action, 'evaluate');
  assert.equal(recorded.task.status, 'awaiting-evaluation');
  assert.equal(recorded.task.attempts[2].outcome, 'completed');
  assert.equal(recorded.task.attempts[2].durationMs, 60_000);
  assert.deepEqual(recorded.task.attempts[2].report, report);
  assert.match(recorded.task.attempts[2].outputTail, /Reviewed by \[redacted\]/);
  assert.match(json(root, ['record', id, '--report-file', 'absent'], clock, 1).error, /awaiting-evaluation/);
  const later = { AGENT_RELAY_NOW: '2026-01-01T00:46:00.000Z' };
  json(root, ['evidence', id], later);
  const rejected = json(root, ['verdict', id, 'reject', '--feedback', 'Try once more.'], later);
  assert.equal(rejected.action, 'delegate', 'Only the completed Codex and Sonnet attempts count');
  const log = join(root, '.relay', 'companion.log');
  const next = json(root, ['delegate', id], { ...later, FAKE_CODEX_LOG: log });
  assert.equal(next.task.attempts[3].routing.reason, 'primary');
  assert.doesNotMatch(readFileSync(log, 'utf8'), /--resume-last/);
  json(root, ['evidence', id], later);
  assert.equal(json(root, ['verdict', id, 'accept'], later).task.status, 'accepted');
});

test('command progress mentioning rate limits does not turn an executor error into a provider error', (t) => {
  const root = repo(t);
  const id = create(root);
  json(root, ['config', 'set', 'maxAttempts', '1']);
  const result = json(root, ['delegate', id], { ...clock, AGENT_RELAY_CODEX_COMPANION: fakeProgressCrash });
  assert.equal(result.action, 'evaluate');
  assert.equal(result.task.attempts[0].outcome, 'executor-error');
  assert.match(result.task.attempts[0].outputTail, /Running command:.*rate limit/);
  assert.equal(existsSync(join(root, '.relay', 'health.json')), false);
  const rejected = json(root, ['verdict', id, 'reject', '--feedback', 'Try again.'], clock);
  assert.equal(rejected.reason, 'attempts-exhausted');
});

test('a Codex error with the companion prefix still triggers a quota cooldown', (t) => {
  const root = repo(t);
  const result = json(root, ['delegate', create(root)], { ...clock, FAKE_CODEX_MODE: 'prefixed-quota' });
  assert.equal(result.action, 'spawn-subagent');
  assert.equal(result.task.attempts[0].outcome, 'provider-error:quota');
  assert.equal(health(root).codex.reason, 'quota');
});

test('a relay report mentioning rate limits is still recorded after an executor error', (t) => {
  const root = repo(t);
  const result = json(root, ['delegate', create(root)], { ...clock, FAKE_CODEX_MODE: 'report-crash' });
  assert.equal(result.action, 'evaluate');
  assert.equal(result.task.attempts[0].outcome, 'executor-error');
  assert.equal(result.task.attempts[0].report.summary, 'Documented rate limit handling');
  assert.equal(existsSync(join(root, '.relay', 'health.json')), false);
});

for (const [kind, until] of [
  ['rate-limit', '2026-01-01T00:05:00.000Z'],
  ['auth', '2026-01-02T00:00:00.000Z'],
  ['outage', '2026-01-01T00:05:00.000Z'],
  ['missing', '2026-01-02T00:00:00.000Z'],
]) {
  test(`classifies ${kind} and respects its cooldown across tasks`, (t) => {
    const root = repo(t);
    const id = create(root);
    const { task } = json(root, ['delegate', id], { ...clock, FAKE_CODEX_MODE: kind });
    assert.equal(task.attempts[0].outcome, `provider-error:${kind}`);
    assert.deepEqual(health(root).codex, { reason: kind, since: at, unavailableUntil: until });
    record(root, id);
    const another = create(root);
    const cooling = json(root, ['delegate', another], { AGENT_RELAY_NOW: until });
    assert.equal(cooling.task.attempts[0].routing.reason, `codex-cooldown:${kind}`);
    record(root, another, 'Implemented the task.', { AGENT_RELAY_NOW: until });
    const after = new Date(Date.parse(until) + 1).toISOString();
    const recovered = json(root, ['delegate', create(root)], { AGENT_RELAY_NOW: after });
    assert.deepEqual(recovered.task.attempts[0].routing, { executor: 'codex', reason: 'primary' });
  });
}

test('fallback disabled blocks when Codex is unavailable, with explicit routing taking precedence', (t) => {
  const root = repo(t);
  const id = create(root);
  json(root, ['config', 'set', 'executors.fallback.enabled', 'false']);
  const blocked = json(root, ['delegate', id], { ...clock, FAKE_CODEX_MODE: 'quota' });
  assert.equal(blocked.action, 'blocked');
  assert.equal(blocked.reason, 'no executor available: codex-cooldown:quota');
  assert.equal(blocked.task.status, 'blocked');
  assert.equal(blocked.task.blockedReason, 'no-executor');
  assert.equal(blocked.task.attempts[0].outcome, 'provider-error:quota');
  const next = json(root, ['delegate', create(root)], clock);
  assert.deepEqual(next.task.attempts, []);
  const codex = json(root, ['delegate', create(root), '--executor', 'codex'], clock);
  assert.deepEqual(codex.task.attempts[0].routing, { executor: 'codex', reason: 'explicit' });
  const sonnetId = create(root);
  const sonnet = json(root, ['delegate', sonnetId, '--executor', 'sonnet'], clock);
  assert.equal(sonnet.action, 'spawn-subagent');
  assert.deepEqual(sonnet.task.attempts[0].routing, { executor: 'sonnet', reason: 'explicit' });
  writeFileSync(join(sonnet.workspace, 'sonnet-output.txt'), 'Sonnet implementation\n');
  const result = record(root, sonnetId);
  assert.equal(result.task.attempts[0].report, null);
  assert.ok(json(root, ['evidence', sonnetId], clock).changedFiles.includes('sonnet-output.txt'));
  assert.equal(json(root, ['verdict', sonnetId, 'accept'], clock).task.status, 'accepted');
});

test('two Codex rejections route the third attempt to Sonnet', (t) => {
  const root = repo(t);
  const id = create(root);
  json(root, ['config', 'set', 'codexFailureThreshold', '2']);
  json(root, ['config', 'set', 'maxAttempts', '3']);
  for (const feedback of ['First revision.', 'Second revision.']) {
    assert.equal(json(root, ['delegate', id], clock).action, 'evaluate');
    json(root, ['evidence', id], clock);
    assert.equal(json(root, ['verdict', id, 'reject', '--feedback', feedback], clock).action, 'delegate');
  }
  const result = json(root, ['delegate', id], clock);
  assert.equal(result.action, 'spawn-subagent');
  assert.deepEqual(result.task.attempts[2].routing, { executor: 'sonnet', reason: 'codex-failures:2' });
  assert.match(readFileSync(result.promptFile, 'utf8'), /Second revision/);
});

test('config validates all supported keys and preserves other settings on disk', (t) => {
  const root = repo(t);
  json(root, ['init']);
  const path = join(root, '.relay', 'config.json');
  writeFileSync(path, JSON.stringify({ executors: { codex: { effort: 'high' } }, verify: ['true'] }));
  assert.equal(json(root, ['config', 'get']).maxAttempts, 3);
  assert.deepEqual(json(root, ['config', 'get', 'worktreeSetup']), { key: 'worktreeSetup', value: [] });
  assert.deepEqual(json(root, ['config', 'get', 'executors.codex.model']), { key: 'executors.codex.model', value: null });
  for (const [key, value] of [
    ['executors.codex.model', 'gpt-5.4:latest'], ['executors.codex.effort', 'xhigh'],
    ['executors.fallback.model', 'claude-sonnet-4-6[1m]'], ['executors.fallback.enabled', false],
    ['maxAttempts', 10], ['maxParallel', 8], ['verify', ['git diff --check']],
    ['verifyTimeoutSeconds', 7200], ['worktreeSetup', ['true']], ['protectedBranches', ['release']], ['autoOrchestrate', false],
    ['codexCooldownMinutes', 1440], ['codexFailureThreshold', 1], ['sandcastle.enabled', true],
    ['sandcastle.sandbox', 'bwrap'], ['sandcastle.agent', 'claudeCode'], ['sandcastle.model', 'claude-opus-4-6[1m]'],
  ]) {
    assert.deepEqual(json(root, ['config', 'set', String(key), JSON.stringify(value)]), { key, value });
    assert.deepEqual(json(root, ['config', 'get', String(key)]), { key, value });
    if (key === 'executors.codex.model') {
      assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {
        executors: { codex: { effort: 'high', model: value } }, verify: ['true'],
      });
    }
  }
  const before = readFileSync(path, 'utf8');
  for (const [key, invalid] of [
    ['executors.codex.model', '"--flag"'], ['executors.codex.effort', '"extreme"'],
    ['executors.fallback.model', '"gpt-5.4"'], ['sandcastle.model', '"bad model"'],
    ['maxAttempts', '11'], ['maxParallel', '0'], ['verify', '[" "]'], ['verifyTimeoutSeconds', '7201'],
    ['worktreeSetup', '"true"'], ['worktreeSetup', '[""]'], ['worktreeSetup', '[" "]'], ['worktreeSetup', '["true", 1]'],
    ['protectedBranches', '[true]'], ['autoOrchestrate', '"false"'], ['executors.fallback.enabled', '0'],
    ['codexCooldownMinutes', '0'], ['codexFailureThreshold', '1.5'], ['sandcastle.enabled', 'null'],
    ['sandcastle.sandbox', 'null'], ['sandcastle.agent', '"sonnet"'],
    ['unknown', 'null'], ['__proto__.polluted', 'true'], ['maxAttempts', 'not-json'],
  ]) {
    assert.ok(json(root, ['config', 'set', key, invalid], undefined, 1).error);
  }
  assert.ok(json(root, ['config', 'get', 'unknown'], undefined, 1).error);
  assert.equal(readFileSync(path, 'utf8'), before);
});

test('doctor reports readiness booleans and clears only auth or missing cooldowns when ready', (t) => {
  const root = repo(t);
  const id = create(root);
  json(root, ['delegate', id], { ...clock, FAKE_CODEX_MODE: 'auth' });
  const before = health(root);
  const notReady = json(root, ['doctor'], { ...clock, FAKE_CODEX_SETUP: 'not-ready' });
  assert.equal(notReady.ok, false);
  assert.equal(notReady.checks.codexReady, false);
  assert.equal(notReady.checks.codexAuth, false);
  assert.deepEqual(health(root), before);
  const ready = json(root, ['doctor'], clock);
  assert.doesNotMatch(JSON.stringify(ready), /fixture@example\.invalid|detail/);
  const cleared = { codex: { unavailableUntil: null, reason: null, since: null } };
  assert.deepEqual(ready, {
    ok: true, checks: { git: true, node: true, codexCompanion: true, codexReady: true,
      codexAuth: true, fallbackEnabled: true, sandcastleEnabled: false },
    health: cleared,
  });
  assert.deepEqual(health(root), cleared);
  record(root, id);
  for (const kind of ['missing', 'quota']) {
    const taskId = create(root);
    json(root, ['delegate', taskId], { ...clock, FAKE_CODEX_MODE: kind });
    const after = json(root, ['doctor'], clock).health;
    assert.equal(after.codex.reason, kind === 'missing' ? null : kind);
    assert.deepEqual(health(root), after);
    record(root, taskId);
  }
});
