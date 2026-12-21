#!/usr/bin/env node
// Copies docs/LANGUAGE.md into ide/js/langref.js, for the AI tools (the IDE's
// AI panel and the MCP server) to hand to a model. npm test checks it is
// up to date.
//
//   node tools/gen-langref.mjs [--check]
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export function langrefSource() {
  // "<!--" would break the single-file IDE's inline script; JSON can escape it
  const md = readFileSync(join(root, 'docs', 'LANGUAGE.md'), 'utf8');
  return '// Generated from docs/LANGUAGE.md by tools/gen-langref.mjs: do not edit.\n' +
    `export const LANGUAGE_REFERENCE = ${JSON.stringify(md).replace(/<!--/g, '<\\u0021--')};\n`;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = join(root, 'ide', 'js', 'langref.js');
  const src = langrefSource();
  if (process.argv.includes('--check')) {
    let cur = '';
    try { cur = readFileSync(out, 'utf8'); } catch { /* missing */ }
    if (cur !== src) { console.error('ide/js/langref.js is out of date: node tools/gen-langref.mjs'); process.exit(1); }
  } else { writeFileSync(out, src); console.log('wrote ide/js/langref.js'); }
}
