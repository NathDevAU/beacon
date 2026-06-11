'use strict';

// Job persistence: one append-only JSONL journal per job under <dataDir>/jobs/<id>.jsonl.
//
// Line types:
//   {"t":"meta",   ...jobMeta}                         once, first line
//   {"t":"rec",    seq, stream, data, ts}              per output/event chunk
//   {"t":"status", status, exitCode, signal, endedAt}  on every status change
//
// On restore() the journals are replayed into in-memory job objects; any job whose
// last recorded status was "running" is marked "orphaned" (its process died with the
// previous daemon). Retention keeps the newest N journals and prunes the rest.

const fs = require('fs');
const path = require('path');

const DEFAULT_RETAIN = 200;

let JOBS_DIR = null;
let retain = DEFAULT_RETAIN;
/** @type {Map<string, fs.WriteStream>} */
const streams = new Map();

function configure({ dir, retain: r } = {}) {
  if (dir) {
    JOBS_DIR = path.join(dir, 'jobs');
    try {
      fs.mkdirSync(JOBS_DIR, { recursive: true });
    } catch (err) {
      console.error(`[beacon] persistence disabled — cannot create ${JOBS_DIR}: ${err.message}`);
      JOBS_DIR = null;
    }
  }
  if (Number.isFinite(r) && r > 0) retain = r;
}

function enabled() {
  return Boolean(JOBS_DIR);
}

function journalPath(id) {
  return path.join(JOBS_DIR, `${id}.jsonl`);
}

function streamFor(id) {
  if (!enabled()) return null;
  let s = streams.get(id);
  if (!s) {
    try {
      s = fs.createWriteStream(journalPath(id), { flags: 'a' });
      s.on('error', (err) => console.error(`[beacon] journal write error (${id}): ${err.message}`));
      streams.set(id, s);
    } catch (err) {
      console.error(`[beacon] cannot open journal for ${id}: ${err.message}`);
      return null;
    }
  }
  return s;
}

function writeLine(id, obj) {
  const s = streamFor(id);
  if (!s) return;
  try {
    s.write(JSON.stringify(obj) + '\n');
  } catch (err) {
    console.error(`[beacon] journal serialize error (${id}): ${err.message}`);
  }
}

// Serializable metadata for a job (everything except the live process/buffer/listeners).
function metaOf(job) {
  return {
    id: job.id,
    type: job.type || 'process',
    label: job.label,
    command: job.command,
    cwd: job.cwd,
    sessionId: job.sessionId || null,
    startedAt: job.startedAt,
  };
}

function recordMeta(job) {
  writeLine(job.id, { t: 'meta', ...metaOf(job) });
}

function recordRec(id, rec) {
  writeLine(id, { t: 'rec', seq: rec.seq, stream: rec.stream, data: rec.data, ts: rec.t });
}

function recordStatus(job) {
  writeLine(job.id, {
    t: 'status',
    status: job.status,
    exitCode: job.exitCode,
    signal: job.signal,
    endedAt: job.endedAt,
  });
}

// Persist an agent session id once it's discovered (for --resume after a restart).
function recordSession(job) {
  writeLine(job.id, { t: 'session', sessionId: job.sessionId });
}

function closeJob(id) {
  const s = streams.get(id);
  if (s) {
    try { s.end(); } catch (_) { /* noop */ }
    streams.delete(id);
  }
}

function removeJournal(id) {
  closeJob(id);
  if (!enabled()) return;
  try { fs.unlinkSync(journalPath(id)); } catch (_) { /* already gone */ }
}

// Read one journal file into a job object (or null if unreadable/empty).
function readJournal(file, maxRecords) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (_) {
    return null;
  }
  let meta = null;
  const buffer = [];
  let status = null;
  let seq = 0;
  for (const line of raw.split('\n')) {
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch (_) { continue; }
    if (obj.t === 'meta') {
      meta = obj;
    } else if (obj.t === 'rec') {
      buffer.push({ seq: obj.seq, stream: obj.stream, data: obj.data, t: obj.ts });
      if (buffer.length > maxRecords) buffer.shift();
      if (typeof obj.seq === 'number' && obj.seq >= seq) seq = obj.seq + 1;
    } else if (obj.t === 'status') {
      status = obj;
    } else if (obj.t === 'session' && obj.sessionId) {
      meta = meta ? { ...meta, sessionId: obj.sessionId } : meta;
    }
  }
  if (!meta) return null;

  const finalStatus = status ? status.status : 'orphaned';
  return {
    id: meta.id,
    type: meta.type || 'process',
    label: meta.label,
    command: meta.command,
    cwd: meta.cwd,
    sessionId: meta.sessionId || null,
    // A job still "running" in its journal means the previous daemon died under it.
    status: finalStatus === 'running' ? 'orphaned' : finalStatus,
    pid: null,
    exitCode: status ? status.exitCode : null,
    signal: status ? status.signal : null,
    startedAt: meta.startedAt,
    endedAt: status ? status.endedAt : null,
    buffer,
    seq,
    listeners: new Set(),
    child: null,
    awaiting: null,
  };
}

// Restore all persisted jobs. Returns an array of job objects (newest first).
function restore(maxRecords) {
  if (!enabled()) return [];
  let files;
  try {
    files = fs.readdirSync(JOBS_DIR).filter((f) => f.endsWith('.jsonl'));
  } catch (_) {
    return [];
  }
  const out = [];
  for (const f of files) {
    const job = readJournal(path.join(JOBS_DIR, f), maxRecords);
    if (job) out.push(job);
  }
  out.sort((a, b) => b.startedAt - a.startedAt);
  return out;
}

// Keep the newest `retain` journals; delete the rest (never delete a still-open journal).
function enforceRetention() {
  if (!enabled()) return;
  let files;
  try {
    files = fs.readdirSync(JOBS_DIR).filter((f) => f.endsWith('.jsonl'));
  } catch (_) {
    return;
  }
  if (files.length <= retain) return;
  const withTime = files.map((f) => {
    let mtime = 0;
    try { mtime = fs.statSync(path.join(JOBS_DIR, f)).mtimeMs; } catch (_) { /* noop */ }
    return { f, mtime };
  });
  withTime.sort((a, b) => b.mtime - a.mtime);
  for (const { f } of withTime.slice(retain)) {
    const id = f.replace(/\.jsonl$/, '');
    if (streams.has(id)) continue; // still active
    try { fs.unlinkSync(path.join(JOBS_DIR, f)); } catch (_) { /* noop */ }
  }
}

module.exports = {
  configure,
  enabled,
  recordMeta,
  recordRec,
  recordStatus,
  recordSession,
  closeJob,
  removeJournal,
  restore,
  enforceRetention,
};
