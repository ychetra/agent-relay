// @ts-check

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parentPort, Worker, workerData } from 'node:worker_threads';
import { parseReport } from './report.mjs';
import { redact } from './secrets.mjs';
import { hasCode, relayPath, writeAtomic } from './store.mjs';

const packageName = '@ai-hero/sandcastle';
const sandboxNames = ['seatbelt', 'bwrap', 'docker', 'podman'];
const platformDefaults = new Map([['darwin', 'seatbelt'], ['linux', 'bwrap']]);
const agentDefaults = { codex: 'gpt-5.4', claudeCode: 'claude-opus-4-8' };
const credentialNames = {
  codex: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
  claudeCode: ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'],
};

/** @typedef {keyof typeof agentDefaults} SandcastleAgent */
/** @typedef {(typeof import('./config.mjs').defaults)['sandcastle']} Config */
/** @typedef {Pick<typeof import('@ai-hero/sandcastle'), 'run' | 'codex' | 'claudeCode'>} SandcastleModule */
/** @typedef {() => import('@ai-hero/sandcastle').SandboxProvider} SandboxFactory */
/** @typedef {{moduleUrl: string, sandboxUrl?: string, sandboxName: string, agent: SandcastleAgent, model: string, env: Record<string, string>}} Settings */
/** @typedef {{id: string, workspace: string, prompt: string, logPath: string}} RunRequest */
/** @typedef {{durationMs: number, outcome: 'completed' | 'executor-error', report: ReturnType<typeof parseReport>, outputTail: string, commits?: number}} Completion */

