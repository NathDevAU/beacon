'use strict';

// Task queue with a concurrency cap and an optional worktree-per-task workflow.
// Lifecycle: queued -> running -> (review | done) -> done | discarded.
//   - non-worktree tasks finish straight to 'done' when their job ends.
//   - worktree tasks land in 'review' so changes can be inspected and
//     committed/merged/discarded from the phone.
// Tasks persist to <dataDir>/tasks.json. A task left 'running' by a crashed daemon
// restores as 'interrupted'.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const worktree = require('./worktree');

const TERMINAL_JOB = new Set(['exited', 'failed', 'killed', 'error', 'orphaned']);

let FILE = null;
let capacity = 2;
let jobsApi = null;
/** @type {Array<object>} */
let tasks = [];

function configure({ dataDir, capacity: c, jobs } = {}) {
  if (Number.isFinite(c) && c > 0) capacity = c;
  if (jobs) jobsApi = jobs;
  if (dataDir) {
    FILE = path.join(dataDir, 'tasks.json');
    load();
  }
}

function load() {
  try {
    if (fs.existsSync(FILE)) {
      tasks = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      if (!Array.isArray(tasks)) tasks = [];
    }
  } catch (err) {
    console.error(`[beacon] tasks: failed to read ${FILE}: ${err.message}`);
    tasks = [];
  }
  for (const t of tasks) {
    if (t.status === 'running') t.status = 'interrupted'; // job died with the prior daemon
  }
}

function persist() {
  if (!FILE) return;
  const tmp = `${FILE}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(tasks, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
  } catch (err) {
    console.error(`[beacon] tasks: failed to write ${FILE}: ${err.message}`);
    try { fs.unlinkSync(tmp); } catch (_) { /* noop */ }
  }
}

function newId() {
  return crypto.randomBytes(5).toString('hex');
}

function publicTask(t) {
  return {
    id: t.id,
    label: t.label,
    type: t.type,
    status: t.status,
    jobId: t.jobId || null,
    jobStatus: t.jobStatus || null,
    branch: t.worktree ? t.worktree.branch : null,
    useWorktree: Boolean(t.useWorktree),
    cwd: t.cwd,
    error: t.error || null,
    createdAt: t.createdAt,
  };
}

function list() {
  return tasks.map(publicTask);
}

function get(id) {
  return tasks.find((t) => t.id === id);
}

function runningCount() {
  return tasks.filter((t) => t.status === 'running').length;
}

async function enqueue(spec) {
  if (!jobsApi) throw new Error('queue not configured');
  const isAgent = spec.type === 'agent';
  if (isAgent && !spec.prompt) throw new Error('prompt is required for agent tasks');
  if (!isAgent && !spec.command) throw new Error('command is required');
  const task = {
    id: newId(),
    label: spec.label || (isAgent ? String(spec.prompt).slice(0, 60) : spec.command),
    type: isAgent ? 'agent' : 'process',
    prompt: spec.prompt || null,
    command: spec.command || null,
    permissionMode: spec.permissionMode || null,
    cwd: spec.cwd || process.cwd(),
    useWorktree: Boolean(spec.useWorktree),
    status: 'queued',
    jobId: null,
    jobStatus: null,
    worktree: null,
    error: null,
    createdAt: Date.now(),
  };
  tasks.push(task);
  persist();
  await pump();
  return publicTask(task);
}

async function pump() {
  while (runningCount() < capacity) {
    const next = tasks.find((t) => t.status === 'queued');
    if (!next) break;
    await start(next);
  }
}

async function start(task) {
  task.status = 'running';
  persist();
  let cwd = task.cwd;

  if (task.useWorktree) {
    try {
      if (!(await worktree.isRepo(task.cwd))) throw new Error(`${task.cwd} is not a git repo`);
      task.worktree = await worktree.add(task.cwd, task.id);
      cwd = task.worktree.path;
    } catch (err) {
      task.status = 'failed';
      task.error = `worktree: ${err.message}`;
      persist();
      return;
    }
  }

  try {
    const job =
      task.type === 'agent'
        ? jobsApi.createAgent({ prompt: task.prompt, cwd, label: task.label, permissionMode: task.permissionMode || undefined })
        : jobsApi.create({ command: task.command, cwd, label: task.label });
    task.jobId = job.id;
    persist();
  } catch (err) {
    task.status = 'failed';
    task.error = err.message;
    persist();
  }
}

// Wire as a jobs status listener; advances a task when its job ends.
function onJobStatus(job) {
  const t = tasks.find((x) => x.jobId === job.id && x.status === 'running');
  if (!t) return;
  if (!TERMINAL_JOB.has(job.status)) return;
  t.jobStatus = job.status;
  t.status = t.useWorktree ? 'review' : 'done';
  persist();
  pump().catch((e) => console.error('[beacon] queue pump:', e.message));
}

async function diff(id) {
  const t = get(id);
  if (!t || !t.worktree) return null;
  return worktree.diff(t.worktree.path);
}

async function commit(id, message) {
  const t = get(id);
  if (!t || !t.worktree) return false;
  return worktree.commit(t.worktree.path, message);
}

async function cleanup(t) {
  if (!t.worktree) return;
  await worktree.removeWorktree(t.cwd, t.worktree.path);
  await worktree.deleteBranch(t.cwd, t.worktree.branch);
}

async function merge(id) {
  const t = get(id);
  if (!t || !t.worktree) return false;
  await worktree.commit(t.worktree.path, t.label || 'beacon task'); // ensure work is committed
  await worktree.merge(t.cwd, t.worktree.branch);
  await cleanup(t);
  t.worktree = null;
  t.status = 'done';
  persist();
  return true;
}

async function discard(id) {
  const t = get(id);
  if (!t) return false;
  if (t.worktree) {
    await cleanup(t);
    t.worktree = null;
  }
  t.status = 'discarded';
  persist();
  return true;
}

function remove(id) {
  const idx = tasks.findIndex((t) => t.id === id);
  if (idx === -1) return false;
  if (tasks[idx].status === 'running') return false;
  tasks.splice(idx, 1);
  persist();
  return true;
}

module.exports = { configure, enqueue, list, getRaw: get, onJobStatus, diff, commit, merge, discard, remove };
