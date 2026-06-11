'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const { loadConfig } = require('./lib/config');
const { checkAuth } = require('./lib/auth');
const jobs = require('./lib/jobs');
const notify = require('./lib/notify');
const presets = require('./lib/presets');
const queue = require('./lib/queue');

const VERSION = require('../package.json').version;
const PUBLIC_DIR = path.join(__dirname, 'public');
const config = loadConfig();

// Persistence: configure the journal dir, then rehydrate any jobs from a prior run.
jobs.configure({ dataDir: config.dataDir, retain: config.retain, agentCommand: config.agentCommand });
const restored = jobs.restore();

// Push: notify the phone on terminal job status / agent awaiting input.
notify.configure(config.notify);

// Task queue: worktree-per-task + concurrency cap. Observes job status alongside push.
queue.configure({ dataDir: config.dataDir, capacity: config.capacity, jobs });
jobs.onStatusChange((job) => {
  notify.jobStatusChanged(job);
  queue.onJobStatus(job);
});

// Presets: server-side store, seeded once from config.presets.
presets.configure({ dataDir: config.dataDir, seed: config.presets });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1 << 20) { // 1 MB cap
        reject(new Error('payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        reject(new Error('invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath);
  if (rel === '/' || rel === '') rel = '/index.html';
  // prevent path traversal
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      // SPA fallback
      fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, html) => {
        if (e2) {
          res.writeHead(404);
          return res.end('not found');
        }
        res.writeHead(200, { 'Content-Type': MIME['.html'] });
        res.end(html);
      });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

