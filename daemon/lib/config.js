'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const CONFIG_PATH =
  process.env.BEACON_CONFIG || path.join(__dirname, '..', '..', 'config.json');

/**
 * Best-effort detection of this host's Tailscale IPv4 (100.64.0.0/10, the CGNAT
 * range Tailscale uses). Lets the daemon bind to the tailnet by default instead
 * of exposing itself on the LAN.
 */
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

function readFileConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    }
  } catch (err) {
    console.error(`[beacon] failed to read ${CONFIG_PATH}: ${err.message}`);
  }
  return {};
}

function loadConfig() {
  const file = readFileConfig();
  const host =
    process.env.BEACON_HOST ||
    file.host ||
    detectTailscaleIp() ||
    '127.0.0.1';

  return {
    token: process.env.BEACON_TOKEN || file.token || '',
    host,
    port: Number(process.env.BEACON_PORT || file.port || 8765),
    defaultCwd: file.defaultCwd || process.cwd(),
    presets: Array.isArray(file.presets) ? file.presets : [],
    dataDir:
      process.env.BEACON_DATA_DIR || file.dataDir || path.join(__dirname, '..', '..', 'data'),
    retain: Number(process.env.BEACON_RETAIN || file.retain || 200),
    capacity: Number(process.env.BEACON_CAPACITY || file.capacity || 2),
    notify: file.notify || null,
    agentCommand: process.env.BEACON_AGENT_CMD || file.agentCommand || null,
    defaultPermissionMode: file.defaultPermissionMode || null,
    configPath: CONFIG_PATH,
  };
}

module.exports = { loadConfig, detectTailscaleIp, CONFIG_PATH };
