// Flash the TinyScan firmware onto an STM32F1 / GD32F30x chip over Web Serial,
// through the serial bootloader every one of these chips has in ROM (ST
// application note AN3155; GigaDevice's is the same). The board needs a
// USB-serial adapter on USART1 (PA9/PA10), the same wiring as the IDE's link,
// and BOOT0 set to 1 while it is reset.
//
// The image comes from firmware/manifest.json like the ESP32 ones, pinned by
// SHA-256. The firmware is written, read back and compared, then started
// with the bootloader's Go command.

const ACK = 0x79, NACK = 0x1f;
export const FLASH_BASE = 0x08000000;

// Product IDs the bootloader reports (Get ID). GD32 chips report the ID of
// the STM32 they replace.
export const PIDS = {
  0x412: 'STM32F10x low-density', 0x410: 'STM32F10x medium-density', 0x414: 'STM32F10x high-density',
  0x430: 'STM32F10x XL-density', 0x418: 'STM32F105/107', 0x420: 'STM32F100 value line', 0x428: 'STM32F100 high-density',
};

export class BootError extends Error {}

const hex = (n, w = 8) => '0x' + n.toString(16).padStart(w, '0');
const xor = (bytes, init = 0) => bytes.reduce((a, b) => a ^ b, init);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The bootloader's command set over a Web Serial port (or anything with the
// same open/readable/writable/close).
export class StmBootloader {
  constructor(port, { log = () => {}, trace = false } = {}) {
    this.port = port; this.log = log; this.trace = trace;
    this.buf = []; this.waiter = null; this.cmds = [];
  }

