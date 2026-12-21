// TinyScan VM in JavaScript: the simulator. Behaviour must match
// runtime/src/tinyscan_vm.c exactly (the test suite checks this).
// It can run instruction by instruction, for breakpoints and stepping.

import {
  OP, OP_SIZE, IO, HEADER_SIZE, EXT_SIZE, IMAGE_VERSION, IMAGE_VERSION_MIN, RETAIN_MAX, I, crc32, CALL_MAX, STEP_MAX,
} from './opcodes.js';
import {
  T_CELLS, ALL_FEATURES, xbin, xun, cvt, toCells, fromCells, xbinValid, xunValid, xbinFeature, xunFeature, typeFeature,
} from './num.js';

export class VMError extends Error {
  constructor(code, msg) { super(msg); this.code = code; }
}

const rd16 = (b, o) => b[o] | (b[o + 1] << 8);
const rd16s = (b, o) => (rd16(b, o) << 16) >> 16;
const rd32 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);

const DEFAULT_LIMITS = { vars: 65535, stack: 255, ch: [256, 256, 256, 256, 256], features: ALL_FEATURES, retain: RETAIN_MAX };

export function parseImage(img, limits = DEFAULT_LIMITS) {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  if (img.length < HEADER_SIZE + 4) throw new VMError(3, 'image too short');
  if (img[0] !== 0x54 || img[1] !== 0x53) throw new VMError(1, 'bad magic');
  if (img[2] < IMAGE_VERSION_MIN || img[2] > IMAGE_VERSION) throw new VMError(2, 'unsupported version');
  const h = {
    version: img[2], nIo: img[3], cycleMs: rd16(img, 4), nVars: rd16(img, 6), initLen: rd16(img, 8), loopLen: rd16(img, 10), stack: img[12],
    features: img[13], nFuncs: img[14], callDepth: img[15], retainBase: 0, retainN: 0, retainSkip: 0, retainKey: 0,
  };
  let ioOff = HEADER_SIZE;
  if (h.version >= 3) {
    if (img.length < HEADER_SIZE + EXT_SIZE + 4) throw new VMError(3, 'image too short');
    ioOff += EXT_SIZE;
    h.retainBase = rd16(img, 16); h.retainN = rd16(img, 18); h.retainSkip = rd16(img, 20); h.retainKey = rd32(img, 24) >>> 0;
    if (rd16(img, 22) !== 0) throw new VMError(3, 'bad header');
  }
  h.ioOff = ioOff;
  h.ftabOff = ioOff + h.nIo * 4;
  h.initOff = h.ftabOff + 2 * h.nFuncs;
  if (h.initOff + 4 > img.length) throw new VMError(3, 'size mismatch');
  h.loopOff = h.initOff + h.initLen;
  h.funcs = [];
  let fo = h.loopOff + h.loopLen;
  for (let i = 0; i < h.nFuncs; i++) {
    const len = rd16(img, h.ftabOff + 2 * i);
    h.funcs.push({ off: fo, len });
    fo += len;
  }
  if (fo + 4 !== img.length) throw new VMError(3, 'size mismatch');
  if ((rd32(img, img.length - 4) >>> 0) !== crc32(img, img.length - 4)) throw new VMError(4, 'CRC mismatch');
  if (h.features & ~lim.features) throw new VMError(13, 'program needs a feature this device lacks');
  if (h.nVars > lim.vars) throw new VMError(5, 'too many variables');
  if (h.stack > lim.stack || h.callDepth > CALL_MAX) throw new VMError(6, 'stack too large');
  if (h.cycleMs === 0) throw new VMError(3, 'cycle is 0');
  if (h.retainN > lim.retain) throw new VMError(14, 'too many retained variables');
  if (h.retainBase + h.retainN > h.nVars || h.retainSkip > h.initLen) throw new VMError(3, 'bad retain range');
  h.io = [];
  for (let i = 0; i < h.nIo; i++) {
    const o = ioOff + i * 4;
    const e = { kind: img[o], chan: img[o + 1], slot: rd16(img, o + 2) };
    const slots = e.kind === IO.PWM ? 2 : 1;
    if (e.kind > 4 || e.chan >= (lim.ch[e.kind] ?? 0) || e.slot + slots > h.nVars) throw new VMError(8, 'bad IO map');
    h.io.push(e);
  }
  const initStarts = verify(img, h.initOff, h.initLen, h.nVars, h.nFuncs, lim.features);
  if (!initStarts.has(h.retainSkip)) throw new VMError(7, 'bad retain skip');
  verify(img, h.loopOff, h.loopLen, h.nVars, h.nFuncs, lim.features);
  h.funcs.forEach((f, i) => verify(img, f.off, f.len, h.nVars, i, lim.features));
  return h;
}

