#!/usr/bin/env node
// Minimal static server for the IDE: node tools/serve.mjs [port]
// (Web Serial needs a secure context: http://localhost counts as one.)
//
// It listens on 127.0.0.1 only, serves only files inside ide/, and answers
// only requests addressed to localhost: a web page that points its own domain
// name at 127.0.0.1 ("DNS rebinding") gets 421, not the IDE.
//
// It also passes the AI tab's OpenCode Zen requests on to opencode.ai,
// whose API does not accept requests from web pages (no CORS):
//   /relay/opencode/<path>  ->  https://opencode.ai/<path>
// Only OpenCode's model list and its chat APIs, only from the IDE's own page
// (same origin, with the x-tinyscan-relay header, which other sites cannot
// send without a preflight this server refuses), and only the headers those
// APIs need. The key goes to opencode.ai and nowhere else; nothing is logged.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', 'ide');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.tsn': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.bin': 'application/octet-stream', '.md': 'text/plain; charset=utf-8' };
const port = Number(process.argv[2] ?? 8080);
const hosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
const security = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
};

// ---- OpenCode relay
const RELAY = '/relay/opencode';
const UPSTREAM = process.env.TINYSCAN_OPENCODE_URL ?? 'https://opencode.ai'; // the tests point it at a stand-in
// the model list, and the three chat formats the IDE speaks
const RELAY_PATH = /^\/(?:zen|inference)(?:\/[a-z0-9-]+){1,3}\/(?:models|chat\/completions|messages|models\/[\w.-]+:generateContent)$/;
const RELAY_HEADERS = ['authorization', 'content-type', 'x-api-key', 'anthropic-version', 'x-goog-api-key'];
const RELAY_BODY_MAX = 4 * 1024 * 1024;
const RELAY_MS = 180000;

async function relay(req, res, path) {
  const json = (code, message) => send(res, code, JSON.stringify({ error: { message } }), { 'content-type': 'application/json' });
  if (!RELAY_PATH.test(path) || path.includes('..')) return json(404, 'not an OpenCode API path');
  const origin = req.headers.origin;
  if (req.headers['x-tinyscan-relay'] !== '1' || (origin !== undefined && !hosts.has(origin.replace(/^http:\/\//, '')))
      || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) return json(403, 'only the IDE\'s own page may use the relay');
  const get = path.endsWith('/models');
  if (req.method !== (get ? 'GET' : 'POST')) return json(405, 'method not allowed');
  let body;
  if (!get) {
    const parts = [];
    let n = 0;
    for await (const c of req) {
      n += c.length;
      if (n > RELAY_BODY_MAX) return json(413, 'request too large');
      parts.push(c);
    }
    body = Buffer.concat(parts);
  }
  const headers = {};
  for (const h of RELAY_HEADERS) if (typeof req.headers[h] === 'string') headers[h] = req.headers[h];
  let r;
  try {
    r = await fetch(UPSTREAM + path, { method: req.method, headers, body, redirect: 'error', signal: AbortSignal.timeout(RELAY_MS) });
  } catch (e) {
    return json(502, `could not reach OpenCode: ${e.name === 'TimeoutError' ? 'no answer in 3 minutes' : e.cause?.code ?? e.message}`);
  }
  const out = Buffer.from(await r.arrayBuffer());
  send(res, r.status, out, { 'content-type': r.headers.get('content-type') ?? 'application/octet-stream', 'cache-control': 'no-store' });
}

const send = (res, code, body, headers = {}) => {
  res.writeHead(code, { ...security, 'content-type': 'text/plain; charset=utf-8', ...headers });
  res.end(body);
};

createServer(async (req, res) => {
  if (!hosts.has(req.headers.host ?? '')) return send(res, 421, 'wrong host');
  if (req.url.startsWith(RELAY + '/')) {
    // the path as sent (not decoded), so %2F or %2e cannot sneak past the check
    const path = req.url.slice(RELAY.length).split('?')[0];
    return relay(req, res, path).catch(() => { if (!res.headersSent) send(res, 500, 'relay error'); else res.end(); });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed', { allow: 'GET, HEAD' });
  let rel;
  try { rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); } catch { return send(res, 400, 'bad request'); }
  if (rel.includes('\0')) return send(res, 400, 'bad request');
  if (rel.endsWith('/')) rel += 'index.html';
  const file = resolve(root, '.' + rel);
  if (!file.startsWith(root + sep)) return send(res, 404, 'not found');
  try {
    const body = await readFile(file);
    send(res, 200, req.method === 'HEAD' ? undefined : body, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
  } catch {
    send(res, 404, 'not found');
  }
}).listen(port, '127.0.0.1', () => console.log(`TinyScan IDE: http://localhost:${port}/`));
