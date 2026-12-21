#!/usr/bin/env node
// tsc - TinyScan command-line compiler.
//   node tools/tsc.mjs prog.tsn [-o prog.tsb] [-l] [--board DI,DO,AI,AO]
import { readFileSync, writeFileSync } from 'node:fs';
import { compile, DEFAULT_BOARD } from '../ide/js/compiler.js';
import { disassemble } from '../ide/js/disasm.js';

const args = process.argv.slice(2);
let src = null, out = null, list = false, board = DEFAULT_BOARD;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '-o') out = args[++i];
  else if (args[i] === '-l') list = true;
  else if (args[i] === '--board') {
    const [DI, DO, AI, AO] = args[++i].split(',').map(Number);
    board = { name: 'custom', DI, DO, AI, AO };
  } else src = args[i];
}
if (!src) { console.error('usage: tsc prog.tsn [-o prog.tsb] [-l] [--board DI,DO,AI,AO]'); process.exit(2); }

const r = compile(readFileSync(src, 'utf8'), board);
for (const d of [...r.errors, ...r.warnings]) console.error(`${src}:${d.line}:${d.col}: ${d.severity}: ${d.msg}`);
if (!r.ok) process.exit(1);
if (list) console.log(disassemble(r.image, r.symbols, r.lineMap, r.functions));
out ??= src.replace(/\.tsn$/, '') + '.tsb';
writeFileSync(out, r.image);
const s = r.stats;
console.error(`${out}: ${s.imageBytes} bytes (code ${s.codeBytes}), ${s.vars} slots, stack ${s.stack}, RAM ${s.ramBytes} bytes, cycle ${r.cycleMs}ms`);
