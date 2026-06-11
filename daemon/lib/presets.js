'use strict';

// Server-side preset store. Persists quick-launch commands to <dataDir>/presets.json so the
// PWA can manage them (CRUD) instead of hand-editing config.json. Seeded once from
// config.presets on first run for a smooth migration.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let FILE = null;
/** @type {Array<{id:string,label:string,command:string,cwd?:string}>} */
let cache = [];

function configure({ dataDir, seed } = {}) {
  if (!dataDir) {
    FILE = null;
    cache = normalizeSeed(seed);
    return;
  }
  FILE = path.join(dataDir, 'presets.json');
  if (fs.existsSync(FILE)) {
    cache = readFile();
  } else {
    cache = normalizeSeed(seed);
    persist(); // migrate config-file presets into the store
  }
}

function normalizeSeed(seed) {
  if (!Array.isArray(seed)) return [];
  return seed
    .filter((p) => p && p.command)
    .map((p) => ({ id: newId(), label: p.label || p.command, command: p.command, cwd: p.cwd || '' }));
}

function newId() {
  return crypto.randomBytes(4).toString('hex');
}

function readFile() {
  try {
    const arr = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch (err) {
    console.error(`[beacon] presets: failed to read ${FILE}: ${err.message}`);
    return [];
  }
}

function persist() {
  if (!FILE) return;
  const tmp = `${FILE}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
  } catch (err) {
    console.error(`[beacon] presets: failed to write ${FILE}: ${err.message}`);
    try { fs.unlinkSync(tmp); } catch (_) { /* noop */ }
  }
}

function list() {
  return cache.slice();
}

function validate({ label, command, cwd }) {
  if (!command || typeof command !== 'string' || !command.trim()) {
    throw new Error('command is required');
  }
  return {
    label: (label && String(label).trim()) || command.trim(),
    command: command.trim(),
    cwd: cwd ? String(cwd).trim() : '',
  };
}

function create(input) {
  const v = validate(input);
  const preset = { id: newId(), ...v };
  cache.push(preset);
  persist();
  return preset;
}

function update(id, input) {
  const idx = cache.findIndex((p) => p.id === id);
  if (idx === -1) return null;
  const v = validate({ ...cache[idx], ...input });
  cache[idx] = { id, ...v };
  persist();
  return cache[idx];
}

function remove(id) {
  const idx = cache.findIndex((p) => p.id === id);
  if (idx === -1) return false;
  cache.splice(idx, 1);
  persist();
  return true;
}

module.exports = { configure, list, create, update, remove };
