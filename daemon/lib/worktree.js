'use strict';

// Thin async wrappers around `git worktree` for per-task isolation. Zero deps — shells out
// to git via execFile. Each task gets its own branch + working tree under
// <repoRoot>/.beacon-worktrees/<id>, so parallel agents never collide on the index.

const { execFile } = require('child_process');
const path = require('path');

function git(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', cwd, ...args], { maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = stderr;
        return reject(err);
      }
      resolve(stdout);
    });
  });
}

async function isRepo(dir) {
  try {
    const out = await git(dir, ['rev-parse', '--is-inside-work-tree']);
    return out.trim() === 'true';
  } catch (_) {
    return false;
  }
}

// Create a branch + worktree for a task. Branches off current HEAD.
async function add(repoRoot, id) {
  const branch = `beacon/${id}`;
  const wtPath = path.join(repoRoot, '.beacon-worktrees', id);
  await git(repoRoot, ['worktree', 'add', '-b', branch, wtPath]);
  return { path: wtPath, branch };
}

// Tracked changes vs HEAD plus untracked file list.
async function diff(wtPath) {
  const tracked = await git(wtPath, ['diff', 'HEAD']);
  let untracked = '';
  try {
    untracked = (await git(wtPath, ['ls-files', '--others', '--exclude-standard'])).trim();
  } catch (_) { /* noop */ }
  return { diff: tracked, untracked: untracked ? untracked.split('\n') : [] };
}

async function hasChanges(wtPath) {
  const out = await git(wtPath, ['status', '--porcelain']);
  return out.trim().length > 0;
}

async function commit(wtPath, message) {
  await git(wtPath, ['add', '-A']);
  if (!(await hasChanges(wtPath))) return false; // nothing to commit
  await git(wtPath, ['commit', '-m', message || 'beacon: task changes']);
  return true;
}

// Merge the task branch back into the repo's current branch.
async function merge(repoRoot, branch) {
  await git(repoRoot, ['merge', '--no-ff', branch, '-m', `beacon: merge ${branch}`]);
  return true;
}

async function removeWorktree(repoRoot, wtPath) {
  try { await git(repoRoot, ['worktree', 'remove', '--force', wtPath]); } catch (_) { /* noop */ }
}

async function deleteBranch(repoRoot, branch) {
  try { await git(repoRoot, ['branch', '-D', branch]); } catch (_) { /* noop */ }
}

module.exports = { git, isRepo, add, diff, hasChanges, commit, merge, removeWorktree, deleteBranch };
