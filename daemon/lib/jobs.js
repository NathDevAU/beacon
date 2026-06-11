'use strict';

const { spawn } = require('child_process');
const crypto = require('crypto');

// Bound per-job output so a chatty process can't exhaust memory.
const MAX_RECORDS = 5000;

/** @type {Map<string, object>} */
const jobs = new Map();

function newId() {
  return crypto.randomBytes(6).toString('hex');
}

function emit(job, rec) {
  job.buffer.push(rec);
  if (job.buffer.length > MAX_RECORDS) job.buffer.shift();
  for (const fn of job.listeners) {
    try {
      fn(rec);
    } catch (_) {
      /* a broken listener must not break the job */
    }
  }
}

/**
 * Start a new job.
 * @param {{command:string, cwd?:string, label?:string}} opts
 * @returns {object} job
 */
function create({ command, cwd, label }) {
  if (!command || typeof command !== 'string') {
    throw new Error('command is required');
  }
  const id = newId();
  const job = {
    id,
    label: label || command,
    command,
    cwd: cwd || process.cwd(),
    status: 'running',
    pid: null,
    exitCode: null,
    signal: null,
    startedAt: Date.now(),
    endedAt: null,
    buffer: [],
    seq: 0,
    listeners: new Set(),
    child: null,
  };

  let child;
  try {
    child = spawn(command, {
      cwd: job.cwd,
      shell: true,
      windowsHide: true,
      env: process.env,
    });
  } catch (err) {
    job.status = 'error';
    job.endedAt = Date.now();
    emit(job, { seq: job.seq++, stream: 'system', data: `spawn failed: ${err.message}`, t: Date.now() });
    jobs.set(id, job);
    return job;
  }

  job.child = child;
  job.pid = child.pid;

  const record = (stream, chunk) => {
    emit(job, { seq: job.seq++, stream, data: chunk.toString(), t: Date.now() });
  };

  child.stdout.on('data', (d) => record('stdout', d));
  child.stderr.on('data', (d) => record('stderr', d));

  child.on('error', (err) => {
    job.status = 'error';
    record('system', `process error: ${err.message}`);
  });

  child.on('exit', (code, signal) => {
    job.exitCode = code;
    job.signal = signal;
    job.endedAt = Date.now();
    if (job.status !== 'killed' && job.status !== 'error') {
      job.status = signal ? 'killed' : code === 0 ? 'exited' : 'failed';
    }
    record('system', `[${job.status}] code=${code} signal=${signal || '-'}`);
    job.child = null;
  });

  jobs.set(id, job);
  return job;
}

function get(id) {
  return jobs.get(id);
}

function list() {
  return Array.from(jobs.values()).map(summary);
}

function summary(job) {
  return {
    id: job.id,
    label: job.label,
    command: job.command,
    cwd: job.cwd,
    status: job.status,
    pid: job.pid,
    exitCode: job.exitCode,
    signal: job.signal,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    lines: job.buffer.length,
  };
}

function detail(job) {
  return { ...summary(job), buffer: job.buffer };
}

function sendInput(id, data) {
  const job = jobs.get(id);
  if (!job || !job.child || job.status !== 'running') return false;
  try {
    job.child.stdin.write(data);
    return true;
  } catch (_) {
    return false;
  }
}

function kill(id) {
  const job = jobs.get(id);
  if (!job || !job.child) return false;
  job.status = 'killed';
  if (process.platform === 'win32') {
    // shell:true wraps the real process in cmd.exe; /T kills the whole tree.
    try {
      spawn('taskkill', ['/pid', String(job.pid), '/T', '/F'], { windowsHide: true });
    } catch (_) {
      try { job.child.kill(); } catch (_) { /* noop */ }
    }
  } else {
    try { job.child.kill('SIGTERM'); } catch (_) { /* noop */ }
  }
  return true;
}

function remove(id) {
  const job = jobs.get(id);
  if (!job) return false;
  if (job.status === 'running') return false; // kill it first
  jobs.delete(id);
  return true;
}

function addListener(id, fn) {
  const job = jobs.get(id);
  if (job) job.listeners.add(fn);
}

function removeListener(id, fn) {
  const job = jobs.get(id);
  if (job) job.listeners.delete(fn);
}

module.exports = {
  create,
  get,
  list,
  detail,
  summary,
  sendInput,
  kill,
  remove,
  addListener,
  removeListener,
  MAX_RECORDS,
};
