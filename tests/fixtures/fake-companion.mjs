// @ts-check

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const mode = process.env.FAKE_CODEX_MODE ?? 'success';
const file = process.env.FAKE_CODEX_FILE ?? 'fake-output.txt';
const log = process.env.FAKE_CODEX_LOG;
if (log) appendFileSync(log, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }) + '\n');

if (process.argv[2] === 'setup' && process.argv[3] === '--json') {
  const ready = process.env.FAKE_CODEX_SETUP !== 'not-ready';
  console.log(JSON.stringify({
    ready, codex: { available: true }, auth: { loggedIn: ready, detail: 'fixture@example.invalid' },
  }));
  process.exit(0);
}

if (process.argv[2] === 'cancel') {
  console.log('Fixture cancellation output');
  console.error('Fixture cancellation failure');
  process.exit(1);
}

if (process.env.FAKE_CODEX_DELAY_MS) await delay(Number(process.env.FAKE_CODEX_DELAY_MS));

const errors = new Map([
  ['rate-limit', '429 Too Many Requests: rate limit exceeded'],
  ['auth', '401 Unauthorized: please run codex login'],
  ['outage', 'HTTP 502 Bad Gateway'],
  ['missing', 'Codex CLI is not installed'],
  ['crash', 'unexpected tool failure'],
]);

const error = errors.get(mode);
if (mode === 'quota') {
  writeFileSync('partial-output.txt', 'Partial Codex changes\n');
  console.log('429: You have hit your USAGE LIMIT.');
  process.exitCode = 1;
} else if (mode === 'prefixed-quota') {
  console.error("[codex] Codex error: You've hit your usage limit. Try again later.");
  process.exitCode = 1;
} else if (mode === 'report-crash') {
  const report = { summary: 'Documented rate limit handling', filesChanged: [], testsRun: [], notes: '' };
  console.log(`<relay-report>${JSON.stringify(report)}</relay-report>`);
  console.error('Codex error: unexpected tool failure');
  process.exitCode = 1;
} else if (error) {
  console.error(`Codex error: ${error}`);
  process.exitCode = 1;
} else if (mode === 'hang') {
  writeFileSync(file, 'Partial Codex changes\n');
  setInterval(() => {}, 60_000);
} else if (mode === 'same') {
  writeFileSync(file, 'same\n');
} else if (mode === 'overwrite') {
  writeFileSync(file, process.env.FAKE_CODEX_CONTENT ?? 'fixture change\n');
} else if (mode === 'success') {
  const old = readFileSync(file, { encoding: 'utf8', flag: 'a+' });
  const k = old ? old.split('\n').length + (old.endsWith('\n') ? 0 : 1) : 1;
  appendFileSync(file, `${old && !old.endsWith('\n') ? '\n' : ''}attempt ${k}\n`);
  const report = { summary: `Wrote attempt ${k}`, filesChanged: [file], testsRun: [], notes: '' };
  console.log(`Finished writing ${file}.\n<relay-report>${JSON.stringify(report)}</relay-report>`);
}