  async open(baudRate = 115200) {
    if (this.port.readable || this.port.writable) {
      throw new BootError('this serial port is already open (in the IDE\'s Device link or another program). Disconnect it first');
    }
    // the bootloader talks 8 data bits, even parity, 1 stop bit
    await this.port.open({ baudRate, dataBits: 8, parity: 'even', stopBits: 1 });
    this.writer = this.port.writable.getWriter();
    this.reader = this.port.readable.getReader();
    this.reading = (async () => {
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value) { this.buf.push(...value); this.waiter?.(); }
        }
      } catch { /* closed */ }
    })();
  }

  async close() {
    try { await this.reader?.cancel(); } catch { /* ignore */ }
    await Promise.race([this.reading, sleep(1000)]);
    try { this.reader?.releaseLock(); } catch { /* ignore */ }
    try { this.writer?.releaseLock(); } catch { /* ignore */ }
    try { await this.port.close(); } catch { /* ignore */ }
  }

  async write(bytes) {
    if (this.trace) this.log(`> ${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join(' ')}`);
    await this.writer.write(Uint8Array.from(bytes));
  }

  async read(n, timeoutMs = 1000) {
    const end = Date.now() + timeoutMs;
    while (this.buf.length < n) {
      const left = end - Date.now();
      if (left <= 0) throw new BootError(`no answer from the bootloader (timeout after ${timeoutMs} ms)`);
      await new Promise((r) => { const t = setTimeout(r, left); this.waiter = () => { clearTimeout(t); r(); }; });
      this.waiter = null;
    }
    return this.buf.splice(0, n);
  }

  async ack(timeoutMs = 1000, what = 'command') {
    const [b] = await this.read(1, timeoutMs);
    if (b === ACK) return;
    if (b === NACK) throw new BootError(`the bootloader refused the ${what} (NACK)`);
    throw new BootError(`unexpected byte ${hex(b, 2)} from the bootloader`);
  }

  async cmd(c, what) {
    await this.write([c, c ^ 0xff]);
    await this.ack(1000, what);
  }

  async address(a) {
    const b = [(a >>> 24) & 255, (a >>> 16) & 255, (a >>> 8) & 255, a & 255];
    await this.write([...b, xor(b)]);
  }

  // 0x7F lets the bootloader measure the baud rate. It answers ACK, or NACK
  // when it was already synchronized (by an earlier try).
  async sync(tries = 10) {
    for (let i = 0; i < tries; i++) {
      this.buf.length = 0;
      await this.write([0x7f]);
      try {
        const [b] = await this.read(1, 400);
        if (b === ACK || b === NACK) { this.buf.length = 0; return; }
      } catch { /* not yet */ }
      await sleep(100);
    }
    throw new BootError('no answer from the bootloader');
  }

  async get() {
    await this.cmd(0x00, 'Get command');
    const [n] = await this.read(1);
    const b = await this.read(n + 1);
    await this.ack();
    this.version = b[0];
    this.cmds = b.slice(1);
    return { version: b[0], cmds: this.cmds };
  }

  async getId() {
    await this.cmd(0x02, 'Get ID command');
    const [n] = await this.read(1);
    const b = await this.read(n + 1);
    await this.ack();
    return (b[0] << 8) | b[1];
  }

  async readMem(addr, len) {
    await this.cmd(0x11, 'Read Memory command (is the chip read-protected?)');
    await this.address(addr);
    await this.ack(1000, `read address ${hex(addr)}`);
    await this.write([len - 1, (len - 1) ^ 0xff]);
    await this.ack();
    return Uint8Array.from(await this.read(len, 2000));
  }

  async writeMem(addr, data) {
    await this.cmd(0x31, 'Write Memory command (is the chip write- or read-protected?)');
    await this.address(addr);
    await this.ack(1000, `write address ${hex(addr)}`);
    await this.write([data.length - 1, ...data, xor(data, data.length - 1)]);
    await this.ack(2000, `write at ${hex(addr)}`);
  }

  // Erase flash pages (numbers from 0), or all of it when pages is null.
  async erase(pages) {
    if (this.cmds.includes(0x44)) { // extended erase: 16-bit page numbers
      await this.cmd(0x44, 'Extended Erase command');
      const b = pages ? [((pages.length - 1) >> 8) & 255, (pages.length - 1) & 255, ...pages.flatMap((p) => [(p >> 8) & 255, p & 255])] : [0xff, 0xff];
      await this.write([...b, xor(b)]);
    } else {
      await this.cmd(0x43, 'Erase command');
      if (pages && pages.some((p) => p > 255)) throw new BootError('this bootloader can only erase the first 256 pages');
      await this.write(pages ? [pages.length - 1, ...pages, xor(pages, pages.length - 1)] : [0xff, 0x00]);
    }
    await this.ack(60000, 'erase');
  }

  // Remove read protection: the chip erases all of its flash and restarts
  // (into the bootloader again, as BOOT0 is still 1).
  async readoutUnprotect() {
    await this.cmd(0x92, 'Readout Unprotect command');
    await this.ack(60000, 'Readout Unprotect');
  }

  async go(addr) {
    await this.cmd(0x21, 'Go command');
    await this.address(addr);
    await this.ack(1000, `Go to ${hex(addr)}`);
  }
}

// An STM32 entry in the manifest: one .bin, at the start of flash.
export function checkStmTarget(t) {
  const f = t?.files?.[0];
  const ok = t?.family === 'stm32' && t.files.length === 1 && typeof f.path === 'string' && /^[\w-]+\/[\w.-]+\.bin$/.test(f.path)
    && f.offset === FLASH_BASE && Number.isInteger(f.size) && f.size > 0 && f.size <= 0x100000
    && typeof f.sha256 === 'string' && /^[0-9a-f]{64}$/.test(f.sha256)
    && [1024, 2048].includes(t.pageSize) && Number.isInteger(t.minFlashKB);
  if (!ok) throw new BootError(`the firmware manifest has a bad entry for ${t?.chip ?? '?'}; not flashing`);
}

/**
 * Flash manifest.targets[target] (family 'stm32') through the ROM bootloader.
 * port: a closed SerialPort. opts.eraseAll erases the whole flash first (also
 * the stored script, and removes read protection). Returns { chip, target, description }.
 * opts.fetchFile(path) -> Uint8Array replaces fetch (tests).
 */
