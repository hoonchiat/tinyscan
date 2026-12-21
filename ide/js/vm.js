// TinyScan VM in JavaScript: the simulator. Behaviour must match
// runtime/src/tinyscan_vm.c exactly (tests/crosscheck verifies this).
// It can run instruction by instruction, for breakpoints and stepping.

import { OP, OP_SIZE, IO, HEADER_SIZE, IMAGE_VERSION, I, crc32 } from './opcodes.js';

export class VMError extends Error {
  constructor(code, msg) { super(msg); this.code = code; }
}

const rd16 = (b, o) => b[o] | (b[o + 1] << 8);
const rd16s = (b, o) => (rd16(b, o) << 16) >> 16;
const rd32 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);

export function parseImage(img, limits = { vars: 65535, stack: 255, ch: [256, 256, 256, 256] }) {
  if (img.length < HEADER_SIZE + 4) throw new VMError(3, 'image too short');
  if (img[0] !== 0x54 || img[1] !== 0x53) throw new VMError(1, 'bad magic');
  if (img[2] !== IMAGE_VERSION) throw new VMError(2, 'unsupported version');
  const h = {
    nIo: img[3], cycleMs: rd16(img, 4), nVars: rd16(img, 6), initLen: rd16(img, 8), loopLen: rd16(img, 10), stack: img[12],
  };
  const ioOff = HEADER_SIZE;
  h.initOff = ioOff + h.nIo * 4;
  h.loopOff = h.initOff + h.initLen;
  if (h.loopOff + h.loopLen + 4 !== img.length) throw new VMError(3, 'size mismatch');
  if ((rd32(img, img.length - 4) >>> 0) !== crc32(img, img.length - 4)) throw new VMError(4, 'CRC mismatch');
  if (h.nVars > limits.vars) throw new VMError(5, 'too many variables');
  if (h.stack > limits.stack) throw new VMError(6, 'stack too large');
  if (h.cycleMs === 0) throw new VMError(3, 'cycle is 0');
  h.io = [];
  for (let i = 0; i < h.nIo; i++) {
    const o = ioOff + i * 4;
    const e = { kind: img[o], chan: img[o + 1], slot: rd16(img, o + 2) };
    if (e.kind > 3 || e.chan >= limits.ch[e.kind] || e.slot >= h.nVars) throw new VMError(8, 'bad IO map');
    h.io.push(e);
  }
  verify(img, h.initOff, h.initLen, h.nVars);
  verify(img, h.loopOff, h.loopLen, h.nVars);
  return h;
}

function verify(img, off, len, nVars) {
  const starts = new Set();
  const targets = [];
  let pc = 0;
  while (pc < len) {
    const op = img[off + pc];
    const sz = OP_SIZE[op];
    if (sz === undefined || pc + 1 + sz > len) throw new VMError(7, `bad opcode at ${pc}`);
    starts.add(pc);
    const next = pc + 1 + sz;
    const a = off + pc + 1;
    switch (op) {
      case OP.LOAD: case OP.STORE: if (img[a] >= nVars) throw new VMError(7, 'slot out of range'); break;
      case OP.LOADW: case OP.STOREW: case OP.RISE: case OP.FALL: if (rd16(img, a) >= nVars) throw new VMError(7, 'slot out of range'); break;
      case OP.TON: case OP.TOF: case OP.BLINK: if (rd16(img, a) + 1 >= nVars) throw new VMError(7, 'slot out of range'); break;
      case OP.JMP: case OP.JZ: {
        const rel = rd16s(img, a);
        if (rel < 0 || next + rel > len) throw new VMError(7, 'bad jump');
        targets.push(next + rel);
        break;
      }
    }
    pc = next;
  }
  starts.add(len);
  for (const t of targets) if (!starts.has(t)) throw new VMError(7, 'jump into an instruction');
}

