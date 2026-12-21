// A model of the STM32F1 serial bootloader in ROM (ST AN3155), for testing
// ide/js/stmflash.js without a chip. It is checked against stm32flash, an
// independent implementation, by tests/stm32flash-xcheck.mjs.
//
//   const sim = new BootSim({ flashKB: 64, pageSize: 1024 });
//   const port = simPort(sim);       // looks like a Web Serial SerialPort
const ACK = 0x79, NACK = 0x1f;
const FLASH = 0x08000000, RAM = 0x20000000, SYS_SIZE = 0x1ffff7e0, OPT = 0x1ffff800;

export class BootSim {
  constructor({ pid = 0x410, flashKB = 64, pageSize = 1024, version = 0x22, extended = false, rdp = false, ramKB = 20 } = {}) {
    Object.assign(this, { pid, flashKB, pageSize, version, extended, rdp });
    this.flash = new Uint8Array(flashKB * 1024).fill(0xff);
    this.ram = new Uint8Array(ramKB * 1024);
    this.cmds = [0x00, 0x01, 0x02, 0x11, 0x21, 0x31, extended ? 0x44 : 0x43, 0x63, 0x73, 0x82, 0x92];
    this.q = []; this.wake = null; this.out = () => {};
    this.log = []; this.wentTo = null; this.resets = 0;
    this.run();
  }

  feed(bytes) { this.q.push(...bytes); this.wake?.(); }
  send(...b) { this.out(Uint8Array.from(b.flat())); }

  async next() {
    while (!this.q.length) await new Promise((r) => { this.wake = r; });
    this.wake = null;
    return this.q.shift();
  }
  async take(n) { const b = []; for (let i = 0; i < n; i++) b.push(await this.next()); return b; }

  async addr() {
    const b = await this.take(5);
    if ((b[0] ^ b[1] ^ b[2] ^ b[3]) !== b[4]) return null;
    return ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
  }

  // memory the bootloader can read: [array, offset] or null
  region(a, n) {
    if (a >= FLASH && a + n <= FLASH + this.flash.length) return [this.flash, a - FLASH];
    if (a >= RAM && a + n <= RAM + this.ram.length) return [this.ram, a - RAM];
    if (a >= SYS_SIZE && a + n <= SYS_SIZE + 4) return [Uint8Array.of(this.flashKB & 255, this.flashKB >> 8, 0xff, 0xff), a - SYS_SIZE];
    if (a >= OPT && a + n <= OPT + 16) return [Uint8Array.of(this.rdp ? 0 : 0xa5, this.rdp ? 0xff : 0x5a, 0xff, 0, 0xff, 0, 0xff, 0, 0xff, 0, 0xff, 0, 0xff, 0, 0xff, 0), a - OPT];
    return null;
  }

  erasePages(pages) {
    for (const p of pages) {
      if ((p + 1) * this.pageSize > this.flash.length) return false;
      this.flash.fill(0xff, p * this.pageSize, (p + 1) * this.pageSize);
    }
    this.log.push(`erase ${pages.length} pages from ${pages[0]}`);
    return true;
  }

  massErase() { this.flash.fill(0xff); this.log.push('mass erase'); }

  async run() {
    for (;;) {
      // wait for the 0x7F that sets the baud rate
      while ((await this.next()) !== 0x7f) { /* noise before sync is ignored */ }
      this.send(ACK);
      this.log.push('sync');
      if (await this.commands() === 'reset') { this.resets++; continue; }
      return;
    }
  }

