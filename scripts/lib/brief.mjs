// @ts-check

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { relayPath } from './store.mjs';

const contextPaths = ['AGENTS.md', 'CLAUDE.md', 'GLOSSARY.md', 'docs/adr/', '.relay/brain.md'];

/** @param {string} root @param {import('./store.mjs').Task} task @param {import('./store.mjs').RunningAttempt} attempt */
export function writeBrief(root, task, { n, executor }) {
  const directory = relayPath(root, 'runs', task.id);
  const path = join(directory, `attempt-${n}.prompt.md`);
  const context = contextPaths.filter((pointer) => existsSync(join(root, pointer)));
  const previous = [...task.attempts].reverse().find((item) =>
    !('outcome' in item && item.outcome.startsWith('provider-error:')));
  const finished = previous && 'endedAt' in previous ? previous : undefined;
  const rejection = finished?.verdict?.decision === 'reject' ? finished.verdict : undefined;
  const changedFiles = finished?.evidence?.changedFiles;
  mkdirSync(directory, { recursive: true });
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
