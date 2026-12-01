// @ts-check

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFile, appendFileSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

if (process.env.FAKE_SANDCASTLE_IMPORT) writeFileSync(process.env.FAKE_SANDCASTLE_IMPORT, 'imported');

/** @param {string} name @param {string} model @param {{env: Record<string, string>}} options */
function provider(name, model, { env }) {
  return { name, env, captureSessions: false, buildPrintCommand: () => ({ command: '' }), parseStreamLine: () => [], model };
}

/** @param {string} model @param {{env: Record<string, string>}} options */
export const codex = (model, options) => provider('codex', model, options);
/** @param {string} model @param {{env: Record<string, string>}} options */
export const claudeCode = (model, options) => provider('claudeCode', model, options);

export const sandboxes = {
  seatbelt: () => ({ name: 'seatbelt' }),
  bwrap: () => ({ name: 'bwrap' }),
  docker: () => ({ name: 'docker' }),
};

/** @param {import('@ai-hero/sandcastle').RunOptions<ReturnType<typeof provider>>} options */
export async function run({ agent, sandbox, cwd, prompt, branchStrategy, name, maxIterations, logging, signal }) {
  assert.ok(cwd && prompt && name && signal);
  assert.equal(logging?.type, 'file');
  assert.ok(logging.path.startsWith(join(dirname(dirname(cwd)), 'runs', name, 'attempt-')));
  assert.ok(logging.path.endsWith('.sandcastle.log'));
  assert.deepEqual(branchStrategy, { type: 'head' });
  assert.equal(maxIterations, 1);
  assert.ok(prompt.includes(`Workspace: ${cwd}`));
  const auth = agent.name === 'codex' ? agent.env.CODEX_API_KEY : agent.env.CLAUDE_CODE_OAUTH_TOKEN;
  assert.ok(auth);
  if (process.env.FAKE_SANDCASTLE_RUN) writeFileSync(process.env.FAKE_SANDCASTLE_RUN, 'started');
  console.log(auth);
  console.error(auth);
  // A file log can contain consecutive chunks from the executor and provider errors.
  await writeFile(logging.path, `Provider ${agent.name} ${agent.model} via ${sandbox.name}\n`);
  await new Promise((resolve, reject) => {
    appendFile(logging.path, auth.slice(0, 8), (error) => error ? reject(error) : resolve(undefined));
  });
  appendFileSync(logging.path, `${auth.slice(8)}\n${agent.env.RELAY_FIXTURE_CONFIG ?? ''}\n`);
  if (process.env.FAKE_SANDCASTLE_MODE === 'error') throw new Error(`executor failed with ${auth}`);
  if (process.env.FAKE_SANDCASTLE_MODE === 'wait') {
    await new Promise((_, reject) => {
      signal.addEventListener('abort', () => {
        writeFileSync(join(cwd, 'aborted.txt'), 'received abort');
        reject(signal.reason);
      }, { once: true });
    });
  }
  writeFileSync(join(cwd, 'sandboxed.txt'), 'written in the task worktree\n');
  execFileSync('git', ['add', 'sandboxed.txt'], { cwd });
  execFileSync('git', ['commit', '-qm', 'Sandbox change'], { cwd });
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
  const stdout = `<relay-report>${JSON.stringify({
    summary: 'Completed', filesChanged: ['sandboxed.txt'], testsRun: [], notes: `${auth} ${agent.env.RELAY_FIXTURE_CONFIG ?? ''}`,
  })}</relay-report>`;
  return { stdout, commits: [{ sha }] };
}
