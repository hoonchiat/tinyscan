// End-to-end test of the IDE's firmware flasher (ide/js/flasher.js + esptool-js),
// without hardware: a chip in Espressif's QEMU, started in ROM download mode, is
// flashed through a stand-in for the Web Serial port. Then the chip boots from
// flash and the TinyScan link is checked (INFO, upload, program running).
//
// Espressif's QEMU answers in serial download mode for the ESP32 but not for the
// ESP32-S3, and has no ESP32-C6 model, so the test flashes an ESP32 image set with
// the IDE's flasher. esptool-js's flasher stub doesn't start under QEMU, so the
// ROM loader is used instead (see romOnly below); real boards use the stub.
//
//   node ports/esp-idf/qemu_flash_test.mjs              # the IDE's bundled firmware
//   node ports/esp-idf/qemu_flash_test.mjs /tmp/fw-esp32 # or a build of your own:
//   node tools/build-firmware.mjs --out /tmp/fw-esp32 esp32      (with ESP-IDF exported)
//
// qemu-system-xtensa must be on PATH (idf_tools.py install qemu-xtensa), or set
// QEMU=/path/to/qemu-system-xtensa. TRACE=1 logs the serial traffic; WITH_STUB=1
// tries the stub.
import net from 'node:net';
import { spawn } from 'node:child_process';
import { writeFileSync, readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { flashFirmware, loadManifest } from '../../ide/js/flasher.js';
import { Link } from '../../ide/js/protocol.js';
import { compile } from '../../ide/js/compiler.js';

const FW_DIR = process.argv[2] ?? new URL('../../ide/firmware', import.meta.url).pathname;
const BASE = 'fw:/';
// The flasher fetches images like the browser does; serve them from FW_DIR.
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, o) => {
  if (!String(url).startsWith(BASE)) return realFetch(url, o);
  try { return new Response(readFileSync(join(FW_DIR, String(url).slice(BASE.length)))); }
  catch { return new Response('not found', { status: 404 }); }
};
const MACHINES = { // QEMU machine and strap values: [download mode, boot from flash]
  'ESP32': ['esp32', '0x0f', '0x12'],
  'ESP32-S3': ['esp32s3', '0x02', '0x08'],
};
const PORT = 5556;
const dir = mkdtempSync(join(tmpdir(), 'tsflash-'));
const flash = join(dir, 'flash.bin');
writeFileSync(flash, Buffer.alloc(4 * 1024 * 1024, 0xff));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let q; // the running QEMU process
const fail = (m) => { console.error('FAIL ' + m); q?.kill(); process.exit(1); };

let machine;
function qemu(strap) {
  return spawn(process.env.QEMU ?? 'qemu-system-xtensa', ['-nographic', '-machine', machine, '-drive', `file=${flash},if=mtd,format=raw`,
    '-global', `driver=${machine}.gpio,property=strap_mode,value=${strap}`,
    '-serial', `tcp:127.0.0.1:${PORT},server,nowait`, '-monitor', 'none'], { stdio: 'ignore' });
}
async function socket() {
  for (let i = 0; i < 50; i++) {
    try { return await new Promise((res, rej) => { const s = net.connect(PORT, '127.0.0.1', () => res(s)); s.on('error', rej); }); }
    catch { await sleep(200); }
  }
  throw new Error('qemu did not start');
}

// Minimal Web Serial SerialPort over a TCP socket (baud rate and signals mean nothing here).
class FakeSerialPort {
  constructor(sock) {
    this.sock = sock;
    this.listeners = new Set();
    sock.on('data', (d) => { for (const l of this.listeners) l(d); });
  }
  getInfo() { return {}; }
  async setSignals() {}
  async open() {
    let onData;
    this.readable = new ReadableStream({
      start: (c) => { onData = (d) => c.enqueue(new Uint8Array(d)); this.listeners.add(onData); },
      cancel: () => { this.listeners.delete(onData); },
    });
    this.writable = new WritableStream({ write: (chunk) => new Promise((r) => this.sock.write(Buffer.from(chunk), r)) });
    this._onData = onData;
  }
  async close() { this.listeners.delete(this._onData); this.readable = null; this.writable = null; }
}

