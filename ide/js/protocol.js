// TinyScan host link protocol (transport independent).
// Frame: A5 | cmd | len | payload | crc8   (reply cmd = cmd | 0x80, payload[0] = status)

import { ERR } from './opcodes.js';

export const CMD = {
  INFO: 0x01, STOP: 0x02, RUN: 0x03, STEP: 0x04, WRITE: 0x05, COMMIT: 0x06, READ: 0x07,
  FORCE: 0x08, UNFORCE: 0x09, STATUS: 0x0a, SETVAR: 0x0b, RESET: 0x0c,
};
const SYNC = 0xa5;
const MAX = 128;

export function crc8(bytes) {
  let c = 0;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
  }
  return c;
}

export function frame(cmd, payload = []) {
  const body = [cmd, payload.length, ...payload];
  return Uint8Array.from([SYNC, ...body, crc8(body)]);
}

const u16 = (v) => [v & 0xff, (v >> 8) & 0xff];
const i32 = (v) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff];
const rd16 = (b, o) => b[o] | (b[o + 1] << 8);
const rd32 = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);

export class LinkError extends Error {
  constructor(code, msg) { super(msg ?? ERR[code] ?? `error ${code}`); this.code = code; }
}

// A reply shorter than its command needs is a broken or impostor device:
// refuse it instead of reading undefined bytes as zeros.
const need = (r, n) => {
  if (r.length < n) throw new LinkError(-2, `device sent a short reply (${r.length} bytes, expected ${n})`);
  return r;
};

// transport: { write(Uint8Array): Promise, onData: set by Link } ; feed bytes via link.receive()
export class Link {
  constructor(transport, { timeoutMs = 1500 } = {}) {
    this.t = transport;
    this.timeoutMs = timeoutMs;
    this.rx = [];
    this.pending = null;
    this.queue = Promise.resolve();
  }

  receive(bytes) {
    for (const b of bytes) this.rx.push(b);
    for (;;) {
      const s = this.rx.indexOf(SYNC);
      if (s < 0) { this.rx.length = 0; return; }
      if (s > 0) this.rx.splice(0, s);
      if (this.rx.length < 3) return;
      const len = this.rx[2];
      if (len > MAX) { this.rx.shift(); continue; }
      if (this.rx.length < len + 4) return;
      const body = this.rx.slice(1, len + 3);
      const crc = this.rx[len + 3];
      if (crc8(body) !== crc) { this.rx.shift(); continue; }
      this.rx.splice(0, len + 4);
      if (this.pending && body[0] === (this.pending.cmd | 0x80)) {
        const p = this.pending;
        this.pending = null;
        clearTimeout(p.timer);
        p.resolve(Uint8Array.from(body.slice(2)));
      }
    }
  }

  // Send one command and wait for its reply. Requests are serialised.
  request(cmd, payload = []) {
    const run = () => new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending = null; reject(new LinkError(-1, 'device did not answer (timeout)')); }, this.timeoutMs);
      this.pending = { cmd, resolve, reject, timer };
      Promise.resolve(this.t.write(frame(cmd, payload))).catch((e) => { clearTimeout(timer); this.pending = null; reject(e); });
    }).then((r) => {
      if (r.length < 1) throw new LinkError(-2, 'device sent an empty reply');
      if (r[0] !== 0) throw new LinkError(r[0]);
      return r;
    });
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  async info() {
    const r = need(await this.request(CMD.INFO), 13);
    return {
      proto: r[1], imageVersion: r[2], progMax: rd16(r, 3), varsMax: rd16(r, 5), stackMax: r[7],
      // DI DO AI AO PWM channel counts (firmware before protocol 2 has no PWM)
      ch: [r[8], r[9], r[10], r[11], r[14] ?? 0], state: r[12],
      // older firmware sends no flags byte
      protected: !!(r[13] & 1), locked: !!(r[13] & 2),
      // value types and math the firmware was built with (TS_F_*), deepest call chain
      features: r[15] ?? 0, callMax: r[16] ?? 0,
      // retained cells the firmware keeps (TS_RETAIN_MAX; 0 before 1.1)
      retainMax: r[17] ?? 0,
    };
  }
  async status() {
    const r = need(await this.request(CMD.STATUS), 17);
    return {
      state: r[1], fault: r[2], cycles: rd32(r, 3) >>> 0, lastUs: rd32(r, 7) >>> 0, maxUs: rd32(r, 11) >>> 0, cycleMs: rd16(r, 15),
    };
  }
  stop() { return this.request(CMD.STOP); }
  run() { return this.request(CMD.RUN); }
  step() { return this.request(CMD.STEP); }
  // Restart from init. cold: retained variables start from their initial values too.
  reset({ cold = false } = {}) { return this.request(CMD.RESET, cold ? [1] : []); }

  // Upload an image, verify on the device, store it and (optionally) start it.
  async upload(img, { run = true, onProgress } = {}) {
    const chunk = MAX - 2;
    for (let off = 0; off < img.length; off += chunk) {
      const part = Array.from(img.subarray(off, Math.min(off + chunk, img.length)));
      await this.request(CMD.WRITE, [...u16(off), ...part]);
      onProgress?.(Math.min(off + chunk, img.length) / img.length);
    }
    await this.request(CMD.COMMIT, [...u16(img.length), run ? 1 : 0]);
  }

  async readVars(start, count) {
    const out = [];
    while (count > 0) {
      const n = Math.min(count, 31);
      const r = need(await this.request(CMD.READ, [...u16(start), n]), 1 + 4 * n);
      for (let i = 0; i < n; i++) out.push(rd32(r, 1 + 4 * i));
      start += n;
      count -= n;
    }
    return out;
  }
  force(slot, v) { return this.request(CMD.FORCE, [...u16(slot), ...i32(v)]); }
  unforce(slot = 0xffff) { return this.request(CMD.UNFORCE, u16(slot)); }
  setVar(slot, v) { return this.request(CMD.SETVAR, [...u16(slot), ...i32(v)]); }
}