function streamJob(req, res, id) {
  const job = jobs.get(id);
  if (!job) return sendJson(res, 404, { error: 'no such job' });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  // Replay buffered output so a (re)connecting client gets the full tail.
  for (const rec of job.buffer) {
    res.write(`data: ${JSON.stringify(rec)}\n\n`);
  }
  if (job.status !== 'running') {
    res.write(`event: end\ndata: ${JSON.stringify({ status: job.status })}\n\n`);
  }

  const listener = (rec) => {
    res.write(`data: ${JSON.stringify(rec)}\n\n`);
    if (rec.stream === 'system' && job.status !== 'running') {
      res.write(`event: end\ndata: ${JSON.stringify({ status: job.status })}\n\n`);
    }
  };
  jobs.addListener(id, listener);

  const keepAlive = setInterval(() => res.write(': ping\n\n'), 15000);
  req.on('close', () => {
    clearInterval(keepAlive);
    jobs.removeListener(id, listener);
  });
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ["api", "jobs", ":id", ...]
  const sub = parts[1];

  if (sub === 'health') {
    return sendJson(res, 200, {
      ok: true,
      host: config.host,
      version: VERSION,
      jobCount: jobs.list().length,
    });
  }

  if (sub === 'presets') {
    const pid = parts[2];
    if (!pid) {
      if (req.method === 'GET') {
        return sendJson(res, 200, { presets: presets.list(), defaultCwd: config.defaultCwd });
      }
      if (req.method === 'POST') {
        let body;
        try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: e.message }); }
        try { return sendJson(res, 201, presets.create(body)); }
        catch (e) { return sendJson(res, 400, { error: e.message }); }
      }
      return sendJson(res, 405, { error: 'method not allowed' });
    }
    if (req.method === 'PUT') {
      let body;
      try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      try {
        const updated = presets.update(pid, body);
        return updated ? sendJson(res, 200, updated) : sendJson(res, 404, { error: 'no such preset' });
      } catch (e) { return sendJson(res, 400, { error: e.message }); }
    }
    if (req.method === 'DELETE') {
      const ok = presets.remove(pid);
      return sendJson(res, ok ? 200 : 404, { ok });
    }
    return sendJson(res, 405, { error: 'method not allowed' });
  }

  if (sub === 'tasks') {
    const tid = parts[2];
    const taction = parts[3];
    if (!tid) {
      if (req.method === 'GET') return sendJson(res, 200, { tasks: queue.list() });
      if (req.method === 'POST') {
        let body;
        try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: e.message }); }
        try {
          const t = await queue.enqueue({
            type: body.type,
            label: body.label,
            prompt: body.prompt,
            command: body.command,
            cwd: body.cwd || config.defaultCwd,
            useWorktree: Boolean(body.useWorktree),
            permissionMode: body.permissionMode,
          });
          return sendJson(res, 201, t);
        } catch (e) { return sendJson(res, 400, { error: e.message }); }
      }
      return sendJson(res, 405, { error: 'method not allowed' });
    }

    const task = queue.getRaw(tid);
    if (!task) return sendJson(res, 404, { error: 'no such task' });

    if (!taction) {
      if (req.method === 'GET') return sendJson(res, 200, queue.list().find((t) => t.id === tid));
      if (req.method === 'DELETE') {
        const ok = queue.remove(tid);
        return sendJson(res, ok ? 200 : 409, { ok });
      }
      return sendJson(res, 405, { error: 'method not allowed' });
    }

    if (taction === 'diff' && req.method === 'GET') {
      try {
        const d = await queue.diff(tid);
        return d ? sendJson(res, 200, d) : sendJson(res, 409, { error: 'no worktree for task' });
      } catch (e) { return sendJson(res, 500, { error: e.message }); }
    }
    if (taction === 'commit' && req.method === 'POST') {
      let body;
      try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      try {
        const ok = await queue.commit(tid, body.message);
        return sendJson(res, ok ? 200 : 409, { ok });
      } catch (e) { return sendJson(res, 500, { error: e.message }); }
    }
    if (taction === 'merge' && req.method === 'POST') {
      try {
        const ok = await queue.merge(tid);
        return sendJson(res, ok ? 200 : 409, { ok });
      } catch (e) { return sendJson(res, 500, { error: e.message }); }
    }
    if (taction === 'discard' && req.method === 'POST') {
      try {
        const ok = await queue.discard(tid);
        return sendJson(res, ok ? 200 : 409, { ok });
      } catch (e) { return sendJson(res, 500, { error: e.message }); }
    }
    return sendJson(res, 404, { error: 'unknown route' });
  }

  if (sub === 'jobs') {
    const id = parts[2];
    // /api/jobs
    if (!id) {
      if (req.method === 'GET') return sendJson(res, 200, { jobs: jobs.list() });
      if (req.method === 'POST') {
        let body;
        try {
          body = await readBody(req);
        } catch (e) {
          return sendJson(res, 400, { error: e.message });
        }
        try {
          const job =
            body.type === 'agent'
              ? jobs.createAgent({
                  prompt: body.prompt || body.command,
                  cwd: body.cwd || config.defaultCwd,
                  label: body.label,
                  permissionMode: body.permissionMode || config.defaultPermissionMode || undefined,
                  model: body.model,
                  resume: body.resume,
                  allowedTools: body.allowedTools,
                  maxTurns: body.maxTurns,
                })
              : jobs.create({
                  command: body.command,
                  cwd: body.cwd || config.defaultCwd,
                  label: body.label,
                });
          return sendJson(res, 201, jobs.summary(job));
        } catch (e) {
          return sendJson(res, 400, { error: e.message });
        }
      }
      return sendJson(res, 405, { error: 'method not allowed' });
    }

    const action = parts[3];
    const job = jobs.get(id);
    if (!job && action !== undefined) return sendJson(res, 404, { error: 'no such job' });

    // /api/jobs/:id/stream
    if (action === 'stream') return streamJob(req, res, id);

    // /api/jobs/:id/input  (agent jobs: a user turn; process jobs: raw stdin)
    if (action === 'input' && req.method === 'POST') {
      let body;
      try {
        body = await readBody(req);
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
      const text = body.data == null ? '' : String(body.data);
      const ok = job.type === 'agent' ? jobs.sendTurn(id, text) : jobs.sendInput(id, text);
      return sendJson(res, ok ? 200 : 409, { ok });
    }

    // /api/jobs/:id/decision  (agent permission: { requestId, allow, message? })
    if (action === 'decision' && req.method === 'POST') {
      let body;
      try {
        body = await readBody(req);
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
      const ok = jobs.decide(id, body.requestId, Boolean(body.allow), body.message);
      return sendJson(res, ok ? 200 : 409, { ok });
    }

    // /api/jobs/:id/kill
    if (action === 'kill' && req.method === 'POST') {
      const ok = jobs.kill(id);
      return sendJson(res, ok ? 200 : 409, { ok });
    }

    // /api/jobs/:id
    if (!action) {
      if (req.method === 'GET') {
        if (!job) return sendJson(res, 404, { error: 'no such job' });
        return sendJson(res, 200, jobs.detail(job));
      }
      if (req.method === 'DELETE') {
        const ok = jobs.remove(id);
        return sendJson(res, ok ? 200 : 409, { ok });
      }
    }

    return sendJson(res, 404, { error: 'unknown route' });
  }

  return sendJson(res, 404, { error: 'unknown route' });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || config.host}`);

  if (url.pathname.startsWith('/api/')) {
    if (!checkAuth(req, url, config.token)) {
      return sendJson(res, 401, { error: 'unauthorized' });
    }
    handleApi(req, res, url).catch((e) => {
      console.error('[beacon] handler error:', e);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
    });
    return;
  }

  // static PWA (no auth — it's just the shell; the API behind it is protected)
  serveStatic(req, res, url.pathname);
});

server.listen(config.port, config.host, () => {
  console.log(`\n  beacon v${VERSION}`);
  console.log(`  listening on http://${config.host}:${config.port}`);
  if (!config.token) {
    console.log('  ⚠  NO TOKEN SET — the API is OPEN. Run scripts/gen-token.js.');
  } else {
    console.log(`  token: ${config.token.slice(0, 4)}…${config.token.slice(-4)} (from ${config.configPath})`);
  }
  if (restored) console.log(`  restored ${restored} job(s) from ${config.dataDir}`);
  console.log('  open the URL above on a device joined to your tailnet.\n');
});

process.on('SIGINT', () => {
  console.log('\n[beacon] shutting down');
  for (const j of jobs.list()) {
    if (j.status === 'running') jobs.kill(j.id);
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
});