function verify(img, off, len, nVars, maxCall, features) {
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
    const typed = (valid, feat) => {
      const t = img[a] >> 5, o = img[a] & 31;
      if (!valid(t, o)) throw new VMError(7, 'bad typed operation');
      if (feat(t, o) & ~features) throw new VMError(13, 'feature not on this device');
    };
    switch (op) {
      case OP.LOAD: case OP.STORE: if (img[a] >= nVars) throw new VMError(7, 'slot out of range'); break;
      case OP.LOADW: case OP.STOREW: case OP.RISE: case OP.FALL: if (rd16(img, a) >= nVars) throw new VMError(7, 'slot out of range'); break;
      case OP.TON: case OP.TOF: case OP.BLINK: case OP.LOAD2: case OP.STORE2:
        if (rd16(img, a) + 1 >= nVars) throw new VMError(7, 'slot out of range');
        break;
      case OP.PUSH64: if (!(features & 5)) throw new VMError(13, 'feature not on this device'); break;
      case OP.JMP: case OP.JZ: {
        const rel = rd16s(img, a);
        if (rel < 0 || next + rel > len) throw new VMError(7, 'bad jump');
        targets.push(next + rel);
        break;
      }
      case OP.JBACK: {
        const d = rd16(img, a);
        if (d > next) throw new VMError(7, 'bad jump');
        targets.push(next - d);
        break;
      }
      case OP.LDX: case OP.STX: case OP.LDX2: case OP.STX2: {
        const n = rd16(img, a + 2), w = op === OP.LDX2 || op === OP.STX2 ? 2 : 1;
        if (n === 0 || rd16(img, a) + n * w > nVars) throw new VMError(7, 'array out of range');
        break;
      }
      case OP.XBIN: typed(xbinValid, xbinFeature); break;
      case OP.XUN: typed(xunValid, xunFeature); break;
      case OP.CVT: {
        const f = img[a] >> 4, t = img[a] & 15;
        if (f > 5 || t > 5) throw new VMError(7, 'bad conversion');
        if ((typeFeature(f) | typeFeature(t)) & ~features) throw new VMError(13, 'feature not on this device');
        break;
      }
      case OP.CALL: if (img[a] >= maxCall) throw new VMError(7, 'bad call'); break;
    }
    pc = next;
  }
  starts.add(len);
  for (const t of targets) if (!starts.has(t)) throw new VMError(7, 'jump into an instruction');
  return starts;
}

