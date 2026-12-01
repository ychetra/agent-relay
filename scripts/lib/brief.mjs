// @ts-check

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { relayPath } from './store.mjs';

const contextPaths = ['AGENTS.md', 'CLAUDE.md', 'GLOSSARY.md', 'docs/adr/', '.relay/brain.md'];

/** @param {string} root @param {string} id @param {number} n */
export function briefPath(root, id, n) {
  return relayPath(root, 'runs', id, `attempt-${n}.prompt.md`);
}

/** @param {string} root @param {import('./store.mjs').Task} task @param {import('./store.mjs').RunningAttempt} attempt */
export function writeBrief(root, task, { n, executor }) {
  const path = briefPath(root, task.id, n);
  const context = contextPaths.filter((pointer) => existsSync(join(root, pointer)));
  const previous = [...task.attempts].reverse()
    .filter((attempt) => 'endedAt' in attempt)
    .find((attempt) => attempt.evidence || attempt.verdict);
  const rejection = previous?.verdict?.decision === 'reject' ? previous.verdict : undefined;
  const changedFiles = previous?.evidence?.changedFiles;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, [
    `# ${task.id} — ${task.title}`,
    '',
    `Workspace: ${task.workspace} (only edit files inside it).`,
    ...(executor === 'sonnet' ? ['Earlier partial changes may exist in the workspace. Inspect them before editing.'] : []),
    '',
    '## Goal',
    '',
    task.brief ?? task.title,
    '',
    '## Acceptance criteria',
    '',
    ...task.criteria.map((criterion, index) => `${index + 1}. ${criterion}`),
    '',
    '## Context pointers',
    '',
    ...context.map((pointer) => `- \`${pointer}\``),
    '',
    '## Previous attempt feedback',
    '',
    rejection?.feedback ?? '_No feedback provided._',
    ...(changedFiles?.length ? ['', 'Files changed in the previous attempt:', ...changedFiles.map((file) => `- ${JSON.stringify(file)}`)] : []),
    '',
    '## Rules',
    '',
    '- Do not commit, push, or change branches.',
    '- Include no secrets in files or in your report.',
    '- Run relevant tests.',
    "- The sandbox may have no network access: dependencies are already installed; don't install packages — if one is truly needed, stop and say so in the report.",
    '',
    '## Report',
    '',
    'End your final message with a relay report in this format:',
    '<relay-report>{"summary": string, "filesChanged": string[], "testsRun": [{"command": string, "passed": boolean}], "notes": string}</relay-report>',
    '',
  ].join('\n'), { mode: 0o600 });
  return path;
}
