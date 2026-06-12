'use strict';

// ---- tiny helpers -----------------------------------------------------------
const $ = (id) => document.getElementById(id);
const show = (id) => {
  for (const s of document.querySelectorAll('.screen')) s.classList.add('hidden');
  $(id).classList.remove('hidden');
};

function rid() { return Math.random().toString(36).slice(2, 9); }

// Multi-host registry: a list of { id, name, base, token } plus the active id and an
// aggregate toggle. Legacy single-host creds are migrated on first load.
const store = {
  get hosts() { try { return JSON.parse(localStorage.getItem('beacon.hosts') || '[]'); } catch (_) { return []; } },
  set hosts(v) { localStorage.setItem('beacon.hosts', JSON.stringify(v)); },
  get activeId() { return localStorage.getItem('beacon.activeId') || ''; },
  set activeId(v) { localStorage.setItem('beacon.activeId', v); },
  get active() { const h = this.hosts; return h.find((x) => x.id === this.activeId) || h[0] || null; },
  get base() { return this.active ? this.active.base : ''; },
  get token() { return this.active ? this.active.token : ''; },
  get aggregate() { return localStorage.getItem('beacon.aggregate') === '1'; },
  set aggregate(v) { localStorage.setItem('beacon.aggregate', v ? '1' : '0'); },
  upsert(host) {
    const hosts = this.hosts;
    const i = hosts.findIndex((h) => h.base === host.base);
    let id;
    if (i >= 0) { id = hosts[i].id; hosts[i] = { ...hosts[i], ...host, id }; }
    else { id = rid(); hosts.push({ id, ...host }); }
    this.hosts = hosts;
    return id;
  },
  removeHost(id) {
    this.hosts = this.hosts.filter((h) => h.id !== id);
    if (this.activeId === id) this.activeId = (this.hosts[0] && this.hosts[0].id) || '';
  },
  migrate() {
    const oldBase = localStorage.getItem('beacon.base');
    if (oldBase && !this.hosts.length) {
      this.activeId = this.upsert({ name: 'default', base: oldBase, token: localStorage.getItem('beacon.token') || '' });
    }
    localStorage.removeItem('beacon.base');
    localStorage.removeItem('beacon.token');
  },
  clearAll() {
    localStorage.removeItem('beacon.hosts');
    localStorage.removeItem('beacon.activeId');
    localStorage.removeItem('beacon.aggregate');
  },
};

async function apiFor(host, path, opts = {}) {
  const res = await fetch(host.base + path, {
    ...opts,
    headers: {
      'Authorization': 'Bearer ' + host.token,
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(opts.headers || {}),
    },
  });
  if (res.status === 401) throw new Error('unauthorized — check token');
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).error || msg; } catch (_) {}
    throw new Error(msg);
  }
  return res.status === 204 ? null : res.json();
}

async function api(path, opts = {}) {
  const a = store.active;
  if (!a) throw new Error('no active host');
  return apiFor(a, path, opts);
}

const fmtTime = (t) => new Date(t).toLocaleTimeString();
const fmtAgo = (t) => {
  if (!t) return '';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return s + 's ago';
  if (s < 3600) return Math.round(s / 60) + 'm ago';
  return Math.round(s / 3600) + 'h ago';
};

// ---- connect ----------------------------------------------------------------
async function connect() {
  const base = $('baseUrl').value.trim().replace(/\/$/, '');
  const token = $('token').value.trim();
  const name = $('hostName').value.trim();
  $('setupErr').textContent = '';
  if (!base) { $('setupErr').textContent = 'Base URL required'; return; }
  store.activeId = store.upsert({ name: name || base, base, token });
  try {
    const h = await api('/api/health');
    setHostBadge(h);
    show('list');
    await loadPresets();
    await refresh();
    startListPolling();
  } catch (e) {
    $('setupErr').textContent = e.message;
  }
}