  async commands() {
    for (;;) {
      const c = await this.next();
      if (c === 0x7f) { this.send(NACK); continue; } // already synchronized
      const cc = await this.next();
      if ((c ^ cc) !== 0xff) { this.send(NACK); continue; }
      switch (c) {
        case 0x00: this.send(ACK, this.cmds.length, this.version, this.cmds, ACK); break;
        case 0x01: this.send(ACK, this.version, 0, 0, ACK); break;
        case 0x02: this.send(ACK, 1, this.pid >> 8, this.pid & 255, ACK); break;
        case 0x11: { // Read Memory
          if (this.rdp) { this.send(NACK); break; }
          this.send(ACK);
          const a = await this.addr();
          if (a === null || !this.region(a, 1)) { this.send(NACK); break; }
          this.send(ACK);
          const [n, nn] = await this.take(2);
          const reg = this.region(a, n + 1);
          if ((n ^ nn) !== 0xff || !reg) { this.send(NACK); break; }
          this.send(ACK, [...reg[0].subarray(reg[1], reg[1] + n + 1)]);
          break;
        }
        case 0x21: { // Go
          if (this.rdp) { this.send(NACK); break; }
          this.send(ACK);
          const a = await this.addr();
          if (a === null || !this.region(a, 4)) { this.send(NACK); break; }
          this.send(ACK);
          this.wentTo = a;
          this.log.push(`go ${a.toString(16)}`);
          return 'go';
        }
        case 0x31: { // Write Memory
          if (this.rdp) { this.send(NACK); break; }
          this.send(ACK);
          const a = await this.addr();
          if (a === null || !this.region(a, 1) || a % 4) { this.send(NACK); break; }
          this.send(ACK);
          const n = await this.next();
          const data = await this.take(n + 1);
          const ck = await this.next();
          const reg = this.region(a, n + 1);
          if (((n ^ data.reduce((x, y) => x ^ y, 0)) !== ck) || !reg || (n + 1) % 4) { this.send(NACK); break; }
          const [mem, off] = reg;
          if (mem === this.flash) { // flash programs only erased half-words
            let bad = false;
            for (let i = 0; i < data.length; i += 2) {
              const cur = mem[off + i] | (mem[off + i + 1] << 8), nw = data[i] | (data[i + 1] << 8);
              if (cur !== 0xffff && nw !== 0xffff) bad = true;
            }
            if (bad) { this.send(NACK); break; }
          }
          mem.set(data, off);
          this.send(ACK);
          break;
        }
        case 0x43: { // Erase
          if (this.extended || this.rdp) { this.send(NACK); break; }
          this.send(ACK);
          const n = await this.next();
          if (n === 0xff) { const z = await this.next(); if (z !== 0) { this.send(NACK); break; } this.massErase(); this.send(ACK); break; }
          const pages = await this.take(n + 1);
          const ck = await this.next();
          if ((pages.reduce((x, y) => x ^ y, n)) !== ck) { this.send(NACK); break; }
          this.send(this.erasePages(pages) ? ACK : NACK);
          break;
        }
        case 0x44: { // Extended Erase
          if (!this.extended || this.rdp) { this.send(NACK); break; }
          this.send(ACK);
          const [h, l] = await this.take(2);
          const n = (h << 8) | l;
          if (n >= 0xfff0) { const ck = await this.next(); if (ck !== (h ^ l)) { this.send(NACK); break; } if (n !== 0xffff) { this.send(NACK); break; } this.massErase(); this.send(ACK); break; }
          const raw = await this.take(2 * (n + 1));
          const ck = await this.next();
          if ((raw.reduce((x, y) => x ^ y, h ^ l)) !== ck) { this.send(NACK); break; }
          const pages = []; for (let i = 0; i < raw.length; i += 2) pages.push((raw[i] << 8) | raw[i + 1]);
          this.send(this.erasePages(pages) ? ACK : NACK);
          break;
        }
        case 0x63: case 0x73: this.send(ACK, ACK); return 'reset'; // write (un)protect: done, then reset
        case 0x82: this.send(ACK, ACK); this.rdp = true; return 'reset';
        case 0x92: this.send(ACK); this.massErase(); this.rdp = false; this.send(ACK); return 'reset';
        default: this.send(NACK);
      }
    }
  }
}

// A stand-in for a Web Serial SerialPort, wired to a BootSim.
export function simPort(sim) {
  const port = {
    readable: null, writable: null, opened: null,
    async open(opts) {
      port.opened = opts;
      let ctl;
      port.readable = new ReadableStream({ start(c) { ctl = c; }, cancel() { ctl = null; } });
      sim.out = (b) => { try { ctl?.enqueue(b); } catch { /* closed */ } };
      port.writable = new WritableStream({ write(chunk) { sim.feed(chunk); } });
    },
    async close() { port.readable = null; port.writable = null; },
    getInfo: () => ({}),
  };
  return port;
}