// io: { read(kind, chan) -> int, write(kind, chan, value) }
export class VM {
  constructor(img, io, limits) {
    this.img = img;
    this.h = parseImage(img, limits);
    this.io = io;
    this.vars = new Int32Array(this.h.nVars);
    this.stack = new Int32Array(Math.max(this.h.stack, 1));
    this.stackMax = limits?.stack ?? 255;
    this.forces = new Map();
    this.fault = 0;
    this.cycles = 0;
    this.active = null; // { sec, off, len, pc, sp, dt } while a section runs
  }

  get cycleMs() { return this.h.cycleMs; }

  applyForces() { for (const [s, v] of this.forces) this.vars[s] = v; }
  ioIn() {
    for (const e of this.h.io) {
      if (e.kind === IO.DI) this.vars[e.slot] = this.io.read(IO.DI, e.chan) ? 1 : 0;
      else if (e.kind === IO.AI) this.vars[e.slot] = this.io.read(IO.AI, e.chan) | 0;
    }
    this.applyForces();
  }
  ioOut() {
    this.applyForces();
    for (const e of this.h.io) {
      if (e.kind === IO.DO) this.io.write(IO.DO, e.chan, this.vars[e.slot] !== 0 ? 1 : 0);
      else if (e.kind === IO.AO) this.io.write(IO.AO, e.chan, this.vars[e.slot]);
    }
  }
  safeOutputs() {
    for (const e of this.h.io) if (e.kind === IO.DO || e.kind === IO.AO) this.io.write(e.kind, e.chan, 0);
  }

  force(slot, v) { this.forces.set(slot, v | 0); }
  unforce(slot) { if (slot === undefined) this.forces.clear(); else this.forces.delete(slot); }

  // ---- stepping API
  begin(sec, dt) {
    if (sec === 'init') {
      this.vars.fill(0);
      this.fault = 0;
      this.cycles = 0;
    } else if (this.fault) return false;
    this.ioIn();
    const off = sec === 'init' ? this.h.initOff : this.h.loopOff;
    const len = sec === 'init' ? this.h.initLen : this.h.loopLen;
    this.active = { sec, off, len, pc: 0, sp: 0, dt: sec === 'init' ? 0 : dt | 0 };
    return true;
  }