const manifest = await loadManifest(BASE);
const chips = Object.values(manifest.targets).map((t) => t.chip).filter((c) => MACHINES[c]);
if (!chips.length) fail(`no QEMU-testable chip in ${FW_DIR}/manifest.json`);
let downloadStrap, bootStrap;
// the ESP32 when there is one: QEMU's ESP32-S3 doesn't answer in download mode
[machine, downloadStrap, bootStrap] = MACHINES[chips.includes('ESP32') ? 'ESP32' : chips[0]];
console.log(`QEMU ${machine}, firmware from ${FW_DIR}`);

// esptool-js's flasher stub does not start under QEMU, so talk to the ROM loader
// directly, the way Python esptool does for an ESP32 in --no-stub mode: attach the
// SPI flash first, use 1 KB blocks, read the ROM's text MD5, and send FLASH_BEGIN without the "encrypted" word (the ESP32
// ROM rejects it). Real S3/C6 boards use the stub and need none of this.
function romOnly(loader) {
  loader.runStub = async () => { // SPI_ATTACH takes 8 bytes in the ROM (esptool-js sends 4)
    await loader.checkCommand('configure SPI flash pins', loader.ESP_SPI_ATTACH, new Uint8Array(8));
    loader.FLASH_WRITE_SIZE = 0x400; // the ROM takes 1 KB blocks (the stub takes 16 KB)
    return loader.chip;
  };
  // The ROM answers SPI_FLASH_MD5 with 32 ASCII hex digits (the stub sends 16 raw bytes).
  loader.flashMd5sum = async (addr, size) => {
    const pkt = new Uint8Array(new Uint32Array([addr, size, 0, 0]).buffer);
    const res = await loader.checkCommand('calculate md5sum', loader.ESP_SPI_FLASH_MD5, pkt, undefined, 32,
      loader.timeoutPerMb(loader.MD5_TIMEOUT_PER_MB, size));
    return new TextDecoder().decode(res);
  };
  const begin = loader.flashBegin.bind(loader);
  loader.flashBegin = async (size, offset) => {
    if (loader.chip.CHIP_NAME !== 'ESP32') return begin(size, offset);
    const n = Math.floor((size + loader.FLASH_WRITE_SIZE - 1) / loader.FLASH_WRITE_SIZE);
    const words = [loader.chip.getEraseSize(offset, size), n, loader.FLASH_WRITE_SIZE, offset];
    const pkt = new Uint8Array(new Uint32Array(words).buffer);
    await loader.checkCommand('enter Flash download mode', loader.ESP_FLASH_BEGIN, pkt, undefined, undefined,
      loader.timeoutPerMb(loader.ERASE_REGION_TIMEOUT_PER_MB, size));
    return n;
  };
}

// 1. Flash in download mode
q = qemu(downloadStrap);
let s = await socket();
let lastPct = -1;
const res = await flashFirmware(new FakeSerialPort(s), manifest, {
  base: BASE,
  trace: !!process.env.TRACE,
  tweakLoader: process.env.WITH_STUB ? null : romOnly,
  baudrate: 115200,               // no baud change: the fake port is a TCP socket
  compress: false,                // QEMU's ROM model rejects FLASH_DEFL_BEGIN
  log: (t) => { if (/Chip is|Wrote|Hash of data verified|Compressed/.test(t)) console.log('  esptool:', t.trim()); },
  onProgress: (f) => { const p = Math.floor(f * 10) * 10; if (p !== lastPct) { lastPct = p; process.stdout.write(`${p}% `); } },
}).catch((e) => fail(`flashing failed: ${e?.message ?? e}`));
console.log(`\nflashed ${res.chip}: ${res.description}`);
s.destroy(); q.kill(); await sleep(500);

// 2. Boot from flash and talk to the TinyScan runtime
q = qemu(bootStrap);
s = await socket();
const link = new Link({ write: (b) => new Promise((r) => s.write(b, r)) }, { timeoutMs: 3000 });
s.on('data', (d) => link.receive(d));
let info;
for (let i = 0; i < 20 && !info; i++) { try { info = await link.info(); } catch { await sleep(500); } }
if (!info) fail('flashed firmware does not answer');
console.log('firmware INFO:', JSON.stringify(info));
const r = compile(readFileSync(new URL('../../ide/examples/blink.tsn', import.meta.url), 'utf8'),
  { name: 's3', DI: info.ch[0], DO: info.ch[1], AI: info.ch[2], AO: info.ch[3] });
await link.upload(r.image, { run: true });
await sleep(1000);
const st = await link.status();
console.log('after upload:', JSON.stringify(st));
s.destroy(); q.kill();
if (st.state !== 2 || st.cycles < 30) fail('program not running');
console.log('PASS');
process.exit(0);