// io: { read(kind, chan) -> int, write(kind, chan, value, freq) }
// retain (optional): { load(n, key) -> array of n cells or null, save(cells, key) }
export class VM {
  constructor(img, io, limits, retain = null) {
    this.retain = retain;
    this.retainCrc = null;
    this.img = img;
    this.h = parseImage(img, limits);
    this.io = io;
    this.vars = new Int32Array(this.h.nVars);
    this.stack = new Int32Array(Math.max(this.h.stack, 2));
    this.stackMax = limits?.stack ?? 255;
    this.forces = new Map();
    this.fault = 0;
    this.cycles = 0;
    this.active = null; // { sec, off, len, pc, sp, dt, frames, steps } while a section runs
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
      else if (e.kind === IO.PWM) this.io.write(IO.PWM, e.chan, this.vars[e.slot], this.vars[e.slot + 1]);
    }
  }
  safeOutputs() {
    for (const e of this.h.io) {
      if (e.kind === IO.DO || e.kind === IO.AO) this.io.write(e.kind, e.chan, 0);
      else if (e.kind === IO.PWM) this.io.write(IO.PWM, e.chan, 0, this.vars[e.slot + 1]);
    }
  }

  force(slot, v) { this.forces.set(slot, v | 0); }
  unforce(slot) { if (slot === undefined) this.forces.clear(); else this.forces.delete(slot); }

  // ---- stepping API
  retainedCrc() {
    const { retainBase: b, retainN: n } = this.h;
    return crc32(new Uint8Array(this.vars.buffer, this.vars.byteOffset + 4 * b, 4 * n));
  }
  // Save the retained variables if they changed (like ts_retain_save).
  saveRetained() {
    if (!this.h.retainN || !this.retain) return false;
    const c = this.retainedCrc();
    if (c === this.retainCrc) return false;
    const { retainBase: b, retainN: n } = this.h;
    this.retain.save(Array.from(this.vars.subarray(b, b + n)), this.h.retainKey);
    this.retainCrc = c;
    return true;
  }

  begin(sec, dt, { cold = false } = {}) {
    let start = 0;
    if (sec === 'init') {
      this.vars.fill(0);
      this.fault = 0;
      this.cycles = 0;
      this.retainCrc = null;
      const { retainBase: b, retainN: n, retainKey: key } = this.h;
      const got = n && !cold ? this.retain?.load(n, key) : null;
      if (got && got.length === n) {
        this.vars.set(Int32Array.from(got), b);
        start = this.h.retainSkip; // the retained variables keep their values
        this.retainCrc = this.retainedCrc();
      }
    } else if (this.fault) return false;
    this.ioIn();
    const off = sec === 'init' ? this.h.initOff : this.h.loopOff;
    const len = sec === 'init' ? this.h.initLen : this.h.loopLen;
    this.active = { sec, off, len, pc: start, sp: 0, dt: sec === 'init' ? 0 : dt | 0, frames: [], steps: 0, top: sec };
    return true;
  }

  // Execute one instruction (or return from a function). Returns 'run',
  // 'done' or 'fault'.
  step() {
    const a = this.active;
    if (!a) return 'done';
    if (a.pc >= a.len) {
      if (!a.frames.length) return this.finish();
      Object.assign(a, a.frames.pop());
      return a.pc >= a.len && !a.frames.length ? this.finish() : 'run';
    }
    const c = this.img, o = a.off, v = this.vars, st = this.stack;
    const smax = Math.min(this.stackMax, st.length);
    let pc = a.pc;
    const op = c[o + pc++];
    const need = (n) => { if (a.sp < n) throw 0; };
    const room = (n) => { if (a.sp + n > smax) throw 0; };
    const push = (x) => { room(1); st[a.sp++] = x; };
    const bin = (f) => { need(2); const b = st[--a.sp]; st[a.sp - 1] = f(st[a.sp - 1], b); };
    const un = (f) => { need(1); st[a.sp - 1] = f(st[a.sp - 1]); };
    const popT = (t) => {
      const w = T_CELLS[t];
      need(w);
      a.sp -= w;
      return fromCells(t, st[a.sp], st[a.sp + 1]);
    };
    const pushCells = (cells) => { room(cells.length); for (const x of cells) st[a.sp++] = x; };
    try {
      if (++a.steps > STEP_MAX) throw 0;
      switch (op) {
        case OP.END: pc = a.len; break;
        case OP.PUSH0: push(0); break;
        case OP.PUSH1: push(1); break;
        case OP.PUSH8: push((c[o + pc] << 24) >> 24); pc += 1; break;
        case OP.PUSH16: push(rd16s(c, o + pc)); pc += 2; break;
        case OP.PUSH32: push(rd32(c, o + pc)); pc += 4; break;
        case OP.PUSH64: pushCells([rd32(c, o + pc), rd32(c, o + pc + 4)]); pc += 8; break;
        case OP.LOAD: push(v[c[o + pc]]); pc += 1; break;
        case OP.LOADW: push(v[rd16(c, o + pc)]); pc += 2; break;
        case OP.LOAD2: { const s = rd16(c, o + pc); pushCells([v[s], v[s + 1]]); pc += 2; break; }
        case OP.STORE: need(1); v[c[o + pc]] = st[--a.sp]; pc += 1; break;
        case OP.STOREW: need(1); v[rd16(c, o + pc)] = st[--a.sp]; pc += 2; break;
        case OP.STORE2: { const s = rd16(c, o + pc); need(2); v[s + 1] = st[--a.sp]; v[s] = st[--a.sp]; pc += 2; break; }
        case OP.DROP: need(c[o + pc]); a.sp -= c[o + pc]; pc += 1; break;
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
        case OP.JBACK: pc = pc + 2 - rd16(c, o + pc); break;
        case OP.LDX: case OP.LDX2: {
          const base = rd16(c, o + pc), n = rd16(c, o + pc + 2);
          need(1);
          const i = st[--a.sp] >>> 0;
          if (op === OP.LDX) push(i < n ? v[base + i] : 0);
          else pushCells(i < n ? [v[base + 2 * i], v[base + 2 * i + 1]] : [0, 0]);
          pc += 4;
          break;
        }
        case OP.STX: case OP.STX2: {
          const base = rd16(c, o + pc), n = rd16(c, o + pc + 2), w = op === OP.STX ? 1 : 2;
          need(w + 1);
          a.sp -= w + 1;
          const i = st[a.sp] >>> 0;
          if (i < n) { v[base + w * i] = st[a.sp + 1]; if (w === 2) v[base + 2 * i + 1] = st[a.sp + 2]; }
          pc += 4;
          break;
        }
        case OP.MIN: bin(I.min); break;
        case OP.MAX: bin(I.max); break;
        case OP.ABS: un(I.abs); break;
        case OP.CLAMP: { need(3); const hi = st[--a.sp], lo = st[--a.sp]; st[a.sp - 1] = I.clamp(st[a.sp - 1], lo, hi); break; }
        case OP.XBIN: {
          const t = c[o + pc] >> 5, k = c[o + pc] & 31;
          need(2 * T_CELLS[t]);
          const y = popT(t), x = popT(t);
          const r = xbin(t, k, x, y);
          pushCells(k >= 10 && k <= 15 ? [r] : toCells(t, r));
          pc += 1;
          break;
        }
        case OP.XUN: {
          const t = c[o + pc] >> 5;
          pushCells(toCells(t, xun(t, c[o + pc] & 31, popT(t))));
          pc += 1;
          break;
        }
        case OP.CVT: {
          const f = c[o + pc] >> 4, t = c[o + pc] & 15;
          pushCells(toCells(t, cvt(f, t, popT(f))));
          pc += 1;
          break;
        }
        case OP.CALL: {
          if (a.frames.length >= CALL_MAX) throw 0;
          const i = c[o + pc];
          a.frames.push({ sec: a.sec, off: a.off, len: a.len, pc: pc + 1 });
          const f = this.h.funcs[i];
          a.sec = `f${i}`; a.off = f.off; a.len = f.len;
          a.pc = 0;
          return 'run';
        }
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
    if (a.pc >= a.len && !a.frames.length) return this.finish();
    return 'run';
  }

  finish() {
    const a = this.active;
    this.active = null;
    this.ioOut();
    if (a && a.top === 'loop') this.cycles++;
    return 'done';
  }

  runSection(sec, dt, opts) {
    if (!this.begin(sec, dt, opts)) return 'fault';
    let r;
    do r = this.step(); while (r === 'run');
    return r;
  }

  reset(opts) { return this.runSection('init', 0, opts); }
  cycle(dt = this.h.cycleMs) { return this.runSection('loop', dt); }
}
