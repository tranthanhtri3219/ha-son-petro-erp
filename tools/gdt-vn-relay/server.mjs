#!/usr/bin/env node
/**
 * Standalone Vietnam-IP Reverse Proxy Relay for GDT E-Invoice Portal
 * Target upstream (locked): https://hoadondientu.gdt.gov.vn/api
 * (TCT đã đóng cổng :30000 và chuyển toàn bộ API sang cổng 443 dưới prefix /api)
 *
 * Nâng cấp theo chuẩn QuanLyHoaDon 1.7.0 (đối chiếu từ bbpos-tax-portal):
 * - Chuyển tiếp đầy đủ header bắt buộc của CQT: End-Point, request-id, Accept-Language, Origin, Referer, ckey, cvalue
 * - Giữ nguyên Cookie Jar xuyên suốt phiên qua X-GDT-Cookie <-> X-GDT-Set-Cookie (không bị Cloudflare/Nginx nuốt)
 * - Tự giãn cách tối thiểu 1000ms giữa các request lên CQT để tránh WAF/tường lửa khóa IP
 * - Endpoint chẩn đoán GET /health/gdt (có X-Proxy-Secret) để kiểm nhanh IP VN có chạm CQT thông suốt hay bị WAF chặn
 *
 * Zero dependencies (requires Node.js >= 20).
 * Connects via Supabase Edge Function Secrets:
 *   - GDT_PROXY_URL
 *   - GDT_PROXY_SECRET
 */

import http from 'node:http';
import crypto from 'node:crypto';

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 8787);
const PROXY_SECRET = (process.env.GDT_PROXY_SECRET || '').trim();
const UPSTREAM_BASE = 'https://hoadondientu.gdt.gov.vn/api';
const UPSTREAM_ORIGIN = 'https://hoadondientu.gdt.gov.vn';
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 25000);
const MIN_INTERVAL_MS = Math.max(0, Number(process.env.GDT_MIN_INTERVAL_MS ?? 1000));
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

let lastUpstreamAt = 0;
let paceChain = Promise.resolve();

function waitPaceSlot() {
  if (MIN_INTERVAL_MS <= 0) return Promise.resolve();
  const next = paceChain.then(async () => {
    const gap = MIN_INTERVAL_MS - (Date.now() - lastUpstreamAt);
    if (gap > 0) {
      await new Promise((resolve) => setTimeout(resolve, gap));
    }
    lastUpstreamAt = Date.now();
  });
  paceChain = next.catch(() => {});
  return next;
}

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

