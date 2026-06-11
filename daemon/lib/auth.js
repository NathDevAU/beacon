'use strict';

const crypto = require('crypto');

function safeEqual(a, b) {
  const ab = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

/**
 * Returns true if the request is authorized.
 * Accepts `Authorization: Bearer <token>` or a `?token=` query param (the latter
 * because EventSource/SSE cannot set custom headers).
 * If no token is configured, access is open (a warning is logged at startup).
 */
function checkAuth(req, url, token) {
  if (!token) return true;
  const header = req.headers['authorization'] || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (bearer && safeEqual(bearer, token)) return true;
  const q = url.searchParams.get('token');
  if (q && safeEqual(q, token)) return true;
  return false;
}

module.exports = { checkAuth, safeEqual };
