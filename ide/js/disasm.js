// Disassembler for TinyScan images (used by the IDE bytecode view and tsc -l).

import { OP, OP_NAME, OP_SIZE, IO_NAMES } from './opcodes.js';
import { parseImage } from './vm.js';
import { T_NAMES, X, UO, fromCells } from './num.js';

const SLOT_OPS = new Set([OP.LOAD, OP.LOADW, OP.STORE, OP.STOREW, OP.RISE, OP.FALL, OP.TON, OP.TOF, OP.BLINK, OP.LOAD2, OP.STORE2]);
const X_NAMES = Object.fromEntries(Object.entries(X).map(([k, v]) => [v, k.toLowerCase()]));
const U_NAMES = Object.fromEntries(Object.entries(UO).map(([k, v]) => [v, k.toLowerCase()]));

export function disassemble(img, symbols = [], lineMap = [], functions = []) {
  const h = parseImage(img);
  // functions that never run at once share slots: a slot can have several names
  const names = new Map();
  for (const s of symbols) if (s.slot !== undefined) names.set(s.slot, names.has(s.slot) ? `${names.get(s.slot)}|${s.name}` : s.name);
  const lines = [];
  lines.push(`; cycle ${h.cycleMs}ms, ${h.nVars} slots, stack ${h.stack}, ${h.nFuncs} functions, ${img.length} bytes`);
  if (h.retainN) lines.push(`; retain [${h.retainBase}..${h.retainBase + h.retainN - 1}], init skips ${h.retainSkip} bytes when restored, key ${h.retainKey.toString(16).padStart(8, '0')}`);
  for (const e of h.io) lines.push(`; io ${IO_NAMES[e.kind]}${e.chan} <-> [${e.slot}] ${names.get(e.slot) ?? ''}`);
  const sections = [['init', 'init', h.initOff, h.initLen], ['loop', 'loop', h.loopOff, h.loopLen]];
  h.funcs.forEach((f, i) => sections.push([`f${i}`, `func ${functions[i]?.name ?? i}`, f.off, f.len]));
  const rd32 = (o) => img[o] | (img[o + 1] << 8) | (img[o + 2] << 16) | (img[o + 3] << 24);
  for (const [sec, title, off, len] of sections) {
    lines.push(`${title}:`);
    const srcLines = new Map(lineMap.filter((m) => m.sec === sec).map((m) => [m.pc, m.line]));
    let pc = 0;
    while (pc < len) {
      const op = img[off + pc];
      const sz = OP_SIZE[op];
      const a = off + pc + 1;
      let arg = '';
      if (op === OP.XBIN || op === OP.XUN) {
        arg = `${T_NAMES[img[a] >> 5]}.${(op === OP.XBIN ? X_NAMES : U_NAMES)[img[a] & 31]}`;
      } else if (op === OP.CVT) {
        arg = `${T_NAMES[img[a] >> 4]} -> ${T_NAMES[img[a] & 15]}`;
      } else if (op === OP.CALL) {
        arg = functions[img[a]]?.name ?? String(img[a]);
      } else if (sz === 1) arg = op === OP.PUSH8 ? String((img[a] << 24) >> 24) : String(img[a]);
      else if (sz === 2) {
        const v = img[a] | (img[a + 1] << 8);
        if (op === OP.PUSH16) arg = String((v << 16) >> 16);
        else if (op === OP.JMP || op === OP.JZ) arg = `-> ${pc + 3 + ((v << 16) >> 16)}`;
        else if (op === OP.JBACK) arg = `-> ${pc + 3 - v}`;
        else arg = String(v);
      } else if (sz === 4 && op !== OP.PUSH32) {
        const base = img[a] | (img[a + 1] << 8), n = img[a + 2] | (img[a + 3] << 8);
        arg = `[${base}] ${names.get(base) ?? ''}[${n}]`;
      } else if (sz === 4) arg = String(rd32(a));
      else if (sz === 8) {
        const lo = rd32(a), hi = rd32(a + 4);
        arg = `int64 ${fromCells(2, lo, hi)} / double ${fromCells(5, lo, hi)}`;
      }
      if (SLOT_OPS.has(op)) {
        const slot = Number(arg);
        arg = `[${slot}]${names.has(slot) ? ' ' + names.get(slot) : ''}`;
      }
      const src = srcLines.has(pc) ? `   ; line ${srcLines.get(pc)}` : '';
      lines.push(`  ${String(pc).padStart(4)}  ${(OP_NAME[op] ?? '??').padEnd(7)} ${arg}${src}`);
      pc += 1 + sz;
    }
  }
  return lines.join('\n');
}