function setHostBadge(h) {
  const a = store.active;
  $('hostBadge').textContent = (a && a.name ? a.name : h.host) + ' · v' + h.version;
}

async function loadPresets() {
  try {
    const { presets } = await api('/api/presets');
    const sel = $('presets');
    sel.length = 1;
    for (const p of presets || []) {
      const o = document.createElement('option');
      o.value = JSON.stringify(p);
      o.textContent = p.label || p.command;
      sel.appendChild(o);
    }
  } catch (_) {}
}

// ---- job list ---------------------------------------------------------------
let listTimer = null;

async function refresh() {
  if (store.aggregate && store.hosts.length > 1) return refreshAggregated();
  let data;
  try { data = await api('/api/jobs'); } catch (e) { return; }
  renderJobs(data.jobs.map((j) => ({ ...j, _hostId: store.activeId })), false);
}

// Fan out to every host and merge their job lists (best-effort; unreachable hosts skipped).
async function refreshAggregated() {
  const results = await Promise.all(store.hosts.map(async (h) => {
    try {
      const d = await apiFor(h, '/api/jobs');
      return d.jobs.map((j) => ({ ...j, _hostId: h.id, _hostName: h.name }));
    } catch (_) { return []; }
  }));
  renderJobs([].concat(...results), true);
}

function renderJobs(jobs, showHost) {
  const ul = $('jobs');
  ul.innerHTML = '';
  const sorted = jobs.sort((a, b) => b.startedAt - a.startedAt);
  if (!sorted.length) {
    ul.innerHTML = '<li class="muted" style="cursor:default">No jobs yet.</li>';
    return;
  }
  for (const j of sorted) {
    const li = document.createElement('li');
    const typeTag = j.type === 'agent' ? '🤖 ' : '';
    li.innerHTML =
      `<div class="top"><span class="lbl"></span><span class="badge ${j.status}">${j.status}</span></div>` +
      `<div class="sub"></div>`;
    li.querySelector('.lbl').textContent = typeTag + j.label;
    const hostPrefix = showHost && j._hostName ? j._hostName + ' · ' : '';
    li.querySelector('.sub').textContent = `${hostPrefix}${j.cwd} · started ${fmtAgo(j.startedAt)}`;
    li.onclick = () => openJobOnHost(j._hostId, j.id);
    ul.appendChild(li);
  }
}

// Switch the active host if needed, then open the job there.
async function openJobOnHost(hostId, jobId) {
  if (hostId && hostId !== store.activeId) {
    store.activeId = hostId;
    try { setHostBadge(await api('/api/health')); } catch (_) {}
  }
  openJob(jobId);
}

function startListPolling() {
  stopPolling();
  listTimer = setInterval(refresh, 2500);
}
function stopPolling() {
  if (listTimer) clearInterval(listTimer);
  listTimer = null;
}

async function runJob() {
  const command = $('cmd').value.trim();
  const cwd = $('cwd').value.trim();
  if (!command) return;
  try {
    const job = await api('/api/jobs', {
      method: 'POST',
      body: JSON.stringify({ command, cwd: cwd || undefined }),
    });
    $('cmd').value = '';
    await refresh();
    openJob(job.id);
  } catch (e) {
    alert('Failed to start: ' + e.message);
  }
}

async function runAgent() {
  const prompt = $('cmd').value.trim();
  const cwd = $('cwd').value.trim();
  if (!prompt) return;
  try {
    const job = await api('/api/jobs', {
      method: 'POST',
      body: JSON.stringify({ type: 'agent', prompt, cwd: cwd || undefined }),
    });
    $('cmd').value = '';
    await refresh();
    openJob(job.id);
  } catch (e) { alert('Failed to start agent: ' + e.message); }
}

async function resumeAgent() {
  if (!currentSessionId) return;
  const prompt = window.prompt('Resume — your next message to the agent:');
  if (prompt == null || !prompt.trim()) return;
  try {
    const job = await api('/api/jobs', {
      method: 'POST',
      body: JSON.stringify({ type: 'agent', prompt: prompt.trim(), resume: currentSessionId, cwd: currentJobCwd || undefined }),
    });
    await refresh();
    openJob(job.id);
  } catch (e) { alert('Resume failed: ' + e.message); }
}

