// @ts-check

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { relayPath } from './store.mjs';

const contextPaths = ['AGENTS.md', 'CLAUDE.md', 'GLOSSARY.md', 'docs/adr/', '.relay/brain.md'];

/** @param {string} root @param {import('./store.mjs').Task} task @param {number} n */
export function writeBrief(root, task, n) {
  const directory = relayPath(root, 'runs', task.id);
  const path = join(directory, `attempt-${n}.prompt.md`);
  const context = contextPaths.filter((pointer) => existsSync(join(root, pointer)));
  mkdirSync(directory, { recursive: true });
  writeFileSync(path, [
    `# ${task.id} — ${task.title}`,
    '',
    `Workspace: ${task.workspace} (only edit files inside it).`,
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
    '## Previous-attempt feedback',
    '',
    '_No feedback provided._',
    '',
    '## Rules',
    '',
    '- Do not commit, push, or change branches.',
    '- Include no secrets in files or in your report.',
    '- Run relevant tests.',
    '',
    '## Report',
    '',
    'End your final message with a relay report in this format:',
    '<relay-report>{"summary": string, "filesChanged": string[], "testsRun": [{"command": string, "passed": boolean}], "notes": string}</relay-report>',
    '',
  ].join('\n'), { mode: 0o600 });
  return path;
}
