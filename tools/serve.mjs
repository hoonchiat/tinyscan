#!/usr/bin/env node
// Minimal static server for the IDE: node tools/serve.mjs [port]
// (Web Serial needs a secure context: http://localhost counts as one.)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'ide');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.tsn': 'text/plain', '.svg': 'image/svg+xml', '.json': 'application/json' };
const port = Number(process.argv[2] ?? 8080);
createServer(async (req, res) => {
  let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  if (p.endsWith('/')) p += 'index.html';
  try {
    const body = await readFile(join(root, p));
    res.writeHead(200, { 'content-type': types[extname(p)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
}).listen(port, '127.0.0.1', () => console.log(`TinyScan IDE: http://localhost:${port}/`));