/** @param {string} root @param {string} id */
function resolvePackage(root, id) {
  const require = createRequire(join(root, 'package.json'));
  try {
    return pathToFileURL(require.resolve(id)).href;
  } catch (error) {
    if (!hasCode(error, 'ERR_PACKAGE_PATH_NOT_EXPORTED')) throw error;
    // Sandcastle 0.15 exports only the ESM import condition. Resolve from the same target root.
    const url = execFileSync(process.execPath, [
      '--experimental-import-meta-resolve', '--input-type=module', '-e',
      'process.stdout.write(import.meta.resolve(process.argv[1]))', id,
    ], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    fs.accessSync(fileURLToPath(url));
    return url;
  }
}

/** @param {string} root @returns {Record<string, string>} */
function readEnv(root) {
  const text = fs.readFileSync(join(root, '.sandcastle', '.env'), 'utf8');
  return Object.fromEntries([...text.matchAll(/^[ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]*=([^\r\n]*)/gm)]
    .map(([, key, raw]) => [key, raw.trim().replace(/^(['"])(.*)\1$/, '$2')]));
}

/** @param {string} root @param {Config} config @returns {Settings | {reason: string}} */
function preflight(root, config) {
  if (config.enabled !== true) return { reason: 'enable sandcastle.enabled in .relay/config.json.' };
  const agent = config.agent;
  if (agent !== 'codex' && agent !== 'claudeCode') {
    return { reason: 'set sandcastle.agent to codex or claudeCode.' };
  }
  const sandboxName = config.sandbox ?? platformDefaults.get(process.platform);
  if (!sandboxName || !sandboxNames.includes(sandboxName)) {
    return { reason: 'set sandcastle.sandbox to a supported provider: seatbelt, bwrap, docker or podman.' };
  }
  const override = process.env.AGENT_RELAY_SANDCASTLE_MODULE;
  let moduleUrl;
  try {
    if (override !== undefined) {
      if (!isAbsolute(override)) return { reason: 'set AGENT_RELAY_SANDCASTLE_MODULE to an absolute module path.' };
      fs.accessSync(override);
      moduleUrl = pathToFileURL(override).href;
    } else {
      moduleUrl = resolvePackage(root, packageName);
    }
  } catch {
    return { reason: override === undefined ? `install ${packageName} in the target repository.`
      : 'check that AGENT_RELAY_SANDCASTLE_MODULE points to a readable module.' };
  }
  let sandboxUrl;
  if (override === undefined) {
    try {
      sandboxUrl = resolvePackage(root, `${packageName}/sandboxes/${sandboxName}`);
    } catch {
      return { reason: `sandbox ${sandboxName} could not be resolved. Check the installed Sandcastle package and sandcastle.sandbox.` };
    }
  }
  let env = {};
  try {
    env = readEnv(root);
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) return { reason: 'check that .sandcastle/.env in the main repository is readable.' };
  }
  /** @type {Record<string, string>} */
  const effectiveEnv = { ...env };
  const keys = credentialNames[agent];
  for (const key of keys) {
    const value = process.env[key];
    if (!effectiveEnv[key]?.trim() && value?.trim()) effectiveEnv[key] = value;
  }
  if (!keys.some((key) => effectiveEnv[key]?.trim())) {
    return { reason: agent === 'claudeCode'
      ? 'run `claude setup-token` and put CLAUDE_CODE_OAUTH_TOKEN in .sandcastle/.env, or set ANTHROPIC_API_KEY.'
      : 'set OPENAI_API_KEY or CODEX_API_KEY in your environment or .sandcastle/.env.' };
  }
  // The Sandcastle Codex provider invokes `codex exec`, which supports CODEX_API_KEY.
  if (agent === 'codex' && !effectiveEnv.CODEX_API_KEY && effectiveEnv.OPENAI_API_KEY) {
    effectiveEnv.CODEX_API_KEY = effectiveEnv.OPENAI_API_KEY;
  }
  return { moduleUrl, sandboxUrl, sandboxName, agent, model: config.model ?? agentDefaults[agent], env: effectiveEnv };
}

/** @template T @param {Worker} worker @returns {Promise<T | undefined>} */
function receive(worker) {
  return new Promise((resolve) => {
    /** @param {T} [value] */
    const finish = (value) => {
      worker.off('message', finish);
      worker.off('exit', onExit);
      resolve(value);
    };
    const onExit = () => finish();
    worker.once('message', finish);
    worker.once('exit', onExit);
  });
}

/** @param {string} root @param {Config} config */
export async function prepareSandcastle(root, config) {
  const settings = preflight(root, config);
  if ('reason' in settings) return settings;
  // The native providers install their own process shutdown listeners. Keep them and the
  // library's human-readable stdout/stderr out of Relay's signal handling and JSON output.
  const worker = new Worker(new URL(import.meta.url), { workerData: settings, stdout: true, stderr: true });
  worker.stdout.resume();
  worker.stderr.resume();
  worker.on('error', () => {});
  const ready = await /** @type {Promise<{reason?: string} | undefined>} */ (receive(worker));
  if (!ready || ready.reason) {
    await worker.terminate();
    return { reason: ready?.reason ?? 'Sandcastle could not start. Check the target repository installation.' };
  }
  const onTerm = () => worker.postMessage('abort');
  return {
    agent: settings.agent,
    close() {
      process.off('SIGTERM', onTerm);
      return worker.terminate();
    },
    /** @param {string} id @param {string} workspace @param {number} n @param {string} prompt */
    async run(id, workspace, n, prompt) {
      const started = performance.now();
      process.once('SIGTERM', onTerm);
      const completion = /** @type {Promise<Completion | undefined>} */ (receive(worker));
      worker.postMessage({ id, workspace, prompt, logPath: relayPath(root, 'runs', id, `attempt-${n}.sandcastle.log`) });
      return await completion ?? {
        durationMs: Math.round(performance.now() - started), outcome: /** @type {const} */ ('executor-error'),
        report: null, outputTail: 'Sandcastle exited before reporting an outcome.',
      };
    },
  };
}

/** @param {Record<string, string>} env */
function redactEnv(env) {
  const values = [...new Set(Object.values(env).filter(Boolean).flatMap((value) => [value, JSON.stringify(value).slice(1, -1)]))]
    .sort((a, b) => b.length - a.length);
  const pattern = values.length ? new RegExp(values.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g') : null;
  return (/** @type {string} */ text) => redact(pattern ? text.replace(pattern, '[redacted]') : text);
}

/**
 * Sandcastle's file display writes raw chunks and error details. Buffer writes to its
 * log in this worker so credentials split across chunks are removed before reaching disk.
 * @param {string} logPath @param {(text: string) => string} clean
 */
function captureLog(logPath, clean) {
  const chunks = /** @type {Buffer[]} */ ([]);
  const { writeFile, appendFile, writeFileSync, appendFileSync, promises } = fs;
  const { writeFile: writeAsync, appendFile: appendAsync } = promises;
  /** @param {unknown} data */
  const capture = (data) => chunks.push(ArrayBuffer.isView(data)
    ? Buffer.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)) : Buffer.from(String(data)));
  /**
   * @param {typeof writeFile | typeof appendFile} write
   */
  function intercept(write) {
    return (
      /** @type {fs.PathOrFileDescriptor} */ path,
      /** @type {string | Uint8Array} */ data,
      /** @type {fs.WriteFileOptions | fs.NoParamCallback} */ options,
      /** @type {fs.NoParamCallback} */ callback,
    ) => {
      const done = typeof options === 'function' ? options : callback;
      if (path !== logPath) {
        return typeof options === 'function' ? write(path, data, done) : write(path, data, options, done);
      }
      capture(data);
      queueMicrotask(() => done(null));
    };
  }
  Object.assign(fs, { writeFile: intercept(writeFile), appendFile: intercept(appendFile) });
  fs.writeFileSync = (path, data, options) => {
    if (path !== logPath) return writeFileSync(path, data, options);
    capture(data);
  };
  fs.appendFileSync = (path, data, options) => {
    if (path !== logPath) return appendFileSync(path, data, options);
    capture(data);
  };
  promises.writeFile = async (path, data, options) => {
    if (path !== logPath) return writeAsync(path, data, options);
    capture(data);
  };
  promises.appendFile = async (path, data, options) => {
    if (path !== logPath) return appendAsync(path, data, options);
    capture(data);
  };
  syncBuiltinESMExports();
  return () => {
    Object.assign(fs, { writeFile, appendFile, writeFileSync, appendFileSync });
    Object.assign(promises, { writeFile: writeAsync, appendFile: appendAsync });
    syncBuiltinESMExports();
    if (chunks.length) writeAtomic(logPath, clean(Buffer.concat(chunks).toString('utf8')), 0o600);
  };
}

/** @param {Settings} settings @param {import('node:worker_threads').MessagePort} port */
async function runWorker(settings, port) {
  const { moduleUrl, sandboxUrl, sandboxName, agent, model, env } = settings;
  /** @type {SandcastleModule & {sandboxes?: Record<string, SandboxFactory>}} */
  let mod;
  try {
    mod = await import(moduleUrl);
    if (typeof mod.run !== 'function' || typeof mod[agent] !== 'function') throw new Error();
  } catch {
    port.postMessage({ reason: `check that Sandcastle exports run and ${agent}, and that its dependencies are installed.` });
    return port.close();
  }
  let sandbox;
  try {
    const factory = sandboxUrl ? (await import(sandboxUrl))[sandboxName] : mod.sandboxes?.[sandboxName];
    sandbox = factory();
    if (!sandbox || sandbox.name === 'no-sandbox' || sandbox.tag === 'none') throw new Error();
  } catch {
    port.postMessage({ reason: `sandbox ${sandboxName} is unavailable. Check its installation and platform support, or configure another sandbox.` });
    return port.close();
  }
  const controller = new AbortController();
  port.on('message', async (/** @type {RunRequest | 'abort'} */ message) => {
    if (message === 'abort') return controller.abort();
    const { id, workspace, prompt, logPath } = message;
    const started = performance.now();
    const clean = redactEnv(env);
    const flushLog = captureLog(logPath, clean);
    /** @type {Omit<Completion, 'durationMs'>} */
    let outcome;
    try {
      const result = await mod.run({
        agent: mod[agent](model, { env, captureSessions: false }), sandbox, cwd: workspace, prompt,
        branchStrategy: { type: 'head' }, name: id, maxIterations: 1,
        logging: { type: 'file', path: logPath }, signal: controller.signal,
      });
      outcome = {
        outcome: 'completed', report: parseReport(result.stdout, clean),
        outputTail: clean(result.stdout).slice(-4000), commits: result.commits.length,
      };
    } catch (error) {
      outcome = {
        outcome: 'executor-error', report: null,
        outputTail: clean(error instanceof Error ? error.message : String(error)).slice(-4000),
      };
    }
    flushLog();
    port.postMessage({ ...outcome, durationMs: Math.round(performance.now() - started) });
    port.close();
  });
  port.postMessage({});
}

if (parentPort && workerData) await runWorker(workerData, parentPort);
