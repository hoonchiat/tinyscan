#!/usr/bin/env node
// Minimal static server for the IDE: node tools/serve.mjs [port]
// (Web Serial needs a secure context: http://localhost counts as one.)
//
// It listens on 127.0.0.1 only, serves only files inside ide/, and answers
// only requests addressed to localhost: a web page that points its own domain
// name at 127.0.0.1 ("DNS rebinding") gets 421, not the IDE.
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

const send = (res, code, body, headers = {}) => {
  res.writeHead(code, { ...security, 'content-type': 'text/plain; charset=utf-8', ...headers });
  res.end(body);
};

createServer(async (req, res) => {
  if (!hosts.has(req.headers.host ?? '')) return send(res, 421, 'wrong host');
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