function extractSetCookies(headers) {
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

function buildGdtHeaders(req) {
  const upstreamHeaders = {
    Accept: String(req.headers['accept'] || 'application/json, text/plain, */*'),
    'Accept-Language': String(req.headers['accept-language'] || 'vi'),
    Origin: UPSTREAM_ORIGIN,
    Referer: `${UPSTREAM_ORIGIN}/`,
    'End-Point': String(req.headers['end-point'] || '/tra-cuu/tra-cuu-hoa-don'),
    'request-id': String(req.headers['request-id'] || crypto.randomUUID()),
  };

  if (req.headers['user-agent']) {
    upstreamHeaders['User-Agent'] = String(req.headers['user-agent']);
  }
  if (req.headers['content-type']) {
    upstreamHeaders['Content-Type'] = String(req.headers['content-type']);
  }
  if (req.headers['authorization']) {
    upstreamHeaders['Authorization'] = String(req.headers['authorization']);
  }
  // Ưu tiên X-GDT-Cookie (không bị Cloudflare/proxy nuốt), fallback Cookie
  const gdtCookie = String(req.headers['x-gdt-cookie'] || req.headers['cookie'] || '').trim();
  if (gdtCookie) {
    upstreamHeaders['Cookie'] = gdtCookie;
  }
  // Hỗ trợ header CAPTCHA riêng cho nhánh máy tính tiền (sco-query)
  if (req.headers['ckey']) {
    upstreamHeaders['ckey'] = String(req.headers['ckey']);
  }
  if (req.headers['cvalue']) {
    upstreamHeaders['cvalue'] = String(req.headers['cvalue']);
  }
  return upstreamHeaders;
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

  // Healthcheck công khai (không lộ secret)
  if (method === 'GET' && pathname === '/health') {
    return sendJson(res, 200, {
      ok: true,
      service: 'gdt-vn-relay',
      version: '2.0',
      upstream: UPSTREAM_BASE,
      minIntervalMs: MIN_INTERVAL_MS,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
    });
  }

  // Xác thực X-Proxy-Secret bắt buộc cho mọi endpoint khác
  const providedSecret = String(req.headers['x-proxy-secret'] || '').trim();
  if (!safeCompareSecret(providedSecret, PROXY_SECRET)) {
    console.warn(`[${new Date().toISOString()}] UNAUTHORIZED ${method} ${pathname}`);
    return sendJson(res, 401, { ok: false, error: 'Unauthorized relay request' });
  }

  // Chẩn đoán kết nối trực tiếp tới Cổng CQT từ IP Việt Nam này
  if (method === 'GET' && pathname === '/health/gdt') {
    try {
      await waitPaceSlot();
      const probeRes = await fetch(`${UPSTREAM_BASE}/captcha`, {
        method: 'GET',
        headers: {
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'vi',
          Origin: UPSTREAM_ORIGIN,
          Referer: `${UPSTREAM_ORIGIN}/`,
          'End-Point': '/tra-cuu/tra-cuu-hoa-don',
          'request-id': crypto.randomUUID(),
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      const ct = probeRes.headers.get('content-type') || '';
      const setCookies = extractSetCookies(probeRes.headers);
      let hasKey = false;
      let hasContent = false;
      if (ct.includes('json')) {
        const data = await probeRes.json().catch(() => ({}));
        hasKey = Boolean(data?.key);
        hasContent = Boolean(data?.content || data?.image);
      } else {
        await probeRes.arrayBuffer().catch(() => null);
      }
      const wafBlocked = !probeRes.ok || !ct.includes('json') || !hasKey;
      return sendJson(res, 200, {
        ok: !wafBlocked,
        status: probeRes.status,
        contentType: ct,
        hasKey,
        hasContent,
        cookieCount: setCookies.length,
        wafBlocked,
        elapsedMs: Date.now() - t0,
      });
    } catch (err) {
      return sendJson(res, 502, {
        ok: false,
        wafBlocked: true,
        error: err?.message || 'Probe failed',
        elapsedMs: Date.now() - t0,
      });
    }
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
  const upstreamHeaders = buildGdtHeaders(req);

  try {
    await waitPaceSlot();
    const upstreamRes = await fetch(upstreamUrl, {
      method,
      headers: upstreamHeaders,
      body: method === 'POST' && bodyBuf && bodyBuf.length > 0 ? bodyBuf : undefined,
      redirect: 'manual',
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
    const retryAfter = upstreamRes.headers.get('retry-after');
    if (retryAfter) outHeaders['Retry-After'] = retryAfter;

    const setCookies = extractSetCookies(upstreamRes.headers);
    if (setCookies.length > 0) {
      outHeaders['X-GDT-Set-Cookie'] = Buffer.from(JSON.stringify(setCookies), 'utf8').toString('base64');
    }

    res.writeHead(upstreamRes.status, outHeaders);
    res.end(responseBuf);

    const ms = Date.now() - t0;
    console.log(
      `[${new Date().toISOString()}] ${method} ${pathname} -> ${upstreamRes.status} (${responseBuf.length} bytes, cookies=${setCookies.length}, ${ms}ms)`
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
  console.log(`[gdt-vn-relay] Pacing: min ${MIN_INTERVAL_MS}ms/request | Auth: X-Proxy-Secret (len=${PROXY_SECRET.length})`);
});
