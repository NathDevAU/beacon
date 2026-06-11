'use strict';

// Generates a random token and writes/updates config.json next to the repo root.
// Existing config values are preserved; only `token` is (re)set.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const EXAMPLE_PATH = path.join(ROOT, 'config.example.json');

function detectTailscaleIp() {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const addr of ifaces[name] || []) {
      if (addr.family === 'IPv4' && !addr.internal && addr.address.startsWith('100.')) {
        return addr.address;
      }
    }
  }
  return null;
}

let cfg = {};
if (fs.existsSync(CONFIG_PATH)) {
  cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
} else if (fs.existsSync(EXAMPLE_PATH)) {
  cfg = JSON.parse(fs.readFileSync(EXAMPLE_PATH, 'utf8'));
  delete cfg.presets; // start clean; user can re-add
}

cfg.token = crypto.randomBytes(24).toString('base64url');
if (!cfg.host || cfg.host === '100.95.159.103') {
  cfg.host = detectTailscaleIp() || cfg.host || '127.0.0.1';
}
cfg.port = cfg.port || 8765;

fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + '\n');

console.log(`\n  wrote ${CONFIG_PATH}`);
console.log(`  token: ${cfg.token}`);
console.log(`  bind:  http://${cfg.host}:${cfg.port}`);
console.log('\n  Start the daemon:  node daemon/server.js');
console.log('  Then open the URL above on a tailnet device and paste the token.\n');
