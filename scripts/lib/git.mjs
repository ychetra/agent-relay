// @ts-check

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** @param {string} cwd @param {string[]} args @param {number} [allowedExit] @param {string} [index] */
function git(cwd, args, allowedExit, index) {
  const result = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', ...(index ? { GIT_INDEX_FILE: index } : {}) },
  });
  if (result.error) throw result.error;
  if (result.status === allowedExit) return null;
  if (result.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${result.stderr.trim() || result.stdout.trim() || result.signal || result.status}`);
  }
  return result.stdout.trimEnd();
}

export function repoRoot() {
  try {
    const common = git(process.cwd(), ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    return dirname(realpathSync(common ?? ''));
  } catch {
    throw new Error('Run relay inside a git repository.');
  }
}

/** @param {string} workspace */
export function head(workspace) {
  const sha = git(workspace, ['rev-parse', '--verify', 'HEAD^{commit}'], 128);
  if (!sha) throw new Error('The repository has no commits. Create a commit before planning a task.');
  return sha;
}

const withoutRelay = ['--', '.', ':(exclude).relay'];

/** @param {string} workspace @param {boolean} [excludeRelay] */
export function isDirty(workspace, excludeRelay = false) {
  return Boolean(git(workspace, ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--no-renames',
    ...(excludeRelay ? withoutRelay : [])]));
}

/** @param {string} root @param {string} workspace @param {string} branch @param {string} baseCommit */
export function addWorktree(root, workspace, branch, baseCommit) {
  git(root, ['worktree', 'add', '-b', branch, workspace, baseCommit]);
}

/** @param {string} workspace */
export function currentBranch(workspace) {
  return git(workspace, ['symbolic-ref', '--quiet', '--short', 'HEAD'], 1);
}

/** @param {string} workspace @param {string} branch */
export function requireWorktreeBranch(workspace, branch) {
  if (realpathSync(workspace) !== git(workspace, ['rev-parse', '--show-toplevel']) || currentBranch(workspace) !== branch) {
    throw new Error(`Expected task worktree on ${branch}.`);
  }
}

/** @param {string} workspace */
export function mergeInProgress(workspace) {
  return Boolean(git(workspace, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], 1));
}

/** @param {string} workspace */
function identity(workspace) {
  return [['user.name', 'AgentRelay'], ['user.email', 'agent-relay@localhost']].flatMap(([key, value]) =>
    git(workspace, ['config', '--get', key], 1) ? [] : ['-c', `${key}=${value}`]);
}

/** @param {string} workspace @param {string} message */
export function checkpoint(workspace, message) {
  git(workspace, ['add', '-A']);
  const staged = git(workspace, ['diff', '--cached', '--quiet'], 1) === null;
  if (!staged && !mergeInProgress(workspace)) return undefined;
  git(workspace, [...identity(workspace), 'commit', '--no-verify', '--no-gpg-sign', '-m', message]);
  return head(workspace);
}

/** @param {string} workspace @param {string} target */
export function resetWorktree(workspace, target) {
  git(workspace, ['reset', '--hard', target]);
  git(workspace, ['clean', '-fd']);
}

/** @param {string} workspace @param {string} branch @param {string} [message] @param {string} [index] */
export function merge(workspace, branch, message, index) {
  const options = [...identity(workspace), '-c', 'rerere.enabled=false', '-c', 'merge.autoStash=false', '-c', 'merge.ff=true'];
  const target = `refs/heads/${branch}`;
  const integrate = message === undefined ? [] : ['--no-ff', '-m', message];
  const result = git(workspace, [...options, 'merge', '--no-edit', '--no-gpg-sign', '--no-overwrite-ignore',
    ...integrate, target], 1, index);
  if (result !== null) return [];
  const files = git(workspace, ['diff', '--name-only', '--diff-filter=U', '-z'], undefined, index)
    ?.split('\0').filter(Boolean) ?? [];
  if (!files.length || !mergeInProgress(workspace)) throw new Error(`git merge of ${branch} failed.`);
  return files;
}

/** @param {string} root @param {string} branch @param {string} message */
export function integrateBranch(root, branch, message) {
  const names = ['--name-only', '-z', '--no-renames'];
  const staged = git(root, ['diff', '--cached', ...names, 'HEAD', '--', '.relay'])?.split('\0').filter(Boolean) ?? [];
  /** @param {string} [index] */
  const mergeAndAbortOnConflict = (index) => {
    const files = merge(root, branch, message, index);
    if (files.length) git(root, ['merge', '--abort'], undefined, index);
    return files;
  };
  if (!staged.length) return mergeAndAbortOnConflict();

  const incoming = git(root, ['diff', ...names, `HEAD...refs/heads/${branch}`, '--', '.relay'])?.split('\0').filter(Boolean) ?? [];
  if (staged.some((path) => incoming.some((file) => file === path || file.startsWith(`${path}/`) || path.startsWith(`${file}/`)))) {
    throw new Error('integrate refused: the merge overlaps staged .relay changes.');
  }

  // Git requires a clean index for a merge. Preserve the user's staged .relay entries in the real index.
  const directory = mkdtempSync(join(root, '.relay', 'locks', '.merge-'));
  const index = join(directory, 'index');
  try {
    git(root, ['read-tree', 'HEAD'], undefined, index);
    const files = mergeAndAbortOnConflict(index);
    if (!files.length) git(root, ['reset', '--quiet', 'HEAD', '--', '.', ...staged.map((path) => `:(exclude,literal)${path}`)]);
    return files;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** @param {string} root @param {string} workspace */
export function removeWorktree(root, workspace) {
  // Setup or verification may have left build artifacts in this dedicated worktree.
  git(root, ['worktree', 'remove', '--force', workspace]);
}

/** @param {string} root @param {string} branch */
export function deleteBranch(root, branch) {
  git(root, ['branch', '-D', '--', branch]);
}

/** @param {string} workspace @param {string[]} args @returns {Promise<Buffer>} */
function diffGit(workspace, args) {
  return new Promise((finish, fail) => {
    const child = spawn('git', args, {
      cwd: workspace, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    /** @type {Buffer[]} */
    const output = [];
    let stderr = '';
    child.stdout.on('data', (chunk) => output.push(chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => fail(new Error(`evidence refused: git ${args[0]}: ${error.message}`)));
    child.on('close', (code, signal) => {
      if (code === 0 || (code === 1 && args.includes('--no-index'))) {
        finish(Buffer.concat(output));
      } else {
        fail(new Error(`evidence refused: git ${args[0]} failed: ${stderr.trim() || signal || code}`));
      }
    });
  });
}

/** @param {Buffer[]} parts */
function sortPatches(parts) {
  // A checkpoint turns untracked files into tracked files. Order both kinds by their patch headers.
  const marker = Buffer.from('\ndiff --git ');
  const patches = parts.flatMap((part) => {
    if (!part.length) return [];
    const sections = [];
    let start = 0;
    for (let end = part.indexOf(marker); end !== -1; end = part.indexOf(marker, start)) {
      sections.push(part.subarray(start, end + 1));
      start = end + 1;
    }
    sections.push(part.subarray(start));
    return sections;
  });
  return Buffer.concat(patches.sort(Buffer.compare));
}

/** @param {string} workspace @param {string} baseCommit @param {{isolated?: boolean, excludeRelay?: boolean}} [options] */
export async function workspaceDiff(workspace, baseCommit, { isolated = false, excludeRelay = true } = {}) {
  const pathspec = excludeRelay ? withoutRelay : ['--', '.'];
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-color',
    ...(isolated ? ['--no-renames', '--src-prefix=a/', '--dst-prefix=b/'] : [])];
  const tracked = (await diffGit(workspace, [...diff, '--name-status', '-z', baseCommit, ...pathspec])).toString().split('\0');
  /** @type {Set<string>} */
  const changed = new Set();
  for (let i = 0; i < tracked.length - 1;) {
    const status = tracked[i++];
    changed.add(tracked[i++]);
    if (status.startsWith('R') || status.startsWith('C')) changed.add(tracked[i++]);
  }
  const untracked = (await diffGit(workspace, ['ls-files', '--others', '--exclude-standard', '-z', ...pathspec]))
    .toString().split('\0').filter(Boolean);
  const parts = [await diffGit(workspace, [...diff, '--binary', baseCommit, ...pathspec])];
  for (const path of untracked) {
    parts.push(await diffGit(workspace, [...diff, '--binary', '--no-index', '--', '/dev/null', path]));
    changed.add(path);
  }
  const stat = (await diffGit(workspace, [...diff, '--stat', baseCommit, ...pathspec])).toString().trimEnd();
  return {
    changedFiles: [...changed],
    diff: isolated ? sortPatches(parts) : Buffer.concat(parts),
    diffStat: [stat, `${untracked.length} untracked file${untracked.length === 1 ? '' : 's'}`].filter(Boolean).join('\n'),
  };
}