// ---- job detail + live stream ----------------------------------------------
let es = null;
let currentJob = null;
let currentJobCwd = null;

function appendRec(rec) {
  const out = $('output');
  if (rec.stream === 'event') {
    appendEvent(rec, out);
  } else {
    const span = document.createElement('span');
    span.className = rec.stream;
    span.textContent = rec.data;
    out.appendChild(span);
  }
  // autoscroll if near bottom
  const nearBottom = out.scrollHeight - out.scrollTop - out.clientHeight < 60;
  if (nearBottom) out.scrollTop = out.scrollHeight;
}

// Render a structured agent event (kind-tagged) as a card.
function appendEvent(rec, out) {
  const d = rec.data || {};
  if (rec.kind === 'assistant') {
    if (d.text) {
      const el = document.createElement('div');
      el.className = 'ev ev-assistant';
      el.textContent = d.text;
      out.appendChild(el);
    }
    for (const t of d.toolUses || []) {
      const el = document.createElement('div');
      el.className = 'ev ev-tool';
      el.textContent = `🔧 ${t.name} ${shortInput(t.input)}`;
      out.appendChild(el);
    }
  } else if (rec.kind === 'tool_result') {
    const el = document.createElement('div');
    el.className = 'ev ev-toolresult';
    el.textContent = '↳ tool result';
    out.appendChild(el);
  } else if (rec.kind === 'control') {
    showDecision(d);
  } else if (rec.kind === 'result') {
    const el = document.createElement('div');
    el.className = 'ev ev-result';
    el.textContent = (d.result || '(done)') + (d.costUsd != null ? `  ·  $${d.costUsd}` : '');
    out.appendChild(el);
    hideDecision();
  } else if (rec.kind === 'system' && d.sub === 'init') {
    const el = document.createElement('div');
    el.className = 'ev ev-system';
    el.textContent = `● session started · ${d.model || ''}`;
    out.appendChild(el);
  }
}

function shortInput(input) {
  if (!input) return '';
  try {
    const s = typeof input === 'string' ? input : JSON.stringify(input);
    return s.length > 120 ? s.slice(0, 120) + '…' : s;
  } catch (_) { return ''; }
}

// ---- agent permission decisions --------------------------------------------
let pendingRequestId = null;

function showDecision(d) {
  pendingRequestId = d.requestId;
  const summary = d.tool ? `Allow ${d.tool}? ${shortInput(d.input)}` : 'Agent is awaiting a decision.';
  $('decisionSummary').textContent = summary;
  $('agentDecision').classList.remove('hidden');
}

function hideDecision() {
  pendingRequestId = null;
  $('agentDecision').classList.add('hidden');
}

async function decide(allow) {
  if (!currentJob || !pendingRequestId) return;
  try {
    await api('/api/jobs/' + currentJob + '/decision', {
      method: 'POST',
      body: JSON.stringify({ requestId: pendingRequestId, allow }),
    });
    hideDecision();
  } catch (e) { alert(e.message); }
}

let currentJobType = 'process';
let currentSessionId = null;

function setDetailStatus(status) {
  const b = $('detailStatus');
  b.textContent = status;
  b.className = 'badge ' + status;
  const running = status === 'running';
  $('killBtn').style.display = running ? '' : 'none';
  $('stdin').disabled = !running;
  // Resume is offered for finished agent sessions that captured a session id.
  const canResume = currentJobType === 'agent' && !running && !!currentSessionId;
  $('resumeBtn').style.display = canResume ? '' : 'none';
  if (!running) hideDecision();
}

