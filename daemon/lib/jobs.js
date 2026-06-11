'use strict';

const { spawn } = require('child_process');
const crypto = require('crypto');

const persistence = require('./persistence');
const agent = require('./agent');

// Bound per-job output so a chatty process can't exhaust memory.
const MAX_RECORDS = 5000;

// Executable for agent jobs (overridable for tests via configure).
let AGENT_CMD = 'claude';

const TERMINAL = new Set(['exited', 'failed', 'killed', 'error', 'orphaned']);

/** @type {Map<string, object>} */
const jobs = new Map();

// Optional hook fired on every status change (wired by the daemon for push, etc.).
let statusHook = null;

function configure({ dataDir, retain, agentCommand } = {}) {
  persistence.configure({ dir: dataDir, retain });
  if (agentCommand) AGENT_CMD = agentCommand;
}

function onStatusChange(fn) {
  statusHook = typeof fn === 'function' ? fn : null;
}

// Rehydrate persisted jobs from disk (call once at startup, after configure).
function restore() {
  for (const job of persistence.restore(MAX_RECORDS)) {
    jobs.set(job.id, job);
  }
  return jobs.size;
}

function newId() {
  return crypto.randomBytes(6).toString('hex');
}

function emit(job, rec) {
  job.buffer.push(rec);
  if (job.buffer.length > MAX_RECORDS) job.buffer.shift();
  persistence.recordRec(job.id, rec);
  for (const fn of job.listeners) {
    try {
      fn(rec);
    } catch (_) {
      /* a broken listener must not break the job */
    }
  }
}

// Centralize status transitions so persistence, journal close, and the status hook
// all stay in sync no matter which code path ends the job.
function setStatus(job, status) {
  job.status = status;
  persistence.recordStatus(job);
  if (TERMINAL.has(status)) persistence.closeJob(job.id);
  if (statusHook) {
    try { statusHook(job); } catch (_) { /* hook must not break the job */ }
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
    type: 'process',
    label: label || command,
    command,
    cwd: cwd || process.cwd(),
    sessionId: null,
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
    awaiting: null,
  };

  jobs.set(id, job);
  persistence.recordMeta(job);
  persistence.recordStatus(job);

  let child;
  try {
    child = spawn(command, {
      cwd: job.cwd,
      shell: true,
      windowsHide: true,
      env: process.env,
    });
  } catch (err) {
    job.endedAt = Date.now();
    emit(job, { seq: job.seq++, stream: 'system', data: `spawn failed: ${err.message}`, t: Date.now() });
    setStatus(job, 'error');
    persistence.enforceRetention();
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
    record('system', `process error: ${err.message}`);
    setStatus(job, 'error');
  });

  child.on('exit', (code, signal) => {
    job.exitCode = code;
    job.signal = signal;
    job.endedAt = Date.now();
    const next =
      job.status === 'killed' || job.status === 'error'
        ? job.status
        : signal
          ? 'killed'
          : code === 0
            ? 'exited'
            : 'failed';
    record('system', `[${next}] code=${code} signal=${signal || '-'}`);
    setStatus(job, next);
    job.child = null;
  });

  persistence.enforceRetention();
  return job;
}

// Mark an agent job as awaiting a user decision/turn and fire the status hook (push).
function markAwaiting(job, awaiting) {
  job.awaiting = awaiting;
  if (statusHook) {
    try { statusHook(job); } catch (_) { /* noop */ }
  }
}

/**
 * Start an agent (Claude Code) job over the stream-json control surface.
 * @param {{prompt?:string, cwd?:string, label?:string, permissionMode?:string,
 *          model?:string, resume?:string, allowedTools?:string[], maxTurns?:number}} opts
 */
