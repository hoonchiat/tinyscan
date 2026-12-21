// Disassembler for TinyScan images (used by the IDE bytecode view and tsc -l).

import { OP, OP_NAME, OP_SIZE, IO_NAMES } from './opcodes.js';
import { parseImage } from './vm.js';

const SLOT_OPS = new Set([OP.LOAD, OP.LOADW, OP.STORE, OP.STOREW, OP.RISE, OP.FALL, OP.TON, OP.TOF, OP.BLINK]);

export function disassemble(img, symbols = [], lineMap = []) {
  const h = parseImage(img);
  const names = new Map(symbols.filter((s) => s.slot !== undefined).map((s) => [s.slot, s.name]));
  const lines = [];
  lines.push(`; cycle ${h.cycleMs}ms, ${h.nVars} slots, stack ${h.stack}, ${img.length} bytes`);
  for (const e of h.io) lines.push(`; io ${IO_NAMES[e.kind]}${e.chan} <-> [${e.slot}] ${names.get(e.slot) ?? ''}`);
  for (const [sec, off, len] of [['init', h.initOff, h.initLen], ['loop', h.loopOff, h.loopLen]]) {
    lines.push(`${sec}:`);
    const srcLines = new Map(lineMap.filter((m) => m.sec === sec).map((m) => [m.pc, m.line]));
    let pc = 0;
    while (pc < len) {
      const op = img[off + pc];
      const sz = OP_SIZE[op];
      const a = off + pc + 1;
      let arg = '';
      if (sz === 1) arg = op === OP.PUSH8 ? String((img[a] << 24) >> 24) : String(img[a]);
      else if (sz === 2) {
        const v = img[a] | (img[a + 1] << 8);
        if (op === OP.PUSH16) arg = String((v << 16) >> 16);
        else if (op === OP.JMP || op === OP.JZ) arg = `-> ${pc + 3 + ((v << 16) >> 16)}`;
        else arg = String(v);
      } else if (sz === 4) arg = String(img[a] | (img[a + 1] << 8) | (img[a + 2] << 16) | (img[a + 3] << 24));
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