async function openJob(id) {
  stopPolling();
  currentJob = id;
  if (es) { es.close(); es = null; }
  const out = $('output');
  out.innerHTML = '';
  show('detail');

  let job;
  try { job = await api('/api/jobs/' + id); } catch (e) { alert(e.message); return showList(); }
  currentJobType = job.type || 'process';
  currentSessionId = job.sessionId || null;
  currentJobCwd = job.cwd || null;
  hideDecision();
  $('detailLabel').textContent = job.label;
  $('meta').textContent = `${job.command}\n${job.cwd} · pid ${job.pid || '-'} · started ${fmtTime(job.startedAt)}`;
  $('stdin').placeholder = currentJobType === 'agent' ? 'reply to the agent + Enter' : 'send stdin + Enter';
  setDetailStatus(job.status);
  if (job.awaiting) showDecision(job.awaiting);

  // Stream (replays buffer from seq 0, then live). EventSource can't set headers,
  // so the token rides as a query param (daemon accepts ?token=).
  const url = `${store.base}/api/jobs/${id}/stream?token=${encodeURIComponent(store.token)}`;
  es = new EventSource(url);
  es.onmessage = (ev) => {
    try { appendRec(JSON.parse(ev.data)); } catch (_) {}
  };
  es.addEventListener('end', (ev) => {
    try { setDetailStatus(JSON.parse(ev.data).status); } catch (_) {}
    if (es) { es.close(); es = null; }
  });
  es.onerror = () => { /* EventSource auto-reconnects; ignore transient errors */ };
}

async function killJob() {
  if (!currentJob) return;
  if (!confirm('Kill this job?')) return;
  try { await api('/api/jobs/' + currentJob + '/kill', { method: 'POST' }); }
  catch (e) { alert(e.message); }
}

async function sendStdin() {
  const inp = $('stdin');
  const data = inp.value;
  if (!currentJob) return;
  try {
    await api('/api/jobs/' + currentJob + '/input', {
      method: 'POST',
      body: JSON.stringify({ data: data + '\n' }),
    });
    inp.value = '';
  } catch (e) { alert(e.message); }
}

function showList() {
  if (es) { es.close(); es = null; }
  currentJob = null;
  show('list');
  refresh();
  startListPolling();
}

// ---- presets manager --------------------------------------------------------
async function openPresets() {
  stopPolling();
  show('presets-screen');
  await renderPresetList();
}

async function renderPresetList() {
  let data;
  try { data = await api('/api/presets'); } catch (_) { return; }
  const ul = $('presetList');
  ul.innerHTML = '';
  if (!data.presets.length) {
    ul.innerHTML = '<li class="muted" style="cursor:default">No presets yet.</li>';
  }
  for (const p of data.presets) {
    const li = document.createElement('li');
    li.innerHTML =
      `<div class="top"><span class="lbl"></span><button class="danger">✕</button></div>` +
      `<div class="sub"></div>`;
    li.querySelector('.lbl').textContent = p.label;
    li.querySelector('.sub').textContent = p.command + (p.cwd ? ' · ' + p.cwd : '');
    li.querySelector('button').onclick = () => deletePreset(p.id);
    ul.appendChild(li);
  }
}

async function addPreset() {
  const label = $('pLabel').value.trim();
  const command = $('pCommand').value.trim();
  const cwd = $('pCwd').value.trim();
  $('presetErr').textContent = '';
  if (!command) { $('presetErr').textContent = 'Command required'; return; }
  try {
    await api('/api/presets', {
      method: 'POST',
      body: JSON.stringify({ label: label || undefined, command, cwd: cwd || undefined }),
    });
    $('pLabel').value = ''; $('pCommand').value = ''; $('pCwd').value = '';
    await renderPresetList();
    await loadPresets();
  } catch (e) { $('presetErr').textContent = e.message; }
}

async function deletePreset(id) {
  if (!confirm('Delete this preset?')) return;
  try {
    await api('/api/presets/' + id, { method: 'DELETE' });
    await renderPresetList();
    await loadPresets();
  } catch (e) { alert(e.message); }
}