  // Execute one instruction. Returns 'run', 'done' or 'fault'.
  step() {
    const a = this.active;
    if (!a) return 'done';
    if (a.pc >= a.len) return this.finish();
    const c = this.img, o = a.off, v = this.vars, st = this.stack;
    const smax = this.stackMax;
    let pc = a.pc;
    const op = c[o + pc++];
    const need = (n) => { if (a.sp < n) throw 0; };
    const push = (x) => { if (a.sp >= smax || a.sp >= st.length) throw 0; st[a.sp++] = x; };
    const bin = (f) => { need(2); const b = st[--a.sp]; st[a.sp - 1] = f(st[a.sp - 1], b); };
    const un = (f) => { need(1); st[a.sp - 1] = f(st[a.sp - 1]); };
    try {
      switch (op) {
        case OP.END: pc = a.len; break;
        case OP.PUSH0: push(0); break;
        case OP.PUSH1: push(1); break;
        case OP.PUSH8: push((c[o + pc] << 24) >> 24); pc += 1; break;
        case OP.PUSH16: push(rd16s(c, o + pc)); pc += 2; break;
        case OP.PUSH32: push(rd32(c, o + pc)); pc += 4; break;
        case OP.LOAD: push(v[c[o + pc]]); pc += 1; break;
        case OP.LOADW: push(v[rd16(c, o + pc)]); pc += 2; break;
        case OP.STORE: need(1); v[c[o + pc]] = st[--a.sp]; pc += 1; break;
        case OP.STOREW: need(1); v[rd16(c, o + pc)] = st[--a.sp]; pc += 2; break;
        case OP.ADD: bin(I.add); break;
        case OP.SUB: bin(I.sub); break;
        case OP.MUL: bin(I.mul); break;
        case OP.DIV: bin(I.div); break;
        case OP.MOD: bin(I.mod); break;
        case OP.NEG: un(I.neg); break;
        case OP.BAND: bin(I.band); break;
        case OP.BOR: bin(I.bor); break;
        case OP.BXOR: bin(I.bxor); break;
        case OP.BNOT: un(I.bnot); break;
        case OP.SHL: bin(I.shl); break;
        case OP.SHR: bin(I.shr); break;
        case OP.NOT: un((x) => +(x === 0)); break;
        case OP.EQ: bin((x, y) => +(x === y)); break;
        case OP.NE: bin((x, y) => +(x !== y)); break;
        case OP.LT: bin((x, y) => +(x < y)); break;
        case OP.LE: bin((x, y) => +(x <= y)); break;
        case OP.GT: bin((x, y) => +(x > y)); break;
        case OP.GE: bin((x, y) => +(x >= y)); break;
        case OP.JMP: pc = pc + 2 + rd16s(c, o + pc); break;
        case OP.JZ: need(1); pc = st[--a.sp] === 0 ? pc + 2 + rd16s(c, o + pc) : pc + 2; break;
        case OP.MIN: bin(I.min); break;
        case OP.MAX: bin(I.max); break;
        case OP.ABS: un(I.abs); break;
        case OP.CLAMP: { need(3); const hi = st[--a.sp], lo = st[--a.sp]; st[a.sp - 1] = I.clamp(st[a.sp - 1], lo, hi); break; }
        case OP.RISE: case OP.FALL: {
          const s = rd16(c, o + pc);
          need(1);
          const x = st[a.sp - 1] !== 0 ? 1 : 0;
          st[a.sp - 1] = op === OP.RISE ? +(x && !v[s]) : +(!x && v[s] !== 0);
          v[s] = x;
          pc += 2;
          break;
        }
        case OP.TON: case OP.TOF: {
          const s = rd16(c, o + pc), dt = a.dt;
          need(2);
          let pt = st[--a.sp];
          if (pt < 0) pt = 0;
          const inp = st[a.sp - 1] !== 0 ? 1 : 0;
          let q;
          // advance toward pt and stop there (exact: no 32-bit wrap, like the C VM)
          const sat = () => { if (v[s] < pt) v[s] = Math.min(v[s] + dt, pt); };
          if (op === OP.TON) {
            if (!inp) v[s] = 0;
            else if (v[s + 1] & 1) sat();
            q = +(inp && v[s] >= pt);
            v[s + 1] = inp;
          } else if (inp) { v[s] = 0; q = 1; v[s + 1] = 3; }
          else if (v[s + 1] & 2) {
            if (v[s + 1] & 1) v[s] = 0; else sat();
            q = +(v[s] < pt);
            v[s + 1] = q ? 2 : 0;
          } else { q = 0; v[s + 1] = 0; }
          st[a.sp - 1] = q;
          pc += 2;
          break;
        }
        case OP.BLINK: {
          const s = rd16(c, o + pc);
          need(1);
          const per = st[a.sp - 1];
          if (per <= 0) { st[a.sp - 1] = 0; v[s] = 0; v[s + 1] = 0; }
          else {
            let e = v[s] < 0 || v[s] >= per ? 0 : v[s]; // outside 0..per: restart the phase
            st[a.sp - 1] = +((v[s + 1] & 2) === 0);
            e += a.dt; // exact in JS numbers
            if (e >= per) { e -= per; if (e >= per) e = 0; v[s + 1] ^= 2; }
            v[s] = e;
          }
          pc += 2;
          break;
        }
        default: throw 0;
      }
    } catch (e) {
      if (e !== 0) throw e;
      this.fault = 9;
      this.faultPc = a.off + a.pc;
      this.active = null;
      this.safeOutputs();
      return 'fault';
    }
    a.pc = pc;
    if (a.pc >= a.len) return this.finish();
    return 'run';
  }

  finish() {
    const a = this.active;
    this.active = null;
    this.ioOut();
    if (a && a.sec === 'loop') this.cycles++;
    return 'done';
  }

  runSection(sec, dt) {
    if (!this.begin(sec, dt)) return 'fault';
    let r;
    do r = this.step(); while (r === 'run');
    return r;
  }

  reset() { return this.runSection('init', 0); }
  cycle(dt = this.h.cycleMs) { return this.runSection('loop', dt); }
}
