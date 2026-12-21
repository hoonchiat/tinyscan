#!/usr/bin/env node
// TinyScan MCP server: gives an AI app (Claude Code, Claude Desktop, Gemini
// CLI, ChatGPT, …) tools to read the TinyScan language reference and examples,
// and to compile, simulate and disassemble programs (ide/js/aitools.js).
// It never talks to a board.
//
//   node tools/mcp-server.mjs                       stdio (the app starts it)
//   node tools/mcp-server.mjs --http [port]         Streamable HTTP on 127.0.0.1:8765/mcp
//        [--host ADDR] [--token SECRET]             listen elsewhere / require a token
//
// See docs/AI.md for each app's settings. No dependencies: JSON-RPC 2.0 over
// newline-delimited stdio, or over HTTP POST with JSON replies.

import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { makeTools, ToolError, INSTRUCTIONS } from '../ide/js/aitools.js';
import { VERSION } from '../ide/js/version.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const exDir = join(root, 'ide', 'examples');
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

export const tools = makeTools({
  examples: async () => JSON.parse(readFileSync(join(exDir, 'index.json'), 'utf8')).map((e) => (typeof e === 'string' ? e : e.name)),
  example: async (name) => {
    if (!/^[a-z0-9_-]+$/i.test(name)) throw new ToolError('bad example name');
    return readFileSync(join(exDir, `${name}.tsn`), 'utf8');
  },
});

const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

// One JSON-RPC message in, its reply out (null for a notification or a reply).
export async function handle(msg) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return fail(null, -32600, 'invalid request');
  const { id, method, params } = msg;
  if (method === undefined) return null; // a reply to us: we send no requests
  if (typeof method !== 'string') return fail(id, -32600, 'invalid request');
  const isNote = id === undefined;
  try {
    switch (method) {
      case 'initialize': {
        const want = params?.protocolVersion;
        return ok(id, {
          protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'tinyscan', title: 'TinyScan', version: VERSION },
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping': return isNote ? null : ok(id, {});
      case 'tools/list':
        return ok(id, { tools: tools.list.map((t) => ({ name: t.name, description: t.description, inputSchema: t.schema })) });
      case 'tools/call': {
        const name = params?.name;
        if (!tools.list.some((t) => t.name === name)) return fail(id, -32602, `unknown tool: ${name}`);
        try {
          const text = await tools.call(name, params.arguments ?? {});
          return ok(id, { content: [{ type: 'text', text }], isError: false });
        } catch (e) {
          // a mistake in the arguments is the model's to fix: report it as a tool result
          return ok(id, { content: [{ type: 'text', text: `Error: ${e instanceof ToolError ? e.message : 'internal error: ' + e.message}` }], isError: true });
        }
      }
      default:
        if (isNote || method.startsWith('notifications/')) return null;
        return fail(id, -32601, `method not found: ${method}`);
    }
  } catch (e) {
    return isNote ? null : fail(id, -32603, e.message);
  }
}

async function handleBody(body) {
  let msg;
  try { msg = JSON.parse(body); } catch { return fail(null, -32700, 'parse error'); }
  if (Array.isArray(msg)) {
    if (!msg.length) return fail(null, -32600, 'empty batch');
    const out = (await Promise.all(msg.map(handle))).filter(Boolean);
    return out.length ? out : null;
  }
  return handle(msg);
}

// ------------------------------------------------------------------ stdio
function serveStdio() {
  let buf = '';
  let queue = Promise.resolve();
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      queue = queue.then(async () => {
        const reply = await handleBody(line);
        if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
      });
    }
    if (buf.length > 4 << 20) { buf = ''; process.stdout.write(JSON.stringify(fail(null, -32600, 'message too large')) + '\n'); }
  });
  process.stdin.on('end', () => queue.then(() => process.exit(0)));
  console.error(`TinyScan MCP server ${VERSION} on stdio`);
}

// ------------------------------------------------------------------ HTTP
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export function httpServer({ token = '' } = {}) {
  return createServer((req, res) => {
    const send = (code, body, type = 'application/json') => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(body);
    };
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/mcp') return send(404, '{"error":"not found: the endpoint is /mcp"}');
    // DNS rebinding: a web page may not talk to this server
    const origin = req.headers.origin;
    if (origin && !LOCAL_ORIGIN.test(origin)) return send(403, '{"error":"origin not allowed"}');
    if (token) {
      const auth = req.headers.authorization ?? '';
      const given = auth.startsWith('Bearer ') ? auth.slice(7) : url.searchParams.get('token') ?? '';
      if (!same(given, token)) return send(401, '{"error":"token required"}');
    }
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return send(405, '{"error":"use POST"}'); }
    let body = '', size = 0;
    req.setEncoding('utf8');
    req.on('data', (c) => { size += c.length; if (size > 1 << 20) { send(413, '{"error":"too large"}'); req.destroy(); } else body += c; });
    req.on('end', async () => {
      if (res.writableEnded) return;
      const reply = await handleBody(body);
      if (!reply) { res.writeHead(202); res.end(); return; }
      send(200, JSON.stringify(reply));
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  if (args.includes('--help') || args.includes('-h')) {
    console.log('usage: node tools/mcp-server.mjs [--http [port]] [--host ADDR] [--token SECRET]');
    process.exit(0);
  }
  if (args.includes('--http')) {
    const p = opt('--http');
    const port = p && /^\d+$/.test(p) ? Number(p) : 8765;
    const host = opt('--host') ?? '127.0.0.1';
    const token = opt('--token') ?? process.env.TINYSCAN_MCP_TOKEN ?? '';
    if (host !== '127.0.0.1' && host !== 'localhost' && !token) console.error('warning: listening beyond this computer without --token');
    httpServer({ token }).listen(port, host, () => console.error(`TinyScan MCP server ${VERSION} at http://${host}:${port}/mcp${token ? ' (token required)' : ''}`));
  } else serveStdio();
}
