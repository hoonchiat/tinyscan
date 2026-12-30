#!/usr/bin/env node
// Packs the IDE into one self-contained HTML file: scripts, styles, examples,
// esptool-js and the bundled firmware (ESP32, ESP32-S3/C6, STM32F103, GD32F303, Pico UF2). Open it straight from disk
// (file://) in Chrome or Edge; no server and no internet needed.
//
//   node tools/build-single.mjs [--out FILE] [--no-firmware]
//
// The repository keeps a built copy at tinyscan-ide.html, for download:
//   node tools/build-single.mjs --out tinyscan-ide.html
// CI warns when it is out of date. A release gets one attached (release.yml).
//
// No bundler needed: our modules only use `import { … } from './x.js'`,
// line-start `export`, and one dynamic import(). Each module becomes an async
// factory; imports become lookups in a small module table. Files the IDE
// fetches (examples, firmware) are embedded and served by a fetch() shim.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ide = join(root, 'ide');
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const out = opt('--out') ?? join(root, 'dist', 'tinyscan-ide.html');
const withFirmware = !args.includes('--no-firmware');

// ---------------------------------------------------------------- modules
const modules = new Map(); // ide-relative path -> transformed source

function resolve(from, spec) {
  if (!spec.startsWith('.')) throw new Error(`${from}: only relative imports are supported (${spec})`);
  return posix.normalize(posix.join(posix.dirname(from), spec));
}

function addModule(path) {
  if (modules.has(path)) return;
  modules.set(path, null);
  let src = readFileSync(join(ide, path), 'utf8');
  const names = [];
  const deps = [];

  if (path.startsWith('vendor/')) {
    // A minified third-party bundle: no imports, one `export{a as B,…}` at the end.
    const m = /export\s*\{([^}]*)\};?\s*(\/\/[^\n]*)?\s*$/.exec(src);
    if (!m || /\bimport\s*[({]|\bimport\.meta\b/.test(src)) throw new Error(`${path}: unexpected module shape`);
    const pairs = m[1].split(',').map((x) => x.trim()).filter(Boolean)
      .map((x) => { const [local, , exported] = x.split(/\s+/); return `${JSON.stringify(exported ?? local)}: ${local}`; });
    src = src.slice(0, m.index) + `\nObject.assign(exports, { ${pairs.join(', ')} });\n`;
  } else {
    src = src.replace(/^import\s*\{([^}]*)\}\s*from\s*'([^']+)';?$/gm, (_, list, spec) => {
      const dep = resolve(path, spec);
      deps.push(dep);
      const binds = list.split(',').map((x) => x.trim()).filter(Boolean)
        .map((x) => x.replace(/^(\w+)\s+as\s+(\w+)$/, '$1: $2'));
      return `const { ${binds.join(', ')} } = await __req(${JSON.stringify(dep)});`;
    });
    if (/^import\b/m.test(src)) throw new Error(`${path}: unsupported import form`);
    src = src.replace(/\bimport\('([^']+)'\)/g, (_, spec) => {
      const dep = resolve(path, spec);
      deps.push(dep);
      return `__req(${JSON.stringify(dep)})`;
    });
    src = src.replace(/^export\s+(?=(?:async\s+)?(?:function\*?|class|const|let|var)\s)/gm, (m0, off) => {
      const name = /^(?:async\s+)?(?:function\*?|class|const|let|var)\s+(\w+)/.exec(src.slice(off + m0.length))[1];
      names.push(name);
      return '';
    });
    if (/^export\b/m.test(src)) throw new Error(`${path}: unsupported export form`);
    src += `\nObject.assign(exports, { ${names.join(', ')} });\n`;
  }
  modules.set(path, src);
  for (const d of deps) addModule(d);
}

addModule('js/app.js');