export async function flashStm32(port, manifest, target, {
  log = () => {}, onProgress = () => {}, eraseAll = false, base = 'firmware/', fetchFile = null, trace = false, digest = null,
} = {}) {
  const t = manifest.targets[target];
  checkStmTarget(t);
  const f = t.files[0];
  onProgress(0, 'Loading the firmware image…');
  let data;
  if (fetchFile) data = await fetchFile(f.path);
  else {
    const r = await fetch(base + f.path, { cache: 'no-cache' });
    if (!r.ok) throw new BootError(`could not load ${f.path} (${r.status})`);
    data = new Uint8Array(await r.arrayBuffer());
  }
  if (data.length !== f.size) throw new BootError(`${f.path} has the wrong size (${data.length}, expected ${f.size})`);
  const hash = await (digest ?? sha256Hex)(data);
  if (hash !== f.sha256) throw new BootError(`${f.path} does not match its SHA-256 in the manifest; not flashing it`);
  // Write Memory takes multiples of 4 bytes
  const img = new Uint8Array((data.length + 3) & ~3).fill(0xff);
  img.set(data);

  const bl = new StmBootloader(port, { log, trace });
  await bl.open();
  try {
    onProgress(0, 'Connecting to the bootloader…');
    try { await bl.sync(); } catch {
      throw new BootError('no answer from the chip\'s bootloader. Check the wiring (adapter TX to PA10, RX to PA9, GND), set BOOT0 to 1, press RESET, and try again');
    }
    const { version, cmds } = await bl.get();
    const pid = await bl.getId();
    const description = `${PIDS[pid] ?? 'unknown chip'} (product ID ${hex(pid, 3)}), bootloader v${version >> 4}.${version & 15}`;
    log(`Found ${description}`);
    log(`Bootloader commands: ${cmds.map((c) => hex(c, 2)).join(' ')}`);
    if (!cmds.includes(0x31) || !cmds.includes(0x21) || !(cmds.includes(0x43) || cmds.includes(0x44))) {
      throw new BootError('this bootloader lacks the write, erase or go command');
    }

    let kb;
    try { const b = await bl.readMem(0x1ffff7e0, 2); kb = b[0] | (b[1] << 8); } catch (e) {
      if (!eraseAll) throw new BootError('the chip is read-protected. Tick "Erase the whole flash first" to remove the protection (this erases everything on the chip)');
      log('The chip is read-protected: removing the protection, which erases the flash…');
      onProgress(0, 'Removing read protection (erases the flash)…');
      await bl.readoutUnprotect();
      await sleep(500);
      await bl.sync();
      await bl.get();
      const b = await bl.readMem(0x1ffff7e0, 2);
      kb = b[0] | (b[1] << 8);
    }
    log(`Flash size: ${kb} KB`);
    if (kb < t.minFlashKB) throw new BootError(`this chip has ${kb} KB of flash; the ${t.chip} firmware needs ${t.minFlashKB} KB`);

    const pages = Math.ceil(img.length / t.pageSize);
    if (eraseAll) {
      onProgress(0, 'Erasing the whole flash…');
      await bl.erase(null);
    } else {
      onProgress(0, `Erasing ${pages} pages…`);
      await bl.erase(Array.from({ length: pages }, (_, i) => i));
    }

    const CH = 256;
    for (let o = 0; o < img.length; o += CH) {
      await bl.writeMem(FLASH_BASE + o, img.subarray(o, Math.min(o + CH, img.length)));
      onProgress((o / img.length) * 0.7, 'Writing the firmware…');
    }
    for (let o = 0; o < img.length; o += CH) {
      const n = Math.min(CH, img.length - o);
      const got = await bl.readMem(FLASH_BASE + o, n);
      for (let i = 0; i < n; i++) {
        if (got[i] !== img[o + i]) throw new BootError(`verify failed at ${hex(FLASH_BASE + o + i)}: wrote ${hex(img[o + i], 2)}, read ${hex(got[i], 2)}`);
      }
      onProgress(0.7 + (o / img.length) * 0.3, 'Checking what was written…');
    }
    log(`Wrote and verified ${data.length} bytes at ${hex(FLASH_BASE)}`);
    onProgress(1, 'Starting the firmware…');
    await bl.go(FLASH_BASE);
    return { chip: t.chip, target, description };
  } finally {
    await bl.close();
  }
}

async function sha256Hex(data) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
}
