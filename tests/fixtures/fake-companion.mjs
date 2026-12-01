// @ts-check

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const mode = process.env.FAKE_CODEX_MODE ?? 'success';
const file = process.env.FAKE_CODEX_FILE ?? 'fake-output.txt';
const log = process.env.FAKE_CODEX_LOG;
if (log) appendFileSync(log, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }) + '\n');

const errors = new Map([
  ['quota', "You've hit your usage limit. Upgrade to Pro or try again later."],
  ['rate-limit', '429 Too Many Requests: rate limit exceeded'],
  ['auth', '401 Unauthorized: please run codex login'],
  ['outage', '503 Service Unavailable'],
  ['crash', 'unexpected tool failure'],
]);

const error = errors.get(mode);
if (error) {
  console.error(`Codex error: ${error}`);
  process.exitCode = 1;
} else if (mode === 'hang') {
  setInterval(() => {}, 60_000);
} else if (mode === 'same') {
  writeFileSync(file, 'same\n');
} else if (mode === 'success') {
  const old = readFileSync(file, { encoding: 'utf8', flag: 'a+' });
  const k = old ? old.split('\n').length + (old.endsWith('\n') ? 0 : 1) : 1;
  appendFileSync(file, `${old && !old.endsWith('\n') ? '\n' : ''}attempt ${k}\n`);
  const report = { summary: `Wrote attempt ${k}`, filesChanged: [file], testsRun: [], notes: '' };
  console.log(`Finished writing ${file}.\n<relay-report>${JSON.stringify(report)}</relay-report>`);
}