// ---------------------------------------------------------------- assets
const assets = {}; // path -> { t: text } or { b: base64 }
// sorted: readdir order depends on the file system, and the output must not
const walk = (dir) => readdirSync(join(ide, dir)).sort().flatMap((f) => {
  const p = posix.join(dir, f);
  return statSync(join(ide, p)).isDirectory() ? walk(p) : [p];
});
// only what the IDE loads: no stray build outputs (a compiled .tsb) from a work tree
for (const p of walk('examples').filter((f) => /\.(tsn|json)$/.test(f))) assets[p] = { t: readFileSync(join(ide, p), 'utf8') };
if (withFirmware) for (const p of walk('firmware').filter((f) => /\.(bin|uf2|json)$/.test(f))) {
  assets[p] = p.endsWith('.json') ? { t: readFileSync(join(ide, p), 'utf8') } : { b: readFileSync(join(ide, p)).toString('base64') };
}

// ---------------------------------------------------------------- page
const git = (...a) => { try { return execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim(); } catch { return 'unknown'; } };
const commit = git('rev-parse', '--short', 'HEAD') + (git('status', '--porcelain', 'ide') ? '+changes' : '');

const runtime = `
const __ASSETS = ${JSON.stringify(assets)};
const __fetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (url, init) => {
  const a = typeof url === 'string' ? __ASSETS[url] : undefined;
  if (!a) return a === undefined && typeof url === 'string' && !/^[a-z]+:/i.test(url)
    ? new Response('not in this build', { status: 404, statusText: 'Not Found' })
    : __fetch(url, init);
  if (a.t !== undefined) return new Response(a.t, { headers: { 'Content-Type': url.endsWith('.json') ? 'application/json' : 'text/plain' } });
  return new Response(Uint8Array.from(atob(a.b), (c) => c.charCodeAt(0)));
};
const __defs = {}, __mods = {};
const __req = (p) => (__mods[p] ??= (async () => { const exports = {}; await __defs[p](exports); return exports; })());
${[...modules].map(([p, s]) => `__defs[${JSON.stringify(p)}] = async (exports) => {\n${s}\n};`).join('\n')}
await __req('js/app.js');
`;

// Inside <script>, the HTML parser only cares about "</script" and "<!--".
const safe = (s) => s.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
if (/<!--/.test(runtime)) throw new Error('"<!--" in a script: escape it in the source');

let html = readFileSync(join(ide, 'index.html'), 'utf8');
const css = readFileSync(join(ide, 'style.css'), 'utf8');
const swap = (from, to) => {
  if (!html.includes(from)) throw new Error(`index.html: "${from}" not found`);
  html = html.replace(from, () => to);
};
const prefs = readFileSync(join(ide, 'js', 'prefs.js'), 'utf8');
swap('<script src="js/prefs.js"></script>', `<script>${safe(prefs)}</script>`);
swap('<link rel="stylesheet" href="style.css">', `<style>\n${css}</style>`);
swap('<script type="module" src="js/app.js"></script>', `<script type="module">${safe(runtime)}</script>`);

// The single file has no folder of its own to trust ('self' means nothing for
// a file:// page), so its policy pins the one inline script and style by hash
// and allows no network except the AI assistant's three APIs (used only when
// the person enters a key): everything else it needs is already inside.
const sha = (s) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`;
const csp = [
  "default-src 'none'",
  `script-src ${sha(safe(prefs))} ${sha(safe(runtime))}`,
  `style-src ${sha(`\n${css}`)}`,
  "img-src data: blob:",
  "connect-src https://api.anthropic.com https://generativelanguage.googleapis.com https://api.openai.com https://api.deepseek.com https://openrouter.ai",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');
html = html.replace(/<meta http-equiv="Content-Security-Policy" content="[^"]*">/, () => `<meta http-equiv="Content-Security-Policy" content="${csp}">`);
if (!html.includes(csp)) throw new Error('index.html: Content-Security-Policy meta not found');
swap('<head>', `<head>\n<meta name="tinyscan-build" content="${commit} ${new Date().toISOString().slice(0, 10)}${withFirmware ? '' : ' no-firmware'}">`);
const leftover = /(?:src|href)="(?!https?:|#|data:)[^"]+"/.exec(html);
if (leftover) throw new Error(`index.html still loads a file: ${leftover[0]}`);

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, html);
console.log(`wrote ${relative(process.cwd(), out)}: ${(html.length / 1024).toFixed(0)} KB, ${modules.size} modules, ${Object.keys(assets).length} embedded files${withFirmware ? '' : ' (no firmware)'}`);
