#!/usr/bin/env node
/**
 * Standalone Vietnam-IP Reverse Proxy Relay for GDT E-Invoice Portal
 * Target upstream (locked): https://hoadondientu.gdt.gov.vn/api
 * (TCT đã đóng cổng :30000 và chuyển toàn bộ API sang cổng 443 dưới prefix /api)
 *
 * Zero dependencies (requires Node.js >= 20).
 * Zero impact on ERP application code — connects via Supabase Edge Function Secrets:
 *   - GDT_PROXY_URL
 *   - GDT_PROXY_SECRET
 */

import http from 'node:http';
import crypto from 'node:crypto';

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 8787);
const PROXY_SECRET = (process.env.GDT_PROXY_SECRET || '').trim();
const UPSTREAM_BASE = 'https://hoadondientu.gdt.gov.vn/api';
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 20000);
const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

if (!PROXY_SECRET || PROXY_SECRET.length < 16) {
  console.error(
    '[gdt-vn-relay] ERROR: GDT_PROXY_SECRET env var is required (minimum 16 characters).'
  );
  process.exit(1);
}

const ALLOWED_PATHS = [
  '/captcha',
  '/security-taxpayer/authenticate',
  '/query/invoices/',
  '/sco-query/invoices/',
];

const ALLOWED_METHODS = new Set(['GET', 'POST']);
const startedAt = Date.now();

function safeCompareSecret(provided, expected) {
  if (typeof provided !== 'string' || !provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isAllowedPath(pathname) {
  if (!pathname || !pathname.startsWith('/') || pathname.includes('..') || pathname.includes('\\')) {
    return false;
  }
  return ALLOWED_PATHS.some((prefix) =>
    prefix.endsWith('/') ? pathname.startsWith(prefix) : pathname === prefix
  );
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readRequestBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      throw new Error('PAYLOAD_TOO_LARGE');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const server = http.createServer(async (req, res) => {
  const t0 = Date.now();
  const method = (req.method || 'GET').toUpperCase();

  let parsedUrl;
  try {
    parsedUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Invalid request URL' });
  }

  const pathname = parsedUrl.pathname;

  // Healthcheck (không lộ secret)
  if (method === 'GET' && pathname === '/health') {
    return sendJson(res, 200, {
      ok: true,
      service: 'gdt-vn-relay',
      upstream: UPSTREAM_BASE,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
    });
  }

  // Xác thực X-Proxy-Secret bắt buộc
  const providedSecret = String(req.headers['x-proxy-secret'] || '').trim();
  if (!safeCompareSecret(providedSecret, PROXY_SECRET)) {
    console.warn(`[${new Date().toISOString()}] UNAUTHORIZED ${method} ${pathname}`);
    return sendJson(res, 401, { ok: false, error: 'Unauthorized relay request' });
  }

  if (!ALLOWED_METHODS.has(method)) {
    return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  }

  if (!isAllowedPath(pathname)) {
    console.warn(`[${new Date().toISOString()}] BLOCKED_PATH ${method} ${pathname}`);
    return sendJson(res, 403, { ok: false, error: 'Path is not in GDT allowlist' });
  }

  let bodyBuf;
  if (method === 'POST') {
    try {
      bodyBuf = await readRequestBody(req);
    } catch (err) {
      if (err && err.message === 'PAYLOAD_TOO_LARGE') {
        return sendJson(res, 413, { ok: false, error: 'Payload too large' });
      }
      return sendJson(res, 400, { ok: false, error: 'Failed to read request body' });
    }
  }

  const upstreamUrl = `${UPSTREAM_BASE}${pathname}${parsedUrl.search}`;
  const upstreamHeaders = {
    Accept: String(req.headers['accept'] || 'application/json, text/plain, */*'),
    'User-Agent':
      String(req.headers['user-agent'] || '') ||
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    Origin: 'https://hoadondientu.gdt.gov.vn',
    Referer: 'https://hoadondientu.gdt.gov.vn/',
  };

  if (req.headers['content-type']) {
    upstreamHeaders['Content-Type'] = String(req.headers['content-type']);
  }
  if (req.headers['authorization']) {
    upstreamHeaders['Authorization'] = String(req.headers['authorization']);
  }

  try {
    const upstreamRes = await fetch(upstreamUrl, {
      method,
      headers: upstreamHeaders,
      body: method === 'POST' && bodyBuf && bodyBuf.length > 0 ? bodyBuf : undefined,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });

    const responseBuf = Buffer.from(await upstreamRes.arrayBuffer());
    const outHeaders = {
      'Cache-Control': 'no-store',
    };
    const ct = upstreamRes.headers.get('content-type');
    if (ct) outHeaders['Content-Type'] = ct;
    const cd = upstreamRes.headers.get('content-disposition');
    if (cd) outHeaders['Content-Disposition'] = cd;

    res.writeHead(upstreamRes.status, outHeaders);
    res.end(responseBuf);

    const ms = Date.now() - t0;
    console.log(
      `[${new Date().toISOString()}] ${method} ${pathname} -> ${upstreamRes.status} (${responseBuf.length} bytes, ${ms}ms)`
    );
  } catch (err) {
    const ms = Date.now() - t0;
    const isTimeout = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    console.error(
      `[${new Date().toISOString()}] UPSTREAM_ERROR ${method} ${pathname} (${ms}ms): ${err?.message || err}`
    );
    return sendJson(res, isTimeout ? 504 : 502, {
      ok: false,
      error: isTimeout
        ? 'Upstream GDT timeout'
        : `Upstream GDT unreachable: ${err?.message || 'network error'}`,
    });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[gdt-vn-relay] Listening on http://${HOST}:${PORT}`);
  console.log(`[gdt-vn-relay] Locked upstream: ${UPSTREAM_BASE}`);
  console.log(`[gdt-vn-relay] Auth: X-Proxy-Secret required (secret length=${PROXY_SECRET.length})`);
});