function backFromPresets() {
  show('list');
  refresh();
  startListPolling();
}

// ---- tasks board ------------------------------------------------------------
async function openTasks() {
  stopPolling();
  show('tasks-screen');
  $('taskDiff').classList.add('hidden');
  await renderTasks();
}

async function renderTasks() {
  let data;
  try { data = await api('/api/tasks'); } catch (_) { return; }
  const ul = $('taskList');
  ul.innerHTML = '';
  const order = { running: 0, review: 1, queued: 2, interrupted: 3, failed: 4, done: 5, discarded: 6 };
  const sorted = data.tasks.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || b.createdAt - a.createdAt);
  if (!sorted.length) ul.innerHTML = '<li class="muted" style="cursor:default">No tasks yet.</li>';
  for (const t of sorted) {
    const li = document.createElement('li');
    li.style.cursor = 'default';
    li.innerHTML =
      `<div class="top"><span class="lbl"></span><span class="badge ${t.status}">${t.status}</span></div>` +
      `<div class="sub"></div><div class="row taskActions" style="margin-top:8px"></div>`;
    li.querySelector('.lbl').textContent = t.label;
    li.querySelector('.sub').textContent =
      `${t.type}${t.branch ? ' · ' + t.branch : ''}${t.error ? ' · ' + t.error : ''}`;
    const actions = li.querySelector('.taskActions');
    if (t.jobId) actions.appendChild(btn('Logs', 'ghost', () => openJob(t.jobId)));
    if (t.status === 'review') {
      actions.appendChild(btn('Diff', 'ghost', () => viewDiff(t.id)));
      actions.appendChild(btn('Merge', 'primary', () => taskAction(t.id, 'merge', 'Merge this branch into the repo?')));
      actions.appendChild(btn('Discard', 'danger', () => taskAction(t.id, 'discard', 'Discard this task and its worktree?')));
    }
    ul.appendChild(li);
  }
}

function btn(text, cls, onclick) {
  const b = document.createElement('button');
  b.className = cls;
  b.textContent = text;
  b.onclick = onclick;
  return b;
}

async function queueTask() {
  const label = $('tLabel').value.trim();
  const body = $('tBody').value.trim();
  const type = $('tType').value;
  const useWorktree = $('tWorktree').checked;
  $('taskErr').textContent = '';
  if (!body) { $('taskErr').textContent = (type === 'agent' ? 'Prompt' : 'Command') + ' required'; return; }
  const payload = { type, label: label || undefined, useWorktree };
  if (type === 'agent') payload.prompt = body; else payload.command = body;
  try {
    await api('/api/tasks', { method: 'POST', body: JSON.stringify(payload) });
    $('tLabel').value = ''; $('tBody').value = '';
    await renderTasks();
  } catch (e) { $('taskErr').textContent = e.message; }
}

async function viewDiff(id) {
  const pre = $('taskDiff');
  try {
    const d = await api('/api/tasks/' + id + '/diff');
    const head = d.untracked.length ? '# untracked: ' + d.untracked.join(', ') + '\n\n' : '';
    pre.textContent = head + (d.diff || '(no tracked changes)');
    pre.classList.remove('hidden');
    pre.scrollIntoView({ behavior: 'smooth' });
  } catch (e) { alert(e.message); }
}

async function taskAction(id, action, confirmMsg) {
  if (confirmMsg && !confirm(confirmMsg)) return;
  try {
    await api('/api/tasks/' + id + '/' + action, { method: 'POST' });
    $('taskDiff').classList.add('hidden');
    await renderTasks();
  } catch (e) { alert(e.message); }
}

function backFromTasks() {
  show('list');
  refresh();
  startListPolling();
}

// ---- hosts (fleet) ----------------------------------------------------------
function openHosts() {
  stopPolling();
  show('hosts-screen');
  $('aggregateChk').checked = store.aggregate;
  renderHosts();
}

