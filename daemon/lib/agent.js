'use strict';

// Pure helpers for the Claude Code stream-json control surface (see docs/AGENT-PROTOCOL.md).
// No process/job state here — jobs.js owns the child and buffer; this module only builds
// argv, parses NDJSON event lines into structured records, and formats stdin messages.

const DEFAULT_PERMISSION_MODE = 'acceptEdits';
const VALID_MODES = new Set(['default', 'acceptEdits', 'plan', 'bypassPermissions']);

/**
 * Build the claude argv for a headless streaming agent session.
 * Free-text (the prompt) is NOT passed here — it goes over stdin to avoid all shell
 * quoting issues. Only safe flag tokens appear in argv.
 */
function buildArgs(opts = {}) {
  const args = ['-p', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose'];
  const mode = VALID_MODES.has(opts.permissionMode) ? opts.permissionMode : DEFAULT_PERMISSION_MODE;
  args.push('--permission-mode', mode);
  if (opts.model) args.push('--model', String(opts.model));
  if (opts.resume) args.push('--resume', String(opts.resume));
  if (Array.isArray(opts.allowedTools) && opts.allowedTools.length) {
    args.push('--allowedTools', ...opts.allowedTools.map(String));
  }
  if (Array.isArray(opts.addDirs)) {
    for (const d of opts.addDirs) args.push('--add-dir', String(d));
  }
  if (opts.maxTurns) args.push('--max-turns', String(opts.maxTurns));
  return args;
}

// A user turn written to the agent's stdin.
function userTurnLine(text) {
  return JSON.stringify({
    type: 'user',
    message: { role: 'user', content: [{ type: 'text', text: String(text == null ? '' : text) }] },
  }) + '\n';
}

// A control response (permission decision) written to the agent's stdin.
function decisionLine(requestId, allow, message) {
  const response = allow
    ? { behavior: 'allow' }
    : { behavior: 'deny', message: message || 'denied from beacon' };
  return JSON.stringify({
    type: 'control_response',
    response: { subtype: 'success', request_id: requestId, response },
  }) + '\n';
}

function textFromContent(content) {
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b && b.type === 'text').map((b) => b.text).join('');
}

function toolUsesFromContent(content) {
  if (!Array.isArray(content)) return [];
  return content
    .filter((b) => b && b.type === 'tool_use')
    .map((b) => ({ id: b.id, name: b.name, input: b.input }));
}

function toolResultsFromContent(content) {
  if (!Array.isArray(content)) return [];
  return content
    .filter((b) => b && b.type === 'tool_result')
    .map((b) => ({ toolUseId: b.tool_use_id, content: b.content, isError: Boolean(b.is_error) }));
}

/**
 * Parse one stdout line into a structured record. Returns:
 *   { kind, data, sessionId?, awaiting?, terminal?, isError? }
 * Non-JSON lines become raw stdout records so nothing is ever lost.
 */
function parseLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let obj;
  try {
    obj = JSON.parse(trimmed);
  } catch (_) {
    return { kind: 'raw', data: { text: line } };
  }

  switch (obj.type) {
    case 'system': {
      if (obj.subtype === 'init') {
        return {
          kind: 'system',
          sessionId: obj.session_id || null,
          data: { sub: 'init', model: obj.model, tools: obj.tools, cwd: obj.cwd, permissionMode: obj.permissionMode },
        };
      }
      return { kind: 'system', data: { sub: obj.subtype, hook: obj.hook_name, exitCode: obj.exit_code } };
    }
    case 'assistant': {
      const content = obj.message && obj.message.content;
      return {
        kind: 'assistant',
        sessionId: obj.session_id || null,
        data: { text: textFromContent(content), toolUses: toolUsesFromContent(content) },
      };
    }
    case 'user': {
      const content = obj.message && obj.message.content;
      return { kind: 'tool_result', sessionId: obj.session_id || null, data: { results: toolResultsFromContent(content) } };
    }
    case 'result': {
      const isError = Boolean(obj.is_error) || (obj.subtype && obj.subtype !== 'success');
      return {
        kind: 'result',
        sessionId: obj.session_id || null,
        terminal: true,
        isError,
        data: { subtype: obj.subtype, result: obj.result, numTurns: obj.num_turns, costUsd: obj.total_cost_usd },
      };
    }
    case 'control_request': {
      const r = obj.request || {};
      const summary = r.tool_name
        ? `Allow ${r.tool_name}?`
        : 'Agent is awaiting a decision.';
      return {
        kind: 'control',
        awaiting: { requestId: obj.request_id, tool: r.tool_name || null, input: r.input || null, summary },
        data: { requestId: obj.request_id, tool: r.tool_name || null, input: r.input || null },
      };
    }
    default:
      return { kind: 'event', data: obj };
  }
}

module.exports = {
  buildArgs,
  userTurnLine,
  decisionLine,
  parseLine,
  DEFAULT_PERMISSION_MODE,
  VALID_MODES,
};
