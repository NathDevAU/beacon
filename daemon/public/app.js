'use strict';

// ---- tiny helpers -----------------------------------------------------------
const $ = (id) => document.getElementById(id);
const show = (id) => {
  for (const s of document.querySelectorAll('.screen')) s.classList.add('hidden');
  $(id).classList.remove('hidden');
};

const store = {
  get base() { return localStorage.getItem('beacon.base') || ''; },
  set base(v) { localStorage.setItem('beacon.base', v); },
  get token() { return localStorage.getItem('beacon.token') || ''; },
  set token(v) { localStorage.setItem('beacon.token', v); },
  clear() { localStorage.removeItem('beacon.base'); localStorage.removeItem('beacon.token'); },
};

async function api(path, opts = {}) {
  const res = await fetch(store.base + path, {
    ...opts,
    headers: {
      'Authorization': 'Bearer ' + store.token,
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
  $('setupErr').textContent = '';
  if (!base) { $('setupErr').textContent = 'Base URL required'; return; }
  store.base = base;
  store.token = token;
  try {
    const h = await api('/api/health');
    $('hostBadge').textContent = h.host + ' · v' + h.version;
    show('list');
    await loadPresets();
    await refresh();
  } catch (e) {
    $('setupErr').textContent = e.message;
  }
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
  let data;
  try { data = await api('/api/jobs'); } catch (e) { return; }
  const ul = $('jobs');
  ul.innerHTML = '';
  const sorted = data.jobs.sort((a, b) => b.startedAt - a.startedAt);
  if (!sorted.length) {
    ul.innerHTML = '<li class="muted" style="cursor:default">No jobs yet.</li>';
  }
  for (const j of sorted) {
    const li = document.createElement('li');
    li.innerHTML =
      `<div class="top"><span class="lbl"></span><span class="badge ${j.status}">${j.status}</span></div>` +
      `<div class="sub"></div>`;
    li.querySelector('.lbl').textContent = j.label;
    li.querySelector('.sub').textContent =
      `${j.cwd} · started ${fmtAgo(j.startedAt)}`;
    li.onclick = () => openJob(j.id);
    ul.appendChild(li);
  }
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

// ---- job detail + live stream ----------------------------------------------
let es = null;
let currentJob = null;

function appendRec(rec) {
  const out = $('output');
  const span = document.createElement('span');
  span.className = rec.stream;
  span.textContent = rec.data;
  out.appendChild(span);
  // autoscroll if near bottom
  const nearBottom = out.scrollHeight - out.scrollTop - out.clientHeight < 60;
  if (nearBottom) out.scrollTop = out.scrollHeight;
}

function setDetailStatus(status) {
  const b = $('detailStatus');
  b.textContent = status;
  b.className = 'badge ' + status;
  $('killBtn').style.display = status === 'running' ? '' : 'none';
  $('stdin').disabled = status !== 'running';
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
  $('detailLabel').textContent = job.label;
  $('meta').textContent = `${job.command}\n${job.cwd} · pid ${job.pid || '-'} · started ${fmtTime(job.startedAt)}`;
  setDetailStatus(job.status);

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

// ---- wiring -----------------------------------------------------------------
$('connectBtn').onclick = connect;
$('runBtn').onclick = runJob;
$('refreshBtn').onclick = refresh;
$('backBtn').onclick = showList;
$('killBtn').onclick = killJob;
$('sendBtn').onclick = sendStdin;
$('settingsBtn').onclick = () => { stopPolling(); store.clear(); show('setup'); };
$('managePresetsBtn').onclick = openPresets;
$('presetsBackBtn').onclick = backFromPresets;
$('addPresetBtn').onclick = addPreset;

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

// auto-connect if we have stored creds; otherwise prefill base with current origin
(function init() {
  if (store.base && store.token) {
    $('baseUrl').value = store.base;
    $('token').value = store.token;
    connect();
    startListPolling();
  } else {
    $('baseUrl').value = location.origin;
    show('setup');
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
})();