function renderHosts() {
  const ul = $('hostList');
  ul.innerHTML = '';
  const hosts = store.hosts;
  if (!hosts.length) {
    ul.innerHTML = '<li class="muted" style="cursor:default">No hosts. Tap ＋ to add one.</li>';
  }
  for (const h of hosts) {
    const li = document.createElement('li');
    li.style.cursor = 'default';
    const activeTag = h.id === store.activeId ? '<span class="badge running">active</span>' : '<span class="badge"></span>';
    li.innerHTML =
      `<div class="top"><span class="lbl"></span>${activeTag}</div>` +
      `<div class="sub"></div><div class="row taskActions" style="margin-top:8px"></div>`;
    li.querySelector('.lbl').textContent = h.name || h.base;
    li.querySelector('.sub').textContent = h.base;
    const actions = li.querySelector('.taskActions');
    actions.appendChild(btn('Use', 'primary', () => useHost(h.id)));
    actions.appendChild(btn('Remove', 'danger', () => {
      if (confirm('Remove this host?')) { store.removeHost(h.id); renderHosts(); }
    }));
    ul.appendChild(li);
  }
}

async function useHost(id) {
  store.activeId = id;
  try {
    setHostBadge(await api('/api/health'));
    show('list');
    await loadPresets();
    await refresh();
    startListPolling();
  } catch (e) { alert('Cannot reach host: ' + e.message); }
}

function addHost() {
  $('hostName').value = '';
  $('baseUrl').value = '';
  $('token').value = '';
  show('setup');
}

function backFromHosts() {
  show('list');
  refresh();
  startListPolling();
}

// ---- wiring -----------------------------------------------------------------
$('connectBtn').onclick = connect;
$('runBtn').onclick = runJob;
$('refreshBtn').onclick = refresh;
$('backBtn').onclick = showList;
$('killBtn').onclick = killJob;
$('sendBtn').onclick = sendStdin;
$('settingsBtn').onclick = () => { stopPolling(); store.clearAll(); addHost(); };
$('hostsBtn').onclick = openHosts;
$('hostsBackBtn').onclick = backFromHosts;
$('addHostBtn').onclick = addHost;
$('aggregateChk').onchange = (e) => { store.aggregate = e.target.checked; };
$('managePresetsBtn').onclick = openPresets;
$('presetsBackBtn').onclick = backFromPresets;
$('addPresetBtn').onclick = addPreset;
$('agentBtn').onclick = runAgent;
$('resumeBtn').onclick = resumeAgent;
$('approveBtn').onclick = () => decide(true);
$('denyBtn').onclick = () => decide(false);
$('tasksBtn').onclick = openTasks;
$('tasksBackBtn').onclick = backFromTasks;
$('tasksRefreshBtn').onclick = renderTasks;
$('queueBtn').onclick = queueTask;

$('presets').onchange = (e) => {
  if (!e.target.value) return;
  try {
    const p = JSON.parse(e.target.value);
    $('cmd').value = p.command || '';
    $('cwd').value = p.cwd || '';
  } catch (_) {}
};

$('cmd').addEventListener('keydown', (e) => { if (e.key === 'Enter') runJob(); });
$('stdin').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendStdin(); });
$('token').addEventListener('keydown', (e) => { if (e.key === 'Enter') connect(); });

// auto-connect to the active host if we have one; otherwise show setup.
(function init() {
  store.migrate();
  const a = store.active;
  if (a) {
    $('hostName').value = a.name || '';
    $('baseUrl').value = a.base;
    $('token').value = a.token;
    connect();
  } else {
    // In a browser, prefill the daemon's own origin. Inside the native (Capacitor) shell
    // the origin is http://localhost, which is useless as a default — leave it blank so the
    // placeholder prompts for the Tailscale URL.
    const o = location.origin;
    $('baseUrl').value = /localhost|127\.0\.0\.1|capacitor/i.test(o) ? '' : o;
    show('setup');
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
})();