function createAgent(opts = {}) {
  const args = agent.buildArgs(opts);
  const id = newId();
  const job = {
    id,
    type: 'agent',
    label: opts.label || (opts.prompt ? opts.prompt.slice(0, 60) : 'agent session'),
    command: `${AGENT_CMD} ${args.join(' ')}`,
    cwd: opts.cwd || process.cwd(),
    sessionId: opts.resume || null,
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
    awaiting: null,
  };

  jobs.set(id, job);
  persistence.recordMeta(job);
  persistence.recordStatus(job);

  let child;
  try {
    child = spawn(AGENT_CMD, args, { cwd: job.cwd, shell: true, windowsHide: true, env: process.env });
  } catch (err) {
    job.endedAt = Date.now();
    emit(job, { seq: job.seq++, stream: 'system', data: `agent spawn failed: ${err.message}`, t: Date.now() });
    setStatus(job, 'error');
    return job;
  }

  job.child = child;
  job.pid = child.pid;
  let terminalSeen = false;

  // First user turn over stdin (avoids all CLI quoting).
  if (opts.prompt) {
    try { child.stdin.write(agent.userTurnLine(opts.prompt)); } catch (_) { /* noop */ }
  }

  // Line-buffer stdout and parse each NDJSON event.
  let acc = '';
  child.stdout.on('data', (d) => {
    acc += d.toString();
    let nl;
    while ((nl = acc.indexOf('\n')) >= 0) {
      const line = acc.slice(0, nl);
      acc = acc.slice(nl + 1);
      const rec = agent.parseLine(line);
      if (!rec) continue;
      emit(job, { seq: job.seq++, stream: 'event', kind: rec.kind, data: rec.data, t: Date.now() });
      if (rec.sessionId && !job.sessionId) {
        job.sessionId = rec.sessionId;
        persistence.recordSession(job);
      }
      if (rec.awaiting) markAwaiting(job, rec.awaiting);
      if (rec.terminal) {
        terminalSeen = true;
        job.awaiting = null;
        job.endedAt = Date.now();
        job.exitCode = rec.isError ? 1 : 0;
        setStatus(job, rec.isError ? 'failed' : 'exited');
      }
    }
  });

  child.stderr.on('data', (d) => {
    emit(job, { seq: job.seq++, stream: 'stderr', data: d.toString(), t: Date.now() });
  });

  child.on('error', (err) => {
    emit(job, { seq: job.seq++, stream: 'system', data: `agent error: ${err.message}`, t: Date.now() });
    if (!terminalSeen) setStatus(job, 'error');
  });

  child.on('exit', (code, signal) => {
    job.child = null;
    if (terminalSeen || TERMINAL.has(job.status)) return; // result event already set status
    job.exitCode = code;
    job.signal = signal;
    job.endedAt = Date.now();
    const next = job.status === 'killed' ? 'killed' : signal ? 'killed' : code === 0 ? 'exited' : 'failed';
    emit(job, { seq: job.seq++, stream: 'system', data: `[${next}] code=${code} signal=${signal || '-'}`, t: Date.now() });
    setStatus(job, next);
  });

  persistence.enforceRetention();
  return job;
}

// Send a follow-up user turn to a running agent job.
function sendTurn(id, text) {
  const job = jobs.get(id);
  if (!job || job.type !== 'agent' || !job.child || job.status !== 'running') return false;
  try {
    job.child.stdin.write(agent.userTurnLine(text));
    return true;
  } catch (_) {
    return false;
  }
}

// Answer a pending permission/control request for an agent job.
function decide(id, requestId, allow, message) {
  const job = jobs.get(id);
  if (!job || job.type !== 'agent' || !job.child || job.status !== 'running') return false;
  try {
    job.child.stdin.write(agent.decisionLine(requestId, allow, message));
    job.awaiting = null;
    emit(job, {
      seq: job.seq++,
      stream: 'system',
      data: `decision: ${allow ? 'allowed' : 'denied'} (${requestId})`,
      t: Date.now(),
    });
    return true;
  } catch (_) {
    return false;
  }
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
    type: job.type || 'process',
    label: job.label,
    command: job.command,
    cwd: job.cwd,
    sessionId: job.sessionId || null,
    status: job.status,
    pid: job.pid,
    exitCode: job.exitCode,
    signal: job.signal,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    awaiting: job.awaiting || null,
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
  setStatus(job, 'killed');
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
  persistence.removeJournal(id);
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
  configure,
  restore,
  onStatusChange,
  create,
  createAgent,
  get,
  list,
  detail,
  summary,
  sendInput,
  sendTurn,
  decide,
  kill,
  remove,
  addListener,
  removeListener,
  setStatus,
  emit,
  newId,
  _jobs: jobs,
  MAX_RECORDS,
};
