// @ts-check

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { refuseSecrets } from './secrets.mjs';
import { hasCode, listTasks, relayPath, withStateLock, writeAtomic } from './store.mjs';

const headings = {
  requirement: 'Requirements',
  decision: 'Decisions',
  constraint: 'Constraints',
  convention: 'Conventions',
  design: 'Design',
  lesson: 'Lessons',
};

export const emptyBrain = ['# Project brain', ...Object.values(headings).map((heading) => `## ${heading}`)]
  .join('\n\n') + '\n';

/** @param {string} path */
function readBrain(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return '';
    throw error;
  }
}

/** @param {string} text */
function singleLine(text) {
  return text.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();
}

/**
 * @param {string} root
 * @param {{kind?: string, text?: string, assumption?: boolean, source?: string}} options
 */
export function learn(root, { kind, text, assumption, source }) {
  if (!kind || !Object.hasOwn(headings, kind)) throw new Error('Provide a valid project brain --kind.');
  if (!text?.trim()) throw new Error('Provide project brain text with --text.');
  if ([...text].length > 500) throw new Error('Project brain text must be at most 500 characters.');
  const heading = `## ${headings[/** @type {keyof typeof headings} */ (kind)]}`;
  const reference = singleLine(source ?? '');
  const entry = `- [${assumption ? 'assumption' : 'verified'}] ${singleLine(text)}${reference ? ` (${reference})` : ''}`;
  refuseSecrets([text, source ?? '', entry]);

  return withStateLock(root, 'brain.transition', 'A project brain change is already in progress.', () => {
    const path = relayPath(root, 'brain.md');
    const brain = readBrain(path) || emptyBrain;
    const eol = brain.includes('\r\n') ? '\r\n' : '\n';
    const lines = brain.split(eol);
    const start = lines.indexOf(heading);
    if (start === -1) {
      writeAtomic(path, [brain.trimEnd(), heading, entry].join(eol + eol) + eol);
    } else {
      const next = lines.findIndex((line, index) => index > start && /^#{1,2}(?:\s|$)/.test(line));
      let end = next === -1 ? lines.length : next;
      if (lines.slice(start + 1, end).includes(entry)) return { added: false, kind, entry };
      while (end > start + 1 && !lines[end - 1].trim()) end--;
      lines.splice(end, 0, ...(end === start + 1 ? ['', entry] : [entry]));
      writeAtomic(path, lines.join(eol) + (lines.at(-1) === '' ? '' : eol));
    }
    return { added: true, kind, entry };
  });
}

/** @param {string} root */
function projectDocs(root) {
  const docs = ['AGENTS.md', 'CLAUDE.md', 'GLOSSARY.md']
    .filter((path) => statSync(join(root, path), { throwIfNoEntry: false })?.isFile());
  try {
    const adrs = readdirSync(join(root, 'docs', 'adr'))
      .filter((name) => name.endsWith('.md') && statSync(join(root, 'docs', 'adr', name), { throwIfNoEntry: false })?.isFile());
    docs.push(...adrs.sort().map((name) => `docs/adr/${name}`));
  } catch (error) {
    if (!hasCode(error, 'ENOENT') && !hasCode(error, 'ENOTDIR')) throw error;
  }
  return docs;
}

/** @param {string} root */
async function unfinishedTasks(root) {
  return (await listTasks(root))
    .filter(({ status }) => status !== 'accepted' && status !== 'cancelled' && status !== 'integrated')
    .map(({ id, status, title, blockedReason, attempts, isolated, branch, workspace }) => ({
      id, status, title, blockedReason: blockedReason ?? null, attemptCount: attempts.length,
      ...(isolated ? { branch, workspace } : {}),
    }));
}

/** @param {string} root */
export async function context(root) {
  return {
    brain: readBrain(relayPath(root, 'brain.md')), docs: projectDocs(root), unfinishedTasks: await unfinishedTasks(root),
  };
}

/** @param {Awaited<ReturnType<typeof context>>} snapshot */
export function formatContext({ brain, docs, unfinishedTasks }) {
  const lines = [
    brain.trimEnd(),
    '## Project docs',
    docs.map((path) => `- \`${path}\``).join('\n') || '_None._',
    '## Unfinished tasks',
    unfinishedTasks.map(({ id, status, title, blockedReason, attemptCount, branch, workspace }) =>
      `- ${id} (${status}, ${attemptCount} attempt${attemptCount === 1 ? '' : 's'}${blockedReason ? `, ${blockedReason}` : ''}) ${singleLine(title)}${branch ? ` (${branch}, ${workspace})` : ''}`
    ).join('\n') || '_None._',
  ];
  return lines.filter(Boolean).join('\n\n');
}

/** @param {string} root */
export async function hookContext(root) {
  if (!statSync(relayPath(root), { throwIfNoEntry: false })?.isDirectory()) return '';
  const tasks = await unfinishedTasks(root);
  const hasEntries = /^- \[(?:verified|assumption)\] .+/m.test(readBrain(relayPath(root, 'brain.md')));
  const lines = [`AgentRelay: ${tasks.length} unfinished task${tasks.length === 1 ? '' : 's'}`];
  const available = 40 - lines.length - Number(hasEntries);
  const shown = tasks.length > available ? available - 1 : tasks.length;
  for (const { id, status, branch, workspace } of tasks.slice(0, shown)) {
    lines.push(`- ${id} (${status}) /agent-relay:resume ${id}${branch ? ` (${branch}, ${workspace})` : ''}`);
  }
  if (shown < tasks.length) lines.push(`- ${tasks.length - shown} more. Run /agent-relay:status to see all tasks.`);
  if (hasEntries) lines.push('Project brain: .relay/brain.md');
  return lines.join('\n');
}
