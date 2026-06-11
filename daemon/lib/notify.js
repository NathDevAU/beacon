'use strict';

// Push notifications via ntfy (https://ntfy.sh, self-hostable). Fire-and-forget HTTP POST
// to a topic URL — no SDK, no dependency. Configured from config.notify:
//
//   "notify": { "ntfy": "https://ntfy.sh/beacon-abc123" }
//   "notify": { "ntfy": { "url": "https://ntfy.sh/beacon-abc123", "token": "tk_..." } }
//
// Notifies on terminal job status (finished/failed/killed/error) and when an agent job is
// awaiting input/permission. 'running' transitions are intentionally silent.

const http = require('http');
const https = require('https');
const { URL } = require('url');

let topicUrl = null;
let authToken = null;

function configure(notifyCfg) {
  topicUrl = null;
  authToken = null;
  if (!notifyCfg || !notifyCfg.ntfy) return;
  const ntfy = notifyCfg.ntfy;
  if (typeof ntfy === 'string') {
    topicUrl = ntfy;
  } else if (typeof ntfy === 'object' && ntfy.url) {
    topicUrl = ntfy.url;
    authToken = ntfy.token || null;
  }
}

function enabled() {
  return Boolean(topicUrl);
}

/**
 * Send a notification. Title/message/tags/priority map to ntfy headers.
 * @param {{title:string, message:string, tags?:string, priority?:number, click?:string}} n
 */
function send({ title, message, tags, priority, click }) {
  if (!enabled()) return;
  let url;
  try {
    url = new URL(topicUrl);
  } catch (err) {
    console.error(`[beacon] notify: bad ntfy url: ${err.message}`);
    return;
  }
  const body = Buffer.from(message || '', 'utf8');
  const headers = { 'Content-Length': body.length };
  if (title) headers['X-Title'] = sanitizeHeader(title);
  if (tags) headers['X-Tags'] = tags;
  if (priority) headers['X-Priority'] = String(priority);
  if (click) headers['X-Click'] = click;
  if (authToken) headers['Authorization'] = `Bearer ${authToken}`;

  const lib = url.protocol === 'https:' ? https : http;
  try {
    const req = lib.request(
      { method: 'POST', hostname: url.hostname, port: url.port || undefined, path: url.pathname + url.search, headers },
      (res) => {
        res.resume(); // drain
        if (res.statusCode >= 400) {
          console.error(`[beacon] notify: ntfy responded ${res.statusCode}`);
        }
      }
    );
    req.on('error', (err) => console.error(`[beacon] notify failed: ${err.message}`));
    req.end(body);
  } catch (err) {
    console.error(`[beacon] notify threw: ${err.message}`);
  }
}

// ntfy headers are single-line; strip CR/LF to prevent header injection from labels.
function sanitizeHeader(v) {
  return String(v).replace(/[\r\n]+/g, ' ').slice(0, 200);
}

const TERMINAL_TAGS = {
  exited: 'white_check_mark',
  failed: 'x',
  killed: 'warning',
  error: 'rotating_light',
  orphaned: 'ghost',
};

// Called from jobs.onStatusChange. Decides whether the transition is notify-worthy.
function jobStatusChanged(job) {
  if (!enabled()) return;
  if (job.awaiting) {
    send({
      title: `beacon: ${job.label} needs you`,
      message: job.awaiting.summary || 'Agent is awaiting input/permission.',
      tags: 'bell',
      priority: 4,
    });
    return;
  }
  const tag = TERMINAL_TAGS[job.status];
  if (!tag) return; // not a terminal status we report
  const dur = job.endedAt && job.startedAt ? Math.round((job.endedAt - job.startedAt) / 1000) : null;
  const parts = [job.status];
  if (job.exitCode != null) parts.push(`code=${job.exitCode}`);
  if (dur != null) parts.push(`${dur}s`);
  send({
    title: `beacon: ${job.label}`,
    message: parts.join(' · '),
    tags: tag,
    priority: job.status === 'exited' ? 3 : 4,
  });
}

module.exports = { configure, enabled, send, jobStatusChanged };
