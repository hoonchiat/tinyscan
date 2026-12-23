// TinyScan test suite: node tests/run.mjs   (build host tools first: make -C host)
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, BUILTINS } from '../ide/js/compiler.js';
import { LIBRARY } from '../ide/js/hvac.js';
import { VM, VMError } from '../ide/js/vm.js';
import { crc32, IO } from '../ide/js/opcodes.js';
import { Link } from '../ide/js/protocol.js';
import { disassemble } from '../ide/js/disasm.js';
import { BOARDS, KINDS, XIO, boardByName, matchBoard } from '../ide/js/boards.js';
import { T, fromCells } from '../ide/js/num.js';

// Example name -> board profile it is written for (from ide/examples/index.json).
const EXAMPLE_BOARD = Object.fromEntries(JSON.parse(readFileSync(new URL('../ide/examples/index.json', import.meta.url), 'utf8'))
  .filter((e) => typeof e === 'object').map((e) => [e.name, boardByName(e.board)]));

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'tinyscan-'));
const TSRUN = join(root, 'host', 'tsrun');
const TSDEV = join(root, 'host', 'tsdev');
let passed = 0, failed = 0;
const t = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack ?? e}`); }
};
const eq = (a, b, msg = '') => {
  const sa = JSON.stringify(a), sb = JSON.stringify(b);
  if (sa !== sb) throw new Error(`${msg}\n     expected ${sb}\n     got      ${sa}`);
};
const ok = (c, msg) => { if (!c) throw new Error(msg); };
const throws = (fn, re, msg = '') => { try { fn(); } catch (e) { ok(re.test(e.message), `${msg} wrong error: ${e.message}`); return; } throw new Error(`${msg} expected an error ${re}`); };
const rejects = async (p, re, msg = '') => { try { await p; } catch (e) { ok(re.test(e.message), `${msg} wrong error: ${e.message}`); return; } throw new Error(`${msg} expected an error ${re}`); };

const build = (src) => {
  const r = compile(src);
  if (!r.ok) throw new Error(r.errors.map((e) => `${e.line}:${e.col} ${e.msg}`).join('\n'));
  return r;
};
const errOf = (src) => { const r = compile(src); ok(!r.ok, 'expected a compile error'); return r.errors[0]; };

// Simple IO model for the JS VM
const mkIO = () => {
  const io = { di: new Int32Array(256), ai: new Int32Array(256), out: {} };
  io.read = (k, c) => (k === IO.DI ? io.di[c] : io.ai[c]);
  io.write = (k, c, v) => { io.out[`${k}:${c}`] = v; };
  return io;
};
const sym = (r, name) => r.symbols.find((s) => s.name === name).slot;

// ---------------------------------------------------------------- compiler
await t('compiles all examples', () => {
  const listed = JSON.parse(readFileSync(join(root, 'ide/examples/index.json'), 'utf8')).map((e) => e.name ?? e).sort();
  eq(readdirSync(join(root, 'ide/examples')).filter((f) => f.endsWith('.tsn')).map((f) => f.slice(0, -4)).sort(), listed, 'index.json lists every example');
  for (const f of readdirSync(join(root, 'ide/examples')).filter((f) => f.endsWith('.tsn'))) {
    const name = f.slice(0, -4);
    if (name in EXAMPLE_BOARD) ok(EXAMPLE_BOARD[name], `${f}: unknown board in index.json`);
    const r = compile(readFileSync(join(root, 'ide/examples', f), 'utf8'), EXAMPLE_BOARD[name]);
    ok(r.ok, `${f}: ${JSON.stringify(r.errors)}`);
    disassemble(r.image, r.symbols, r.lineMap);
  }
});

await t('bundled ESP32 firmware: manifest, image files and MD5', async () => {
  const { md5Hex } = await import('../ide/js/flasher.js');
  const { createHash } = await import('node:crypto');
  for (const n of [0, 1, 55, 56, 63, 64, 65, 1000, 4097]) {
    const b = Uint8Array.from({ length: n }, (_, i) => (i * 131 + n) & 255);
    eq(md5Hex(b), createHash('md5').update(b).digest('hex'), `md5 of ${n} bytes`);
  }
  const fw = join(root, 'ide', 'firmware');
  const m = JSON.parse(readFileSync(join(fw, 'manifest.json'), 'utf8'));
  eq(Object.values(m.targets).map((x) => x.chip).sort(), ['ESP32', 'ESP32-C6', 'ESP32-S3', 'GD32F303', 'RP2040', 'RP2040', 'RP2350', 'STM32F103']);
  for (const [name, tg] of Object.entries(m.targets).filter(([, x]) => !x.family)) {
    // the classic ESP32's ROM loads the bootloader from 0x1000, the newer chips' from 0
    eq(tg.files.map((f) => f.offset), [name === 'esp32' ? 0x1000 : 0, 0x8000, 0x10000], `${name} offsets`);
    for (const f of tg.files) {
      const d = readFileSync(join(fw, f.path));
      eq(d.length, f.size, `${f.path} size`);
      if (f.offset !== 0x8000) eq(d[0], 0xe9, `${f.path} is an ESP image`);
      eq(createHash('sha256').update(d).digest('hex'), f.sha256, `${f.path} sha256`);
    }
  }
});

await t('bundled STM32/GD32 firmware: manifest and images', async () => {
  const { checkStmTarget } = await import('../ide/js/stmflash.js');
  const { createHash } = await import('node:crypto');
  const fw = join(root, 'ide', 'firmware');
  const m = JSON.parse(readFileSync(join(fw, 'manifest.json'), 'utf8'));
  for (const [name, ram] of [['stm32f103', 20], ['gd32f303', 48]]) {
    const tg = m.targets[name], f = tg.files[0];
    checkStmTarget(tg);
    const d = readFileSync(join(fw, f.path));
    eq(d.length, f.size, `${name} size`);
    eq(createHash('sha256').update(d).digest('hex'), f.sha256, `${name} sha256`);
    // a Cortex-M image: initial stack pointer at the top of RAM, reset vector in flash (Thumb)
    eq(d.readUInt32LE(0), 0x20000000 + ram * 1024, `${name} stack pointer`);
    const rv = d.readUInt32LE(4);
    ok(rv & 1 && rv > 0x08000000 && rv < 0x08000000 + d.length, `${name} reset vector`);
    ok(f.size + 4096 < tg.minFlashKB * 1024, `${name} fits`);
  }
});

await t('bundled Pico and Pico 2 firmware: UF2 files for the boot ROM drive', async () => {
  const { parseUf2, loadUf2, checkUf2Target, UF2 } = await import('../ide/js/uf2.js');
  const fw = join(root, 'ide', 'firmware');
  const m = JSON.parse(readFileSync(join(fw, 'manifest.json'), 'utf8'));
  const local = async (u) => new Response(readFileSync(join(root, 'ide', u)));
  for (const [name, family, fileName] of [['rp2040', 0xe48bff56, 'tinyscan-pico.uf2'], ['ydrp2040', 0xe48bff56, 'tinyscan-yd-rp2040.uf2'], ['rp2350', 0xe48bff59, 'tinyscan-pico2.uf2']]) {
    const tg = m.targets[name];
    checkUf2Target(tg);
    eq([tg.uf2Family, tg.fileName, tg.core], [family, fileName, 'rp2040:rp2040@6.5.0'], `${name} manifest`);
    const { data, info } = await loadUf2(m, name, { f: local });
    // the sketch from the start of flash, well below the 8 retain sectors
    // under the core's file system at the end of the 2 MB (4 MB) flash
    eq(info.start, 0x10000000, `${name} starts at flash`);
    ok(info.end - info.start > 32 * 1024 && info.end < 0x10000000 + 1024 * 1024, `${name} size ${info.end - info.start}`);
    // the Arm vector table: stack pointer in RAM, reset handler in flash (Thumb);
    // the RP2040's image starts with its 256-byte second-stage boot loader
    const blocks = [];
    for (let o = 0; o < data.length; o += 512) {
      const v = new DataView(data.buffer, data.byteOffset + o, 512);
      if (v.getUint32(28, true) === family) blocks.push({ addr: v.getUint32(12, true), d: data.subarray(o + 32, o + 32 + v.getUint32(16, true)) });
    }
    const vt = blocks.find((b) => b.addr === (family === 0xe48bff56 ? 0x10000100 : 0x10000000)).d;
    const dv = new DataView(vt.buffer, vt.byteOffset, 8);
    ok(dv.getUint32(0, true) >>> 28 === 2, `${name} stack pointer in RAM (0x${dv.getUint32(0, true).toString(16)})`);
    const rv = dv.getUint32(4, true);
    ok(rv & 1 && rv > 0x10000000 && rv < info.end, `${name} reset vector`);
    // a damaged or swapped file is refused before it is offered
    const bad = (mut, why) => { const d = Uint8Array.from(data); mut(d, new DataView(d.buffer)); throws(() => parseUf2(d, family), why); };
    bad((d) => { d[512] ^= 1; }, /no UF2 marks/);
    bad((d, v) => { v.setUint32(family === 0xe48bff56 ? 28 : 540, 0xe48bff56 ^ 1, true); }, /another (chip|family)/);
    bad((d, v) => { v.setUint32(d.length - 512 + 20, 9999, true); }, /out of sequence/);
    bad((d, v) => { v.setUint32(d.length - 512 + 12, 0x20000000, true); }, /outside flash|overlaps/);
    throws(() => parseUf2(data.subarray(0, 1000), family), /whole number/);
    throws(() => parseUf2(data, family === 0xe48bff56 ? 0xe48bff59 : 0xe48bff56), /another chip/);
    const wrong = structuredClone(m); wrong.targets[name].files[0].sha256 = '0'.repeat(64);
    await rejects(loadUf2(wrong, name, { f: local }), /SHA-256/);
    const evil = structuredClone(m); evil.targets[name].files[0].path = '../index.html';
    await rejects(loadUf2(evil, name, { f: local }), /bad UF2 entry/);
    eq(UF2.ABSOLUTE === family, false);
  }
});

await t('Pico firmware: saved straight to the chosen drive, or downloaded', async () => {
  const { saveToPlace } = await import('../ide/js/uf2.js');
  const data = Uint8Array.from([1, 2, 3]);
  const doc = { body: { appendChild() {} }, createElement: () => ({ click() { doc.clicked++; }, remove() {} }), clicked: 0 };
  globalThis.URL.createObjectURL ??= () => 'blob:x';
  const win = (mode) => {
    const log = [];
    return { log, document: doc, showSaveFilePicker: async (o) => {
      log.push(`pick ${o.id} ${o.suggestedName}`);
      if (mode === 'cancel') throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      if (mode === 'late') throw Object.assign(new Error('needs a click'), { name: 'SecurityError' });
      return { createWritable: async () => ({
        write: async (d) => { log.push(`write ${d.length}`); if (mode === 'full') throw new Error('disk full'); },
        close: async () => { log.push('close'); if (mode === 'gone') throw Object.assign(new Error('not found'), { name: 'NotFoundError' }); },
        abort: async () => { log.push('abort'); } }) };
    } };
  };
  for (const [mode, want, log] of [
    ['ok', 'written', ['pick tinyscan-uf2 f.uf2', 'write 3', 'close']],
    ['gone', 'gone', ['pick tinyscan-uf2 f.uf2', 'write 3', 'close']], // the board restarted before the rename
    ['cancel', 'cancelled', ['pick tinyscan-uf2 f.uf2']],
    ['late', 'downloaded', ['pick tinyscan-uf2 f.uf2']],
  ]) { const w = win(mode); eq([await saveToPlace(data, 'f.uf2', w), w.log], [want, log], mode); }
  const w = win('full');
  await rejects(saveToPlace(data, 'f.uf2', w), /disk full/);
  eq(w.log.at(-1), 'abort', 'a failed write is abandoned');
  const before = doc.clicked;
  eq(await saveToPlace(data, 'f.uf2', { document: doc }), 'downloaded', 'no save window: a download');
  eq(doc.clicked, before + 1);
});

await t('STM32 flasher: writes, verifies and starts the firmware through the bootloader model', async () => {
  const { flashStm32 } = await import('../ide/js/stmflash.js');
  const { BootSim, simPort } = await import('./stm32boot-sim.mjs');
  const fw = join(root, 'ide', 'firmware');
  const m = JSON.parse(readFileSync(join(fw, 'manifest.json'), 'utf8'));
  const fetchFile = async (p) => new Uint8Array(readFileSync(join(fw, p)));
  const go = (sim, target, opts = {}) => flashStm32(simPort(sim), m, target, { fetchFile, ...opts });
  for (const [target, sim, storeAt] of [
    ['stm32f103', new BootSim({ flashKB: 64, pageSize: 1024 }), 0xec00],
    ['gd32f303', new BootSim({ flashKB: 256, pageSize: 2048, extended: true, pid: 0x414 }), 0x3c000],
  ]) {
    sim.flash.fill(0x5a, storeAt, storeAt + 8); // a stored script
    sim.flash.fill(0x00, 0, 0x100); // old firmware
    const port = simPort(sim);
    const steps = [];
    const r = await flashStm32(port, m, target, { fetchFile, onProgress: (f, l) => steps.push(l) });
    const img = readFileSync(join(fw, m.targets[target].files[0].path));
    eq(Buffer.from(sim.flash.subarray(0, img.length)).equals(img), true, `${target} image in flash`);
    eq(sim.wentTo, 0x08000000, `${target} started`);
    eq(port.opened, { baudRate: 115200, dataBits: 8, parity: 'even', stopBits: 1 }, 'serial settings');
    eq([...sim.flash.subarray(storeAt, storeAt + 8)], Array(8).fill(0x5a), `${target}: the stored script is kept`);
    ok(sim.log.some((l) => l === `erase ${Math.ceil(img.length / m.targets[target].pageSize)} pages from 0`), `${target}: erases just the image's pages: ${sim.log}`);
    eq(r.chip, m.targets[target].chip);
    ok(steps.includes('Checking what was written…') && port.readable === null, 'verifies, closes the port');
  }
  // erase all: mass erase, the script goes too
  let sim = new BootSim({ flashKB: 64 });
  sim.flash.fill(0x5a, 0xec00, 0xec08);
  await go(sim, 'stm32f103', { eraseAll: true });
  ok(sim.log.includes('mass erase') && sim.flash[0xec00] === 0xff && sim.wentTo === 0x08000000, 'erase all');
  // read protection: refused, unless erase all, which removes it
  sim = new BootSim({ flashKB: 64, rdp: true });
  await go(sim, 'stm32f103').then(() => ok(false, 'flashed a protected chip'), (e) => ok(/read-protected/.test(e.message), e.message));
  sim = new BootSim({ flashKB: 64, rdp: true });
  await go(sim, 'stm32f103', { eraseAll: true });
  ok(!sim.rdp && sim.resets === 1 && sim.wentTo === 0x08000000, 'unprotected, then flashed');
  // the wrong chip: too little flash for the GD32 image
  sim = new BootSim({ flashKB: 64 });
  await go(sim, 'gd32f303').then(() => ok(false, 'flashed a too-small chip'), (e) => ok(/has 64 KB of flash/.test(e.message), e.message));
  ok(!sim.log.some((l) => l.startsWith('erase') || l.startsWith('mass')), 'nothing erased on the wrong chip');
  // a write that doesn't stick is caught by the read-back
  sim = new BootSim({ flashKB: 64 });
  const set = sim.flash.set.bind(sim.flash);
  sim.flash.set = (d, off) => { set(d, off); if (off === 0x400) sim.flash[0x401] ^= 1; };
  await go(sim, 'stm32f103').then(() => ok(false, 'missed a bad write'), (e) => ok(/verify failed at 0x08000401/.test(e.message), e.message));
  ok(sim.wentTo === null, 'not started after a failed verify');
  // a damaged image is refused before the port is opened
  const port = simPort(new BootSim());
  await flashStm32(port, m, 'stm32f103', { fetchFile: async (p) => { const d = await fetchFile(p); d[100] ^= 1; return d; } })
    .then(() => ok(false, 'flashed a damaged image'), (e) => ok(/SHA-256/.test(e.message) && !port.opened, e.message));
  // a manifest entry pointing elsewhere is refused
  const bad = structuredClone(m); bad.targets.stm32f103.files[0].offset = 0x08004000;
  await flashStm32(simPort(new BootSim()), bad, 'stm32f103', { fetchFile }).then(() => ok(false, 'bad entry'), (e) => ok(/bad entry/.test(e.message), e.message));
  // no bootloader on the line
  const silent = { readable: null, writable: null, async open() { this.readable = new ReadableStream(); this.writable = new WritableStream(); }, async close() { this.readable = this.writable = null; } };
  await flashStm32(silent, m, 'stm32f103', { fetchFile }).then(() => ok(false, 'no bootloader'), (e) => ok(/set BOOT0 to 1/.test(e.message), e.message));
});

await t('link refuses short or garbled device replies', async () => {
  const { frame } = await import('../ide/js/protocol.js');
  const reply = (cmd, payload) => frame(cmd | 0x80, payload);
  let answer;
  const tr = { write: () => { queueMicrotask(() => link.receive(answer)); } };
  const link = new Link(tr, { timeoutMs: 200 });
  const codeOf = (p) => p.then(() => 'ok', (e) => e.code);
  answer = reply(0x0a, [0, 2, 0]);                         // STATUS cut short
  eq(await codeOf(link.status()), -2, 'short STATUS');
  answer = reply(0x07, [0, 1, 2, 3]);                      // READ of 2 vars with 3 data bytes
  eq(await codeOf(link.readVars(0, 2)), -2, 'short READ');
  answer = reply(0x01, []);                                // empty reply
  eq(await codeOf(link.info()), -2, 'empty INFO');
  answer = Uint8Array.from([0xa5, 0x81, 200, ...Array(300).fill(0xa5)]); // junk: bad lengths, no valid frame
  eq(await codeOf(link.info()), -1, 'junk times out');
  ok(link.rx.length <= 132, `rx buffer stays bounded (${link.rx.length})`);
  answer = reply(0x01, [0, 1, 1, 0, 16, 0, 1, 32, 4, 4, 2, 2, 0]); // 13-byte INFO from older firmware
  eq((await link.info()).locked, false, 'old INFO accepted');
});

await t('vendored esptool-js is the published 0.7.1 bundle', async () => {
  const { createHash } = await import('node:crypto');
  const want = /`([0-9a-f]{64})`/.exec(readFileSync(join(root, 'ide/vendor/esptool-js/README.md'), 'utf8'))[1];
  eq(createHash('sha256').update(readFileSync(join(root, 'ide/vendor/esptool-js/esptool.js'))).digest('hex'), want);
});

await t('hostile sources give errors, not compiler crashes', () => {
  const wrap = (body) => `program p\ncycle 10ms\nvar a = 0\nvar b = false\nloop\n${body}\nend\n`;
  const cases = [
    ['a = ' + '('.repeat(20000) + '1' + ')'.repeat(20000), /nested too deeply/],
    ['if a == 0 then\n'.repeat(5000) + 'a = 1\n' + 'end\n'.repeat(5000), /nested too deeply/],
    ['a = ' + Array(60000).fill('a').join(' + '), /expression too long/],
    ['a = ' + '- '.repeat(30000) + 'a', /nested too deeply/],
    ['b = ' + 'not '.repeat(30000) + 'b', /nested too deeply/],
  ];
  for (const [body, re] of cases) {
    const r = compile(wrap(body));
    ok(!r.ok && re.test(r.errors[0].msg), `${body.slice(0, 20)}…: ${r.errors[0]?.msg}`);
  }
  ok(compile(wrap('a = ' + '('.repeat(90) + 'a' + ')'.repeat(90))).ok, '90 brackets still fine');
  ok(compile(wrap('a = ' + Array(900).fill('a').join(' + '))).ok, '900-term sum still fine');
});

await t('single-file IDE build embeds everything', () => {
  const out = join(tmp, 'ide.html');
  execFileSync(process.execPath, [join(root, 'tools/build-single.mjs'), '--out', out], { stdio: 'pipe' });
  const html = readFileSync(out, 'utf8');
  ok(!/(?:src|href)="(?!https?:|#|data:)/.test(html), 'no external files');
  ok(!/^\s*(?:import|export)\s/m.test(html), 'no import/export left');
  // the early theme/text-size script and the app, each pinned by hash in the CSP
  ok((html.match(/<\/script>/g) ?? []).length === 2, 'two script elements');
  const csp = /script-src ([^;]+);/.exec(html)?.[1] ?? '';
  for (const m of html.matchAll(/<script(?: type="module")?>([\s\S]*?)<\/script>/g)) {
    ok(csp.includes(`'sha256-${createHash('sha256').update(m[1], 'utf8').digest('base64')}'`), 'inline script hash in the CSP');
  }
  for (const f of ['examples/rgb.tsn', 'firmware/manifest.json', 'firmware/esp32s3/tinyscan_esp.bin', 'firmware/esp32c6/bootloader.bin', 'firmware/esp32/tinyscan_esp.bin', 'firmware/stm32f103/tinyscan.bin', 'firmware/gd32f303/tinyscan.bin', 'firmware/rp2040/tinyscan.uf2', 'firmware/ydrp2040/tinyscan.uf2', 'firmware/rp2350/tinyscan.uf2']) ok(html.includes(JSON.stringify(f)), `embeds ${f}`);
});

await t('serial link: disconnect closes the port; flasher refuses an open port', async () => {
  // Chrome's SerialPort: after a cancel, `readable` hands out a fresh stream,
  // and close() fails while a stream is locked.
  class FakePort {
    state = 'closed'; r = null; w = null;
    getInfo() { return {}; }
    async open() { if (this.state !== 'closed') throw new Error('already open'); this.state = 'open'; }
    get readable() {
      if (this.r || this.state !== 'open') return this.r;
      return (this.r = new ReadableStream({ pull: () => new Promise(() => {}), cancel: () => { this.r = null; } }));
    }
    get writable() { return this.state !== 'open' ? null : (this.w ??= new WritableStream()); }
    async close() {
      if (this.r?.locked || this.w?.locked) throw new TypeError('locked');
      this.r = this.w = null; this.state = 'closed';
    }
  }
  const { SerialDevice } = await import('../ide/js/serial.js');
  const { flashFirmware } = await import('../ide/js/flasher.js');
  const port = new FakePort();
  const dev = new SerialDevice();
  await dev.connect(115200, port);
  await dev.disconnect();
  eq(port.state, 'closed', 'port closed after disconnect');
  await port.open();
  let msg = '';
  await flashFirmware(port, { targets: {} }).catch((e) => { msg = e.message; });
  ok(/already open/.test(msg), `flasher error: ${msg}`);
});

await t('every program in the user guide compiles cleanly', () => {
  const md = readFileSync(join(root, 'docs/USER_GUIDE.md'), 'utf8');
  const blocks = [...md.matchAll(/```tinyscan\n([\s\S]*?)```/g)].map((m) => m[1]);
  ok(blocks.length >= 10, `only ${blocks.length} guide examples found`);
  for (const b of blocks) {
    // programs using named slots (BOOT, LED_R …) are for an ESP32 board with an RGB LED
    const r = compile(b, /@ +(?!(?:DI|DO|AI|AO|PWM)\d)[A-Z_]/.test(b) ? boardByName('ESP32-C6 (IDF port)') : undefined);
    const name = /program (\w+)/.exec(b)?.[1];
    ok(r.ok, `${name}: ${JSON.stringify(r.errors)}`);
    const w = r.warnings.filter((x) => !/never read/.test(x.msg));
    ok(!w.length, `${name}: ${JSON.stringify(w)}`);
  }
});

await t('every program in the language reference compiles cleanly and runs', () => {
  const md = readFileSync(join(root, 'docs/LANGUAGE.md'), 'utf8');
  const blocks = [...md.matchAll(/```tinyscan\n([\s\S]*?)```/g)].map((m) => m[1]);
  ok(blocks.length >= 15, `only ${blocks.length} reference examples found`);
  for (const b of blocks) {
    const name = /program (\w+)/.exec(b)?.[1];
    const r = compile(b);
    ok(r.ok, `${name}: ${JSON.stringify(r.errors)}`);
    const w = r.warnings.filter((x) => !/never read/.test(x.msg));
    ok(!w.length, `${name}: ${JSON.stringify(w)}`);
    const vm = new VM(r.image, { read: (k, i) => (k === 0 ? i % 2 : 437), write() {} });
    vm.reset();
    for (let c = 0; c < 200; c++) ok(vm.cycle() !== 'fault', `${name} faults: ${vm.fault}`);
  }
});

await t('the function reference covers every built-in and library function', () => {
  const md = readFileSync(join(root, 'docs/LANGUAGE.md'), 'utf8');
  const ref = md.slice(md.indexOf('## Function reference'), md.indexOf('## What the device must support'));
  ok(ref.length > 1000, 'no Function reference section');
  const missing = [...Object.keys(BUILTINS), ...Object.keys(LIBRARY)].filter((n) => !ref.includes('`' + n));
  eq(missing, [], 'functions missing from the reference');
});

await t('compile errors point at the right place', () => {
  eq(errOf('loop\n  x = 1\nend'), { severity: 'error', msg: "'x' is not declared", line: 2, col: 3 });
  ok(/read-only/.test(errOf('input a : bool @ DI0\nloop\n a = true\nend').msg), 'input write');
  ok(/'=='/.test(errOf('var x = 1\nloop\n if x = 1 then\n end\nend').msg), '= vs ==');
  ok(/needs a bool/.test(errOf('var x = 1\nloop\n if x then\n end\nend').msg), 'int condition');
  ok(/must use a DO slot/.test(errOf('output a : bool @ AO0\nloop\n a = true\nend').msg), 'slot kind');
  ok(/does not exist/.test(errOf('input a : bool @ DI9\nloop\nend').msg), 'slot range');
  ok(/already used/.test(errOf('input a : bool @ DI0\ninput b : bool @ DI0\nloop\nend').msg), 'slot reuse');
  ok(/already declared/.test(errOf('var a = 1\nvar a = 2\nloop\nend').msg), 'duplicate');
  ok(/timer/.test(errOf('var a = 1\nloop\n a = ton(a, true, 1s)\nend').msg), 'timer arg');
  ok(/chained/.test(errOf('var a = 1\nvar b = false\nloop\n b = 1 < a < 3\nend').msg), 'chained compare');
  ok(/no 'loop/.test(errOf('var a = 1').msg), 'no loop');
  ok(/missing 'end'/.test(errOf('loop\n if true then\nend').msg), 'missing end');
});

await t('warnings', () => {
  const r = build('output o : bool @ DO0\nvar unused = 3\ntimer t\nloop\nend');
  const w = r.warnings.map((x) => x.msg).join('|');
  ok(/never assigned/.test(w) && /never read/.test(w) && /never used/.test(w) && /no cycle/.test(w), w);
});

await t('constant folding and literals', () => {
  const r = build('cycle 1s / 4\nconst K = (3 + 4) * 2\nvar x = 0\noutput o : int @ AO0\nloop\n o = K + 0x10 + 0b11 + 1_000 + 2m\nend');
  eq(r.cycleMs, 250);
  const vm = new VM(r.image, mkIO());
  vm.reset(); vm.cycle();
  eq(vm.vars[sym(r, 'o')], 14 + 16 + 3 + 1000 + 120000);
});

// ---------------------------------------------------------------- semantics
await t('int arithmetic wraps like C', () => {
  const r = build(`var a = 2147483647
var b = 0
var c = 0
var d = 0
var e = 0
var f = 0
var g = 0
loop
  b = a + 1
  c = (0 - 7) / 2
  d = (0 - 7) % 3
  e = 5 / 0
  f = (0 - 16) >> 2
  g = abs(b)
end`);
  const vm = new VM(r.image, mkIO());
  vm.reset(); vm.cycle();
  const v = (n) => vm.vars[sym(r, n)];
  eq([v('b'), v('c'), v('d'), v('e'), v('f'), v('g')], [-2147483648, -3, -1, 0, -4, -2147483648]);
});

await t('if / elsif / else', () => {
  const r = build(`input x : int @ AI0
output o : int @ AO0
loop
  if x < 10 then
    o = 1
  elsif x < 20 then
    o = 2
  elsif x < 30 then
    o = 3
  else
    o = 4
  end
end`);
  const io = mkIO();
  const vm = new VM(r.image, io);
  vm.reset();
  const got = [5, 15, 25, 35].map((x) => { io.ai[0] = x; vm.cycle(); return io.out[`${IO.AO}:0`]; });
  eq(got, [1, 2, 3, 4]);
});

await t('rise / fall edge detection', () => {
  const r = build('input b : bool @ DI0\nvar r = false\nvar f = false\nloop\n r = rise(b)\n f = fall(b)\nend');
  const io = mkIO();
  const vm = new VM(r.image, io);
  vm.reset();
  const seq = [0, 1, 1, 0, 0, 1].map((x) => { io.di[0] = x; vm.cycle(); return [vm.vars[sym(r, 'r')], vm.vars[sym(r, 'f')]]; });
  eq(seq, [[0, 0], [1, 0], [0, 0], [0, 1], [0, 0], [1, 0]]);
});

await t('ton / tof / blink timing', () => {
  const r = build(`cycle 10ms
input i : bool @ DI0
var a = false
var b = false
var c = false
var e = 0
timer t1, t2, t3
loop
  a = ton(t1, i, 30ms)
  b = tof(t2, i, 30ms)
  c = blink(t3, 20ms)
  e = elapsed(t1)
end`);
  const io = mkIO();
  const vm = new VM(r.image, io);
  vm.reset();
  const ins = [1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
  const rows = ins.map((x) => { io.di[0] = x; vm.cycle(10); return [vm.vars[sym(r, 'a')], vm.vars[sym(r, 'b')], vm.vars[sym(r, 'c')]]; });
  eq(rows.map((x) => x[0]), [0, 0, 0, 1, 1, 0, 0, 0, 0, 0], 'ton');
  eq(rows.map((x) => x[1]), [1, 1, 1, 1, 1, 1, 1, 1, 0, 0], 'tof');
  eq(rows.map((x) => x[2]), [1, 1, 0, 0, 1, 1, 0, 0, 1, 1], 'blink');
});

await t('forcing overrides inputs and outputs', () => {
  const r = build('input b : bool @ DI0\noutput o : bool @ DO0\nloop\n o = b\nend');
  const io = mkIO();
  const vm = new VM(r.image, io);
  vm.reset();
  vm.force(sym(r, 'b'), 1); vm.cycle();
  eq(io.out[`${IO.DO}:0`], 1, 'forced input');
  vm.unforce(); vm.force(sym(r, 'o'), 1); io.di[0] = 0; vm.cycle();
  eq(io.out[`${IO.DO}:0`], 1, 'forced output');
});

await t('JS verifier rejects bad images', () => {
  const r = build('var x = 1\nloop\n x = x + 1\nend');
  const bad = Uint8Array.from(r.image); bad[bad.length - 6] ^= 0xff;
  let code = 0;
  try { new VM(bad, mkIO()); } catch (e) { code = e.code; }
  eq(code, 4, 'crc');
  const img = Uint8Array.from(r.image);
  img[r.sections.loopOff] = 0xee; // unknown opcode
  const c = crc32(img, img.length - 4);
  img.set([c & 0xff, (c >>> 8) & 0xff, (c >>> 16) & 0xff, c >>> 24], img.length - 4);
  code = 0;
  try { new VM(img, mkIO()); } catch (e) { ok(e instanceof VMError, 'VMError'); code = e.code; }
  eq(code, 7, 'bad opcode');
});

// ---------------------------------------------------------------- C <-> JS cross check
const haveHost = existsSync(TSRUN) && existsSync(TSDEV);
if (!haveHost) console.log('skip C cross-check: run `make -C host` first');

function rng(seed) { return () => { seed = (Math.imul(seed, 1103515245) + 12345) | 0; return ((seed >>> 8) & 0xffffff) / 0x1000000; }; }

function jsTrace(r, stim, n) {
  const io = mkIO();
  const vm = new VM(r.image, io);
  const lines = [];
  for (let i = 0; i <= n; i++) {
    for (const s of stim) if (s.cyc === i) (s.kind === 'DI' ? io.di : io.ai)[s.chan] = s.val;
    const res = i === 0 ? vm.reset() : vm.cycle();
    lines.push(`${i} ${res === 'fault' ? 9 : 0} ${Array.from(vm.vars).join(' ')}`);
  }
  return lines.join('\n');
}
function cTrace(r, stim, n, tag) {
  const img = join(tmp, `${tag}.tsb`), st = join(tmp, `${tag}.stim`);
  writeFileSync(img, r.image);
  writeFileSync(st, stim.map((s) => `${s.cyc} ${s.kind} ${s.chan} ${s.val}`).join('\n'));
  return execFileSync(TSRUN, [img, '-n', String(n), '-s', st], { encoding: 'utf8' }).trim();
}
function randomStim(r, n, rand) {
  const stim = [];
  for (const s of r.symbols.filter((s) => s.kind === 'input')) {
    for (let i = 0; i <= n; i++) {
      if (rand() < 0.15) {
        const val = s.type === 'bool' ? (rand() < 0.5 ? 1 : 0) : Math.floor(rand() * 8192) - 2048;
        stim.push({ cyc: i, kind: s.io === IO.DI ? 'DI' : 'AI', chan: s.chan, val });
      }
    }
  }
  return stim;
}

// random program generator for differential testing
function randomProgram(rand) {
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const ints = ['a', 'b', 'c', 'x0', 'x1'], bools = ['p', 'q', 'd0', 'd1'];
  const intE = (d) => {
    if (d <= 0 || rand() < 0.3) return rand() < 0.5 ? pick(ints) : String(Math.floor(rand() * 200000) - 100000);
    const r = rand();
    if (r < 0.6) return `(${intE(d - 1)} ${pick(['+', '-', '*', '/', '%', '&', '|', '^', '<<', '>>'])} ${intE(d - 1)})`;
    if (r < 0.7) return `-${intE(d - 1)}`;
    if (r < 0.8) return `~${intE(d - 1)}`;
    if (r < 0.9) return `${pick(['min', 'max'])}(${intE(d - 1)}, ${intE(d - 1)})`;
    if (r < 0.95) return `clamp(${intE(d - 1)}, ${intE(d - 1)}, ${intE(d - 1)})`;
    return `abs(${intE(d - 1)})`;
  };
  const boolE = (d) => {
    if (d <= 0 || rand() < 0.25) return pick([...bools, 'true', 'false']);
    const r = rand();
    if (r < 0.4) return `(${intE(d - 1)} ${pick(['<', '<=', '>', '>=', '==', '!='])} ${intE(d - 1)})`;
    if (r < 0.6) return `(${boolE(d - 1)} ${pick(['and', 'or', '==', '!='])} ${boolE(d - 1)})`;
    if (r < 0.7) return `not ${boolE(d - 1)}`;
    if (r < 0.8) return `${pick(['rise', 'fall'])}(${boolE(d - 1)})`;
    if (r < 0.87) return `ton(${pick(['t0', 't1'])}, ${boolE(d - 1)}, ${Math.floor(rand() * 80)})`;
    if (r < 0.94) return `tof(${pick(['t0', 't1'])}, ${boolE(d - 1)}, ${Math.floor(rand() * 80)})`;
    return `blink(${pick(['t2', 't3'])}, ${intE(d - 1)})`;
  };
  const stmts = (d, n) => {
    let s = '';
    for (let i = 0; i < n; i++) {
      const r = rand();
      if (d > 0 && r < 0.25) {
        s += `if ${boolE(2)} then\n${stmts(d - 1, 2)}`;
        if (rand() < 0.4) s += `elsif ${boolE(2)} then\n${stmts(d - 1, 2)}`;
        if (rand() < 0.5) s += `else\n${stmts(d - 1, 2)}`;
        s += 'end\n';
      } else if (r < 0.6) s += `${pick(['a', 'b', 'c'])} = ${intE(3)}\n`;
      else s += `${pick(['p', 'q'])} = ${boolE(3)}\n`;
    }
    return s;
  };
  return `cycle 10ms
input x0 : int @ AI0
input x1 : int @ AI1
input d0 : bool @ DI0
input d1 : bool @ DI1
output a : int @ AO0
output p : bool @ DO0
var b = 7
var c = 0
var q = false
timer t0, t1, t2, t3
init
${stmts(1, 3)}end
loop
${stmts(3, 8)}end
`;
}

// typed random programs: every value type, functions, switch. Floats use only
// the exactly rounded operations (+ - * / sqrt floor …), so C and JS must agree
// bit for bit; the transcendental functions have their own test.
function randomTypedProgram(rand) {
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const ri = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const VARS = { int: ['i', 'x0'], uint: ['u'], int64: ['l'], uint64: ['w'], float: ['f'], double: ['d'] };
  const TYPES = Object.keys(VARS);
  const INT = ['int', 'uint', 'int64', 'uint64'];
  const lit = (t) => {
    switch (t) {
      case 'int': return String(ri(-100000, 100000));
      case 'uint': return String(ri(0, 4000000000));
      case 'int64': return String(BigInt(ri(-1e9, 1e9)) * BigInt(ri(1, 3000000)));
      case 'uint64': return String(BigInt(ri(0, 4e9)) * BigInt(ri(1, 4e9)));
      default: return pick(['0.0', '1.5', '-2.25', '3.0', '1e3', '-0.1', '1e-3', '7.75', '65536.0', '1e30']);
    }
  };
  let fns = []; // [{name, params:[types], ret}]
  const E = (t, d) => {
    if (d <= 0 || rand() < 0.25) {
      const r = rand();
      if (r < 0.45) return pick(VARS[t]);
      if (r < 0.8) return lit(t);
      return `${t}(${pick(VARS[pick(TYPES)])})`; // conversion
    }
    const r = rand();
    const isInt = INT.includes(t);
    if (r < 0.45) {
      const ops = isInt ? ['+', '-', '*', '/', '%', '&', '|', '^', '<<', '>>'] : ['+', '-', '*', '/'];
      const op = pick(ops);
      if (op === '<<' || op === '>>') return `(${E(t, d - 1)} ${op} ${ri(0, 70)})`;
      return `(${E(t, d - 1)} ${op} ${E(t, d - 1)})`;
    }
    if (r < 0.52) return t.startsWith('u') ? `(${E(t, d - 1)} - ${E(t, d - 1)})` : `-${E(t, d - 1)}`;
    if (r < 0.57 && isInt) return `~${E(t, d - 1)}`;
    if (r < 0.65) return `${pick(['min', 'max'])}(${E(t, d - 1)}, ${E(t, d - 1)})`;
    if (r < 0.7) return `clamp(${E(t, d - 1)}, ${E(t, d - 1)}, ${E(t, d - 1)})`;
    if (r < 0.75) return `abs(${E(t, d - 1)})`;
    if (r < 0.85 && !isInt) return `${pick(['sqrt', 'floor', 'ceil', 'round', 'trunc'])}(${E(t, d - 1)})`;
    if (r < 0.92) { const f = fns.filter((f) => f.ret === t); if (f.length) { const g = pick(f); return `${g.name}(${g.params.map((p) => E(p, d - 1)).join(', ')})`; } }
    return `${t}(${E(pick(TYPES), d - 1)})`;
  };
  const C = (d) => { const t = pick(TYPES); return `(${E(t, d)} ${pick(['<', '<=', '>', '>=', '==', '!='])} ${E(t, d)})`; };
  const stmts = (d, n, ret) => {
    let s = '';
    for (let k = 0; k < n; k++) {
      const r = rand();
      if (d > 0 && r < 0.2) {
        s += `if ${C(2)} then\n${stmts(d - 1, 2, ret)}`;
        if (rand() < 0.5) s += `else\n${stmts(d - 1, 2, ret)}`;
        s += 'end\n';
      } else if (d > 0 && r < 0.3) {
        const t = pick(INT);
        // non-overlapping cases: increasing values
        let v = ri(-5, 5), cs = '';
        for (let c = ri(1, 4); c > 0; c--) {
          const lo = t.startsWith('u') ? Math.abs(v) : v;
          if (rand() < 0.4) { const hi = lo + ri(1, 1000); cs += `case ${lo} .. ${hi}:\n${stmts(d - 1, 1, ret)}`; v = hi + ri(1, 9); }
          else { cs += `case ${lo}:\n${stmts(d - 1, 1, ret)}`; v = lo + ri(1, 9); }
        }
        s += `switch ${t === 'int' ? `(${E(t, 1)} % 20)` : `${t}(${E('int', 1)} % 20)`}\n${cs}${rand() < 0.5 ? `else\n${stmts(d - 1, 1, ret)}` : ''}end\n`;
      } else if (ret && r < 0.35) {
        s += `return ${E(ret, 2)}\n`;
      } else {
        const t = pick(TYPES.filter((x) => x !== 'int' || rand() < 0.5));
        const v = pick(VARS[t].filter((n) => n !== 'x0'));
        s += `${v} = ${E(t, 3)}\n`;
      }
    }
    return s;
  };
  let src = `cycle 10ms
input x0 : int @ AI0
output o : int @ AO0
var i = 7
var u : uint = 3
var l : int64 = -5
var w : uint64 = 9
var f : float = 0.5
var d : double = 0.25
`;
  fns = [];
  for (let k = 0; k < 3; k++) {
    const ret = pick(TYPES), params = Array.from({ length: ri(1, 2) }, () => pick(TYPES));
    const name = `g${k}`;
    // parameters shadow nothing: p0, p1; use them through a local copy of the globals' names
    const body = stmts(1, 3, ret) + `return ${E(ret, 2)}\n`;
    const ps = params.map((p, j) => `p${j}: ${p}`).join(', ');
    // let bodies read the parameters
    const use = params.map((p, j) => `${VARS[p].find((n) => n !== 'x0')} = p${j}\n`).join('');
    src += `func ${name}(${ps}): ${ret}\n${use}${body}end\n`;
    fns.push({ name, params, ret });
  }
  src += `loop\n${stmts(3, 8, null)}o = int(i) + int(f)\nend\n`;
  return src;
}

// 1.1 random programs: arrays of every type, for loops (nested, any step,
// calls inside), indexes from expressions (often out of range), retained
// variables; C and JS run them through simulated power cycles.
function randomArrayProgram(rand) {
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const ri = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const ARR = { ai: ['int', 6], au: ['uint', 3], al: ['int64', 4], af: ['float', 5], ad: ['double', 3], ab: ['bool', 4], ri: ['int', 3], rl: ['int64', 2] };
  const SCAL = { int: ['i', 'x0', 'cnt'], uint: ['u'], int64: ['l', 'hl'], float: ['f'], double: ['d'], bool: ['p'] };
  const loopVars = [];
  const idx = () => {
    const r = rand();
    if (r < 0.3 && loopVars.length) return pick(loopVars);
    if (r < 0.5 && loopVars.length) return `${pick(loopVars)} ${pick(['+', '-', '*'])} ${ri(0, 3)}`;
    if (r < 0.7) return String(ri(0, 1)); // constant indexes must be in range
    if (r < 0.85) return `i % ${ri(2, 9)}`;
    return pick(['i', 'x0', 'cnt', 'int(u)', 'int(l)']);
  };
  const elem = (t) => {
    const names = Object.keys(ARR).filter((a) => ARR[a][0] === t);
    return names.length ? `${pick(names)}[${idx()}]` : null;
  };
  const E = (t, d) => {
    const r = rand();
    if (d <= 0 || r < 0.3) {
      const e = rand() < 0.5 ? elem(t) : null;
      if (e) return e;
      if (rand() < 0.5) return pick(SCAL[t]);
      return t === 'bool' ? pick(['true', 'false']) : t === 'float' || t === 'double' ? pick(['0.5', '-1.25', '3.0', '100.0']) : String(ri(0, 1000));
    }
    if (t === 'bool') return `(${E('int', d - 1)} ${pick(['<', '>', '==', '!='])} ${E('int', d - 1)})`;
    if (r < 0.5 && loopVars.length && t !== 'uint') return `(${E(t, d - 1)} + ${t}(${pick(loopVars)}))`;
    const ops = t === 'float' || t === 'double' ? ['+', '-', '*'] : ['+', '-', '*', '/', '%', '^'];
    return `(${E(t, d - 1)} ${pick(ops)} ${E(t, d - 1)})`;
  };
  const types = Object.keys(SCAL);
  let lv = 0;
  const stmts = (d, n) => {
    let s = '';
    for (let k = 0; k < n; k++) {
      const r = rand();
      if (d > 0 && r < 0.3) {
        const v = `k${lv++}`;
        const a = ri(-3, 6), b = ri(-3, 8), st = pick([1, 1, 2, -1, -2, 3]);
        loopVars.push(v);
        s += `for ${v} = ${a} to ${b}${st !== 1 ? ` step ${st}` : ''}\n${stmts(d - 1, ri(1, 3))}end\n`;
        loopVars.pop();
      } else if (d > 0 && r < 0.4) {
        s += `if ${E('bool', 2)} then\n${stmts(d - 1, 2)}end\n`;
      } else if (r < 0.75) {
        const t = pick(types), e = elem(t);
        if (e) s += `${e} = ${E(t, 2)}\n`;
      } else if (r < 0.85 && loopVars.length) {
        s += `cnt = cnt + 1\n`;
      } else {
        const t = pick(types), v = pick(SCAL[t].filter((x) => x !== 'x0'));
        s += `${v} = ${E(t, 2)}\n`;
      }
    }
    return s;
  };
  return `cycle 10ms
input x0 : int @ AI0
output o : int @ AO0
retain var ri : int[3] = [7, 8, 9]
retain var hl : int64 = 5
retain var rl : int64[2]
var ai : int[6] = [1, 2, 3, 4, 5, 6]
var au : uint[3]
var al : int64[4] = [-1, 2, -3, 4]
var af : float[5]
var ad : double[3] = [0.5, 1.5, 2.5]
var ab : bool[4]
var i = 3
var cnt = 0
var u : uint = 7
var l : int64 = 11
var f : float = 0.25
var d : double = 0.125
var p = false
func tot(): int
  var a = 0
  for z = 0 to 5
    a = a + ai[z]
  end
  return a
end
init
${stmts(1, 2)}end
loop
${stmts(3, 7)}i = i + 1
hl = hl + int64(tot() % 5)
o = i
end
`;
}
function jsTraceP(r, stim, n, power) {
  const io = mkIO();
  const store = new Map();
  const vm = new VM(r.image, io, undefined, { load: (k, key) => store.get(key) ?? null, save: (c, key) => store.set(key, c) });
  const lines = [];
  for (let i = 0; i <= n; i++) {
    for (const s of stim) if (s.cyc === i) (s.kind === 'DI' ? io.di : io.ai)[s.chan] = s.val;
    let boot = i === 0;
    if (power.includes(i)) { vm.saveRetained(); boot = true; }
    const res = boot ? vm.reset() : vm.cycle();
    lines.push(`${i} ${res === 'fault' ? 9 : 0} ${Array.from(vm.vars).join(' ')}`);
  }
  return lines.join('\n');
}
function cTraceP(r, stim, n, power, tag) {
  const img = join(tmp, `${tag}.tsb`), st = join(tmp, `${tag}.stim`);
  writeFileSync(img, r.image);
  writeFileSync(st, stim.map((s) => `${s.cyc} ${s.kind} ${s.chan} ${s.val}`).join('\n'));
  return execFileSync(TSRUN, [img, '-n', String(n), '-s', st, ...power.flatMap((c) => ['-p', String(c)])], { encoding: 'utf8', maxBuffer: 64 << 20 }).trim();
}

await t('functions, switch, types: compile errors', () => {
  const P = (body, decl = '') => `cycle 10ms\nvar i = 0\nvar f = 1.5\n${decl}loop\n${body}\nend\n`;
  const fn = (n, call) => `func ${n}(x: int): int\n  return ${call}\nend\n`;
  ok(/recursion is not allowed \(a → b → a\)/.test(errOf(P('i = a(1)', fn('a', 'b(x)') + fn('b', 'a(x)'))).msg), 'recursion');
  ok(/recursion is not allowed/.test(errOf(P('i = a(1)', fn('a', 'a(x - 1)'))).msg), 'self recursion');
  // a chain of 9 calls is one more than the device allows
  let chain = fn('f0', 'x');
  for (let k = 1; k <= 8; k++) chain += fn(`f${k}`, `f${k - 1}(x)`);
  ok(/too deeply \(9 levels, the device allows 8\)/.test(errOf(P('i = f8(1)', chain)).msg), 'call depth');
  ok(build(P('i = f7(1)', chain)).stats.calls === 8, '8 levels are fine');
  ok(/case 3 overlaps the case on line 6/.test(errOf(P('switch i\ncase 1 .. 5: i = 1\ncase 3: i = 2\nend')).msg), 'switch overlap');
  ok(/empty range 5..1/.test(errOf(P('switch i\ncase 5 .. 1: i = 1\nend')).msg), 'empty range');
  ok(/switch needs an integer/.test(errOf(P('switch f\ncase 1: i = 1\nend')).msg), 'switch on float');
  ok(/needs int, got float; convert with int\(x\)/.test(errOf(P('i = f')).msg), 'no silent float -> int');
  const nr = compile(P('i = g(1)', 'func g(x: int): int\n  if x > 0 then\n    return 1\n  end\nend\n'));
  ok(nr.ok && nr.warnings.some((w) => /'g' can reach its end without 'return'; it then returns 0/.test(w.msg)), 'missing return: a warning, returns 0');
  ok(/declare it as ': pwm'/.test(errOf('cycle 10ms\noutput m : int @ PWM0\nloop\nend\n').msg), 'PWM slot needs a pwm output');
  ok(/5000000000 does not fit in int/.test(errOf(P('i = 5000000000')).msg), 'literal range');
  // constant shifts take their width from where they are used
  const r = build(P('big = 1 << 40\ni = 1 << 33', 'var big : int64 = 0\n'));
  const vm = new VM(r.image, mkIO());
  vm.reset(); vm.cycle();
  const sym = (n) => r.symbols.find((x) => x.name === n).slot;
  eq([vm.vars[sym('big')], vm.vars[sym('big') + 1], vm.vars[sym('i')]], [0, 256, 2], '1 << 40 as int64, 1 << 33 as int (count & 31)');
});

await t('1.1: arrays, for loops, retain: compile errors and warnings', () => {
  const P = (body, decl = '') => `cycle 10ms\nvar i = 0\nvar f = 1.5\nvar t : int[4]\n${decl}loop\n${body}\nend\n`;
  const E = (body, decl, re, what) => { const m = errOf(P(body, decl)).msg; ok(re.test(m), `${what}: ${m}`); };
  E('i = t[4]', '', /index 4 is outside 't' \(0..3\)/, 'constant index out of range');
  E('t[-1] = 1', '', /index -1 is outside 't'/, 'negative constant index');
  E('i = t[f]', '', /array index must be int or uint, got float/, 'float index');
  E('i = t', '', /'t' is an array: use one element/, 'whole array as a value');
  E('t = 1', '', /'t' is an array: assign its elements/, 'assign whole array');
  E('i[0] = 1', '', /'i' is not an array/, 'index a scalar');
  E('i = 0', 'var z : int[0]\n', /1 to 65535 elements, not 0/, 'empty array');
  E('i = 0', 'var z : int[i]\n', /size of array 'z' must be a constant/, 'variable size');
  E('i = 0', 'var z : int[3] = [1, 2]\n', /'z' has 3 elements but the list gives 2/, 'short list');
  E('i = 0', 'var z : int = [1]\n', /'z' is not an array/, 'list for a scalar');
  E('i = 0', 'var z : int[2] = 5\n', /initial value of array 'z' is a list/, 'scalar for an array');
  E('for k = 0 to i\n  i = k\nend', '', /end of a for loop must be a constant/, 'variable bound');
  E('for k = 0 to 9 step 0\n  i = k\nend', '', /step of a for loop cannot be 0/, 'step 0');
  E('for k = 0 to 9\n  k = 1\nend', '', /variable of a for loop: it can't be changed/, 'assign the loop variable');
  E('for i = 0 to 9\n  f = 1.0\nend', '', /'i' is already declared/, 'loop variable name taken');
  E('for k = 0 to 9\n  for k = 0 to 2\n    i = k\n  end\nend', '', /'k' is already declared/, 'nested same name');
  E('i = 0', 'func g(): int\n  var z : int[2]\n  return 0\nend\n', /arrays must be declared at the top/, 'local array');
  E('retain var z = 1', '', /declare retained variables at the top/, 'retain in loop');
  E('i = 0', 'retain var big : int64[33]\n', /retained variables take 66 cells; the limit is 64/, 'too much retained');
  E('i = 0', 'retain input x : int @ AI0\n', /expected 'var' after 'retain'/, 'retain input');
  E('for k = 0 to 999999\n  for j = 0 to 999\n    i = i + j\n  end\nend', '', /one scan could run \d+ instructions \(limit 1000000\)/, 'worst case counts the passes');
  // the loop variable belongs to its loop: the name can be used again after it
  ok(build(P('for k = 0 to 3\n  t[k] = k\nend\nfor k = 3 to 0 step -1\n  i = i + t[k]\nend')).ok, 'two loops, one name');
  // 'to' and 'step' are still usable as names
  ok(build(P('to = step + 1', 'var to = 0\nvar step = 2\n')).ok, "'to' and 'step' as variable names");
  const w = (src) => compile(src).warnings.map((x) => x.msg).join('|');
  ok(/this for loop never runs \(5 to 1\)/.test(w(P('for k = 5 to 1\n  i = k\nend'))), 'empty loop warned');
  ok(/rise\(\) inside a for loop/.test(w(P('for k = 0 to 3\n  if rise(t[k] > 0) then\n    i = k\n  end\nend'))), 'rise in a loop warned');
  ok(/ton\(\) inside a for loop advances timer 'tm'/.test(w(P('for k = 0 to 3\n  if ton(tm, true, 100) then\n    i = k\n  end\nend', 'timer tm\n'))), 'timer in a loop warned');
});

await t('1.1: image version, retained layout, loop semantics', () => {
  const plain = build('cycle 10ms\nvar i = 0\nloop\n  i = i + 1\nend\n');
  eq([plain.image[2], plain.version], [2, 2], 'programs without 1.1 features stay version 2 (they run on 1.0 firmware)');
  eq(build('cycle 10ms\nvar t : int[3]\nvar i = 0\nloop\n  t[1] = 4\n  i = t[2]\nend\n').image[2], 2, 'constant indexes need no new instructions');
  const src = `cycle 10ms
retain var hours : int64 = 10
var t : int[5] = [1, 2, 3, 4, 5]
retain var sp : float[2] = [1.5, 2.5]
var s = 0
var n = 0
var back : int[4]
var j = 0
loop
  s = 0
  n = 0
  for i = 1 to 9 step 3
    n = n + 1
    s = s + i
  end
  for i = 3 to 0 step -1
    back[3 - i] = t[i]
  end
  t[j] = 100
  j = j + 1
  hours = hours + 1
end
`;
  const r = build(src);
  eq(r.image[2], 3, 'version 3');
  eq(r.retain.cells, 4, 'retained: hours (2 cells) and sp (2 floats)');
  const hours = r.symbols.find((x) => x.name === 'hours'), sp = r.symbols.find((x) => x.name === 'sp');
  eq([hours.slot, sp.slot], [r.retain.base, r.retain.base + 2], 'retained variables share one block, in order');
  ok(hours.retain && sp.retain && sp.arr === 2 && sp.cells === 2, 'symbols say retain and arr');
  const store = new Map();
  const ret = { load: (n, key) => store.get(key) ?? null, save: (c, key) => store.set(key, c) };
  const vm = new VM(r.image, mkIO(), undefined, ret);
  vm.reset();
  const v = (name, k = 0) => vm.vars[r.symbols.find((x) => x.name === name).slot + k];
  vm.cycle();
  eq([v('n'), v('s')], [3, 1 + 4 + 7], 'for 1 to 9 step 3: passes 1, 4, 7');
  eq([0, 1, 2, 3].map((k) => v('back', k)), [4, 3, 2, 1], 'step -1');
  for (let k = 0; k < 7; k++) vm.cycle();
  eq([0, 1, 2, 3, 4].map((k) => v('t', k)), [100, 100, 100, 100, 100], 't[j] for j = 0..4');
  eq(v('back', 0), 100, 'j >= 5 is out of range: the write does nothing, no fault');
  eq(vm.fault, 0);
  eq(v('hours'), 18, 'hours counted');
  ok(vm.saveRetained(), 'saved');
  ok(!vm.saveRetained(), 'not saved again while unchanged');
  const vm2 = new VM(r.image, mkIO(), undefined, ret);
  vm2.reset();
  eq(vm2.vars[hours.slot], 18, 'restored after a "power cycle"');
  eq(Array.from(vm2.vars.subarray(sp.slot, sp.slot + 2)), Array.from(vm.vars.subarray(sp.slot, sp.slot + 2)), 'sp restored');
  eq(vm2.vars[r.symbols.find((x) => x.name === 't').slot], 1, 'other variables start at their initial values');
  vm2.reset({ cold: true });
  eq(vm2.vars[hours.slot], 10, 'cold reset: initial value');
  // another layout (a retained variable renamed) does not take the saved values
  const r2 = build(src.replace(/hours/g, 'hrs'));
  ok(r2.retain.key !== r.retain.key, 'the key depends on the names');
  const vm3 = new VM(r2.image, mkIO(), undefined, ret);
  vm3.reset();
  eq(vm3.vars[r2.symbols.find((x) => x.name === 'hrs').slot], 10, 'different layout: initial values');
  // nested loops with a call inside
  const nest = build('cycle 10ms\nvar s = 0\nfunc sq(x: int): int\n  return x * x\nend\nloop\n  for a = 1 to 10\n    for b = 1 to 10\n      s = s + sq(a + b)\n    end\n  end\nend\n');
  const vmn = new VM(nest.image, mkIO());
  vmn.reset(); vmn.cycle();
  let want = 0;
  for (let a = 1; a <= 10; a++) for (let b = 1; b <= 10; b++) want += (a + b) ** 2;
  eq(vmn.vars[nest.symbols.find((x) => x.name === 's').slot], want, 'nested loops with a call');
  // the disassembler shows the new instructions
  const dis = disassemble(r.image, r.symbols, r.lineMap, r.functions);
  ok(/JBACK +-> \d+/.test(dis) && /STX +\[\d+\] back\[4\]/.test(dis) && /; retain \[/.test(dis), 'disassembly');
});

await t('image header: features, functions, call depth', () => {
  const feat = (decl, body) => build(`cycle 10ms\n${decl}loop\n${body}\nend\n`).image[13];
  eq(feat('var i = 0\n', 'i = i + 1'), 0, 'plain int program needs nothing');
  eq(feat('var l : int64 = 0\n', 'l = l + 1'), 1, 'int64');
  eq(feat('var f = 0.5\n', 'f = f * 2.0'), 2, 'float');
  eq(feat('var d : double = 0.5\n', 'd = d * 2.0'), 4, 'double');
  eq(feat('var f = 0.5\n', 'f = sin(f)'), 2 | 8, 'float + math');
  eq(feat('var f = 0.5\n', 'f = sqrt(2.0)'), 2, 'math on constants is folded: no math library needed');
  const r = build('cycle 10ms\nvar i = 0\nfunc a(x: int): int\n  return x + 1\nend\nfunc b(x: int): int\n  return a(x) * 2\nend\nfunc unused(x: int): int\n  return x\nend\nloop\n  i = b(i)\nend\n');
  eq([r.image[14], r.image[15], r.functions.map((f) => f.name)], [2, 2, ['a', 'b']], 'unused functions are not linked');
});

await t('PWM output: duty and frequency reach the IO layer', () => {
  const r = build('cycle 10ms\ninput x : int @ AI0\noutput m : pwm @ PWM1\ninit\n  pwm_freq(m, 25000)\nend\nloop\n  m = x\nend\n');
  const writes = [];
  const vm = new VM(r.image, { read: () => 640, write: (k, c, v, hz) => writes.push([k, c, v, hz]) }, { ch: [8, 8, 4, 4, 2] });
  vm.reset(); vm.cycle();
  eq(writes.filter((w) => w[0] === IO.PWM).pop(), [IO.PWM, 1, 640, 25000]);
  ok(/PWM1 does not exist on board 'b' \(it has 1 PWM\)/.test(compile('cycle 10ms\noutput m : pwm @ PWM1\nloop\nend\n', { name: 'b', DI: 1, DO: 1, AI: 1, AO: 1, PWM: 1 }).errors[0]?.msg), 'slot count');
});

await t('named slots (BOOT, LED_R …) come from the board profile', () => {
  const c6 = boardByName('ESP32-C6 (IDF port)'), c3 = boardByName('ESP32-C3 (IDF port)');
  const src = 'program t\ncycle 10ms\ninput b : bool @ BOOT\noutput r : int @ LED_R\nloop\n  r = 0\nend\n';
  const io = (r) => r.symbols.filter((s) => s.io !== undefined).map((s) => [s.name, s.slotName, s.alias]);
  eq(io(compile(src, c6)), [['b', 'DI4', 'BOOT'], ['r', 'AO2', 'LED_R']]);
  eq(io(compile(src, c3)), [['b', 'DI2', 'BOOT'], ['r', 'AO1', 'LED_R']]);
  ok(/'BOOT' is not an IO slot on board 'Generic'/.test(compile(src).errors[0].msg), 'unknown on Generic');
  ok(/AO2 is already used by 'r'/.test(compile(src.replace('loop', 'output x : int @ AO2\nloop'), c6).errors[0]?.msg), 'same pin twice');
  ok(/must use a DO slot, not BOOT \(DI4\)/.test(compile('program t\ncycle 10ms\noutput b : bool @ BOOT\nloop\nend\n', c6).errors[0]?.msg), 'wrong kind');
  eq(matchBoard([5, 4, 4, 5, 2], BOARDS[0]).name, 'ESP32-C6 (IDF port)', 'device counts pick the profile');
  eq(matchBoard([5, 4, 4, 5], BOARDS[0]), null, 'old firmware without PWM slots');
  eq(matchBoard([9, 9, 9, 9, 0], BOARDS[0]), null);
});

await t('IDE board profiles match the ESP-IDF pin tables (board.h), pin for pin', () => {
  const h = readFileSync(join(root, 'ports/esp-idf/main/board.h'), 'utf8');
  const targets = { ESP32: 'ESP32 (IDF port)', ESP32S3: 'ESP32-S3 (IDF port)', ESP32C3: 'ESP32-C3 (IDF port)', ESP32C6: 'ESP32-C6 (IDF port)' };
  for (const [t, name] of Object.entries(targets)) {
    const part = h.split(/#(?:el)?if CONFIG_IDF_TARGET_/).find((x) => x.startsWith(t + '\n'));
    ok(part, `no ${t} section`);
    const list = (re) => { const m = re.exec(part); return m ? m[1].split(',').map((x) => x.trim()).filter(Boolean) : []; };
    const pins = (k) => (k === 'PWM' ? list(/#define PWM_PIN_LIST ([\d, ]+)/) : list(new RegExp(`${k}_PINS\\[\\] = \\{([^}]*)\\}`)));
    const b = boardByName(name);
    const rgb = pins('RGB').length ? 3 : 0, dac = pins('DAC');
    for (const k of ['DI', 'DO', 'AI', 'AO', 'PWM']) {
      // the DAC pins are the AO slots after AO_PINS, then the RGB LED
      const want = [...pins(k).map((n) => `GPIO${n}`), ...(k === 'AO' ? dac.map((n) => `GPIO${n} (DAC)`) : [])];
      eq(b.pins[k].slice(0, want.length), want, `${name} ${k}`);
      eq(b[k], want.length + (k === 'AO' ? rgb : 0), `${name} ${k} count`);
    }
    dac.forEach((n, i) => eq(b.aliases[`DAC${i}`], `AO${pins('AO').length + i}`, `${name} DAC${i}`));
    if (!dac.length) ok(!b.aliases.DAC0, `${name} has no DAC`);
    // BOOT is the last DI; the LED is the three AO slots after the PWM ones
    eq(b.aliases.BOOT, `DI${b.DI - 1}`, `${name} BOOT`);
    if (rgb) eq([b.aliases.LED_R, b.aliases.LED_B], [`AO${pins('AO').length + dac.length}`, `AO${pins('AO').length + dac.length + 2}`], `${name} LED`);
    else ok(!b.aliases.LED_R, `${name} has no RGB LED`);
  }
});

await t('I/O expander profiles: the base board plus XI/XO/XA slots, on the firmware\'s I2C pins', () => {
  const h = readFileSync(join(root, 'ports/esp-idf/main/board.h'), 'utf8');
  const ino = readFileSync(join(root, 'runtime/examples/tinyscan_basic/tinyscan_basic.ino'), 'utf8');
  const xio = readFileSync(join(root, 'runtime/src/ts_xio.h'), 'utf8');
  const n = (k) => Number(new RegExp(`#define TS_XIO_${k} (\\d+)`).exec(xio)[1]);
  eq([n('DI'), n('DO'), n('AI')], [XIO.DI, XIO.DO, XIO.AI], 'slot counts');
  const espPins = (t) => {
    const part = h.split(/#(?:el)?if CONFIG_IDF_TARGET_/).find((x) => x.startsWith(t + '\n'));
    return ['SDA', 'SCL'].map((k) => `GPIO${new RegExp(`#define XIO_${k} (\\d+)`).exec(part)?.[1]}`);
  };
  const picoPins = ['SDA', 'SCL'].map((k) => `GP${new RegExp(`#define XIO_${k} (\\d+)`).exec(ino)?.[1]}`);
  const want = {
    'ESP32-C6 + I/O expander': ['ESP32-C6 (IDF port)', espPins('ESP32C6')],
    'ESP32-S3 + I/O expander': ['ESP32-S3 (IDF port)', espPins('ESP32S3')],
    'RP2040 Pico + I/O expander': ['RP2040 Pico', picoPins],
    'RP2350 Pico 2 + I/O expander': ['RP2350 Pico 2', picoPins],
    'YD-RP2040 + I/O expander': ['YD-RP2040', picoPins],
  };
  eq(BOARDS.filter((b) => b.expander).map((b) => b.name).sort(), Object.keys(want).sort(), 'one profile per board with expander pins');
  for (const [name, [baseName, [sda, scl]]] of Object.entries(want)) {
    const b = boardByName(name), base = boardByName(baseName);
    eq([b.expander.base, b.expander.sda, b.expander.scl], [baseName, sda, scl], `${name} I2C pins`);
    for (const k of ['DI', 'DO', 'AI']) {
      eq(b[k], base[k] + XIO[k], `${name} ${k} count`);
      eq(b.pins[k].length, b[k], `${name} ${k} pins`);
    }
    for (const k of ['AO', 'PWM']) eq(b[k], base[k], `${name} ${k}`);
    for (const [x, k] of [['XI', 'DI'], ['XO', 'DO'], ['XA', 'AI']]) eq(b.aliases[`${x}0`], `${k}${base[k]}`, `${name} ${x}0`);
    eq(matchBoard(KINDS.map((k) => b[k]), b).name, name, `${name}: the device's counts pick it`);
    eq(matchBoard(KINDS.map((k) => base[k]), b).name, baseName, `${name}: without the expander, the plain board`);
    eq(matchBoard(KINDS.map((k) => b[k]), base).name, name, `${name}: plain board selected, the device has the expander`);
    // a DI slot on an I2C pin has lost its name (BOOT on the C6)
    for (const [alias, slot] of Object.entries(b.aliases)) ok(!/I2C/.test(b.pins[slot.replace(/\d+$/, '')]?.[Number(/\d+$/.exec(slot)[0])] ?? ''), `${name} ${alias} on an I2C pin`);
  }
  eq(boardByName('ESP32-C6 + I/O expander').aliases.BOOT, undefined, 'C6: BOOT is SCL');
  eq(boardByName('ESP32-S3 + I/O expander').aliases.BOOT, 'DI4', 'S3 keeps BOOT');
  // the IDF port and the sketch: slots after their own, counted only with the expander
  const main = readFileSync(join(root, 'ports/esp-idf/main/main.c'), 'utf8');
  ok(/n_ch\[TS_IO_DI\] = \(uint8_t\)\(N_DI \+ N_XDI\)/.test(main) && /n_ch\[TS_IO_DI\] = \(uint8_t\)\(COUNT\(DI_PINS\) \+ N_XDI\)/.test(ino), 'DI counts');
  const r = compile('program t\ncycle 100ms\ninput a : bool @ XI7\ninput x : int @ XA3\noutput q : bool @ XO7\nloop\n  q = a and x > 500\nend\n', boardByName('RP2040 Pico + I/O expander'));
  ok(r.ok, JSON.stringify(r.errors));
  ok(/'XI7' is not an IO slot/.test(compile('program t\ncycle 100ms\ninput a : bool @ XI7\nloop\nend\n', boardByName('RP2040 Pico')).errors[0]?.msg), 'plain Pico has no XI7');
});

await t('IDE board profiles match the STM32/GD32 pin tables (board.h), pin for pin', () => {
  const h = readFileSync(join(root, 'ports/stm32/board.h'), 'utf8');
  const list = (re) => re.exec(h)[1].split(',').map((x) => x.trim()).filter(Boolean)
    .map((p) => /^P([A-C])\((\d+)\)$/.exec(p)).map((m) => `P${m[1]}${m[2]}`);
  const want = {
    DI: list(/DI_PINS\[\] = \{([^}]*)\}/), DO: list(/DO_PINS\[\] = \{([^}]*)\}/),
    AI: list(/AI_PINS\[\] = \{([^}]*)\}/), AO: list(/AO_PINS\[\] = \{([^}]*)\}/),
    PWM: [...h.slice(h.indexOf('PWM_OUT[]')).split('};')[0].matchAll(/\{ (P[A-C]\(\d+\)),/g)].map((m) => m[1].replace(/\((\d+)\)/, '$1')),
  };
  ok(want.PWM.length === 3, 'PWM table parsed');
  for (const name of ['STM32F103 Blue Pill', 'GD32F303']) {
    const b = boardByName(name);
    for (const k of ['DI', 'DO', 'AI', 'AO', 'PWM']) { eq(b.pins[k], want[k], `${name} ${k}`); eq(b[k], want[k].length); }
    eq(b.aliases.LED, 'DO0', `${name} LED`);
  }
  eq(matchBoard([4, 4, 4, 4, 3], BOARDS[0]).name, 'STM32F103 Blue Pill', 'device counts pick the profile');
  eq(matchBoard([4, 4, 4, 4, 3], boardByName('GD32F303')).name, 'GD32F303', 'the selected one when several fit');
});

await t('IDE board profiles match the Arduino sketch, pin for pin', () => {
  const ino = readFileSync(join(root, 'runtime/examples/tinyscan_basic/tinyscan_basic.ino'), 'utf8');
  // the tables per #if branch: YD-RP2040, Pico, then ESP8266 (#elif), then the Uno after #else
  const at = (m) => ino.indexOf(m);
  const yd = ino.slice(at('#if defined(ARDUINO_YD_RP2040)'), at('#elif defined(ARDUINO_ARCH_RP2040)'));
  const pico = ino.slice(at('#elif defined(ARDUINO_ARCH_RP2040)'), at('#elif defined(ARDUINO_ARCH_ESP8266)'));
  const e8266 = ino.slice(at('#elif defined(ARDUINO_ARCH_ESP8266)'), at('#else'));
  const uno = ino.slice(at('#else'));
  const list = (part, k) => /\{([^}]*)\}/.exec(part.slice(part.indexOf(`${k}_PINS`)))[1].split(',').map((x) => x.trim());
  for (const [part, name, fmt] of [[uno, 'Arduino Uno', (p) => (p.startsWith('A') ? p : `D${p}`)], [pico, 'RP2040 Pico', (p) => `GP${p}`], [pico, 'RP2350 Pico 2', (p) => `GP${p}`],
    [e8266, 'ESP8266 (D1 mini)', (p) => (p.startsWith('A') ? p : `GPIO${p}`)]]) {
    const b = boardByName(name);
    for (const k of ['DI', 'DO', 'AI', 'AO']) eq(b.pins[k], list(part, k).map(fmt), `${name} ${k}`);
    eq(b.PWM, 0, `${name} has no PWM slots`);
  }
  // YD-RP2040: the Pico's header pins plus the USR key, and the WS2812 on
  // RGB_PIN as three AO slots after the AO pins (red, green, blue)
  {
    const b = boardByName('YD-RP2040'), fmt = (p) => `GP${p}`, rgbPin = /#define RGB_PIN (\d+)/.exec(yd)?.[1];
    for (const k of ['DI', 'DO', 'AI']) eq(b.pins[k], list(yd, k).map(fmt), `YD-RP2040 ${k}`);
    eq(b.pins.AO, [...list(yd, 'AO').map(fmt), ...Array(3).fill(`RGB LED (GP${rgbPin})`)], 'YD-RP2040 AO');
    eq([rgbPin, b.aliases.KEY, b.pins.DI[8], b.aliases.LED, b.pins.DO[7]], ['23', 'DI8', 'GP24', 'DO7', 'GP25'], 'YD-RP2040 parts');
    eq([b.aliases.LED_R, b.aliases.LED_G, b.aliases.LED_B], ['AO4', 'AO5', 'AO6'], 'YD-RP2040 RGB slots');
    eq(b.PWM, 0, 'YD-RP2040 has no PWM slots');
    // the sketch adds the RGB slots to the AO count, and only on boards with RGB_PIN
    ok(/n_ch\[TS_IO_AO\] = COUNT\(AO_PINS\) \+ N_RGB/.test(ino), 'AO count includes N_RGB');
    ok(!/RGB_PIN/.test(pico) && !/RGB_PIN/.test(uno.slice(0, uno.indexOf('#endif'))), 'RGB_PIN only on the YD-RP2040');
  }
  // the ESP8266's LED (DO3) is active-low: DO_INVERT has bit 3, and only there
  eq(/#define DO_INVERT (0x[0-9a-f]+)u/i.exec(e8266)?.[1], '0x8', 'ESP8266 DO_INVERT');
  eq(boardByName('ESP8266 (D1 mini)').aliases.LED, 'DO3', 'ESP8266 LED slot');
});

await t('sketch: the WS2812 PIO program makes the WS2812 waveform (simulated cycle by cycle)', () => {
  const ino = readFileSync(join(root, 'runtime/examples/tinyscan_basic/tinyscan_basic.ino'), 'utf8');
  const code = /ws2812_code\[\] = \{([^}]*)\}/.exec(ino)[1].split(',').map((x) => Number(x.trim()));
  // the configuration the sketch gives the state machine
  ok(/sm_config_set_sideset\(&c, 1, false, false\)/.test(ino), 'one side-set pin, not optional');
  ok(/sm_config_set_out_shift\(&c, false, true, 24\)/.test(ino), 'shift left (MSB first), autopull at 24 bits');
  ok(/800000\.0f \* 10\.0f/.test(ino), '10 cycles a bit at 800 kHz');
  ok(/\(\(g << 16\) \| \(r << 8\) \| b\) << 8/.test(ino), 'GRB in the top 24 bits');
  // an RP2040 PIO state machine, for the instructions this program uses
  // (JMP, OUT, MOV; side-set 1 bit + 4 delay bits), program loaded at 0
  const run = (words, cycles) => {
    let pc = 0, x = 0, y = 0, osr = 0, shifted = 32, pin = 0, delay = 0;
    const fifo = [...words], wave = [];
    for (let c = 0; c < cycles; c++) {
      if (delay) { delay--; wave.push(pin); continue; }
      const ins = code[pc], op = ins >>> 13, side = (ins >>> 12) & 1, dly = (ins >>> 8) & 15;
      pin = side; // side-set happens even while the instruction stalls
      let next = (pc + 1) % code.length, stall = false;
      if (op === 3) { // OUT dest, n (autopull: refill before shifting when the OSR is spent)
        if (shifted >= 24) { if (!fifo.length) stall = true; else { osr = fifo.shift() >>> 0; shifted = 0; } }
        if (!stall) {
          const n = ins & 31 || 32, v = osr >>> (32 - n);
          osr = (osr << n) >>> 0; shifted += n;
          ok(((ins >>> 5) & 7) === 1, 'OUT to X'); x = v;
        }
      } else if (op === 0) { // JMP cond, addr
        const cond = (ins >>> 5) & 7, addr = ins & 31;
        ok(cond === 0 || cond === 1, `jump condition ${cond}`);
        if (cond === 0 || (cond === 1 && x === 0)) next = addr;
      } else if (op === 5) { // MOV (here mov y, y: a nop)
        ok((ins & 0xff) === 0x42, 'MOV y, y'); y = y | 0;
      } else throw new Error(`instruction 0x${ins.toString(16)}`);
      wave.push(pin);
      if (stall) continue;
      pc = next; delay = dly;
    }
    return wave;
  };
  // green 0xA5, red 0x0F, blue 0xC3: each bit is 10 cycles, a 1 high for 7, a 0 for 2
  const g = 0xa5, r = 0x0f, b = 0xc3, word = ((g << 16) | (r << 8) | b) << 8;
  const wave = run([word], 400);
  const rises = [];
  for (let i = 1; i < wave.length; i++) if (wave[i] && !wave[i - 1]) rises.push(i);
  eq(rises.length, 24, 'one pulse a bit');
  const bits = rises.map((i, k) => { let h = 0; while (wave[i + h]) h++; ok(k === 23 || rises[k + 1] - i === 10, `bit ${k}: 10 cycles`); return h; });
  ok(bits.every((h) => h === 2 || h === 7), `high times ${[...new Set(bits)]}`);
  const sent = bits.map((h) => (h === 7 ? 1 : 0)).join('');
  eq(sent, [g, r, b].map((v) => v.toString(2).padStart(8, '0')).join(''), 'GRB, MSB first');
  ok(wave.slice(rises[23] + 7).every((v) => v === 0), 'the line stays low after the last bit (latch)');
  // at 800 kHz x 10: 0.25 us and 0.875 us high, inside the WS2812's 0.2-0.5 and 0.55-1.0 us (WS2812B datasheet)
  eq([2 / 8, 7 / 8], [0.25, 0.875], 'high times in us');
});

await t('one version everywhere: IDE, package.json, Arduino library, changelog, docs', async () => {
  const { VERSION } = await import('../ide/js/version.js');
  ok(/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(VERSION), 'semver');
  eq(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, VERSION, 'package.json');
  eq(/^version=(.*)$/m.exec(readFileSync(join(root, 'runtime/library.properties'), 'utf8'))[1], VERSION, 'library.properties');
  eq(/^## (\S+)/m.exec(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'))[1], VERSION, 'latest CHANGELOG entry');
  eq(/\*\*Version (\S+)\*\*/.exec(readFileSync(join(root, 'README.md'), 'utf8'))[1], VERSION, 'README');
  for (const d of ['INSTALL', 'USER_GUIDE', 'LANGUAGE']) {
    eq(/^For TinyScan (\d+\.\d+\.\d+(?:-[\w.]+)?)\./m.exec(readFileSync(join(root, `docs/${d}.md`), 'utf8'))?.[1], VERSION, `docs/${d}.md`);
  }
});

await t('no two files differ only in letter case (Windows and macOS checkouts)', () => {
  const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  const seen = new Map();
  for (const f of files) {
    const k = f.toLowerCase();
    ok(!seen.has(k), `${f} and ${seen.get(k)} clash on a case-insensitive file system`);
    seen.set(k, f);
  }
});

await t('docs/IO_MAP.md is up to date (node tools/gen-io-doc.mjs)', async () => {
  const { ioMapDoc } = await import('../tools/gen-io-doc.mjs');
  eq(readFileSync(join(root, 'docs/IO_MAP.md'), 'utf8'), ioMapDoc());
});

await t('docs/WIRING.md and its schematics are up to date (node tools/gen-wiring.mjs)', async () => {
  const { wiringFiles } = await import('../tools/gen-wiring.mjs');
  for (const [f, c] of Object.entries(wiringFiles())) eq(readFileSync(join(root, f), 'utf8'), c, f);
});

await t('the programs in docs/WIRING.md compile cleanly', () => {
  const md = readFileSync(join(root, 'docs/WIRING.md'), 'utf8');
  const blocks = [...md.matchAll(/```tinyscan\n([\s\S]*?)```/g)].map((m) => m[1]);
  ok(blocks.length >= 3, `only ${blocks.length} examples`);
  for (const b of blocks) {
    const r = compile(b);
    ok(r.ok, JSON.stringify(r.errors));
    ok(!r.warnings.filter((x) => !/never read/.test(x.msg)).length, JSON.stringify(r.warnings));
  }
});

await (await import('./ai_tests.mjs')).aiTests({ t, eq, ok, root });
await (await import('./hvac_tests.mjs')).hvacTests({ t, eq, ok, cTrace, jsTrace });
await (await import('./hvac_examples_tests.mjs')).hvacExampleTests({ t, eq, ok, root });
await (await import('./struct_tests.mjs')).structTests({ t, eq, ok, cTrace, jsTrace });

if (haveHost) {
  await t('C VM == JS VM on the examples', () => {
    const rand = rng(42);
    for (const f of ['blink', 'heater', 'conveyor', 'fan', 'rgb']) {
      const r = compile(readFileSync(join(root, 'ide/examples', `${f}.tsn`), 'utf8'), EXAMPLE_BOARD[f]);
      ok(r.ok, f);
      const stim = randomStim(r, 400, rand);
      eq(cTrace(r, stim, 400, f), jsTrace(r, stim, 400), f);
    }
  });

  await t('C VM == JS VM on the HVAC examples (air handlers, rooftop, fan coil, chiller plants), with power cuts', () => {
    const rand = rng(77);
    for (const f of ['ahu', 'chiller', 'ahu_opt', 'rtu', 'fcu', 'chiller2']) {
      const r = compile(readFileSync(join(root, 'ide/examples', `${f}.tsn`), 'utf8'));
      ok(r.ok, f);
      // slow random inputs, so the controllers and stages really move
      const stim = randomStim(r, 3000, rand).filter((s) => s.cyc % 50 === 0);
      eq(cTraceP(r, stim, 3000, [1200, 2100], f), jsTraceP(r, stim, 3000, [1200, 2100]), f);
    }
  });

  await t('C VM == JS VM: timers saturate at extreme presets (no overflow)', () => {
    const r = build(`cycle 65535ms
input pt : int @ AI0
input x : bool @ DI0
output a : bool @ DO0
output b : bool @ DO1
output c : bool @ DO2
timer t0, t1, t2
loop
  a = ton(t0, x, pt)
  b = tof(t1, x, pt)
  c = blink(t2, pt)
end
`);
    const stim = [];
    const pts = [2147483647, -2147483648, 2147483646, 65535, 65534, 1, 0, -1, 131070, 2147418112];
    pts.forEach((v, k) => {
      stim.push({ cyc: k * 40, kind: 'AI', chan: 0, val: v });
      for (let i = 0; i < 40; i += 7) stim.push({ cyc: k * 40 + i, kind: 'DI', chan: 0, val: (i / 7) & 1 });
    });
    eq(cTrace(r, stim, 400, 'timers'), jsTrace(r, stim, 400));
  });

  await t('math library: C (libm) and JS agree within 2 ulp', () => {
    const FN = ['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'exp', 'ln', 'log10'];
    let src = 'cycle 10ms\ninput x0 : int @ AI0\nvar a : double = 0.0\nvar b : float = 0.0\n';
    for (const f of FN) src += `var ${f}_d : double = 0.0\nvar ${f}_f : float = 0.0\n`;
    src += 'var pw_d : double = 0.0\nvar pw_f : float = 0.0\nvar at_d : double = 0.0\nvar at_f : float = 0.0\nloop\n  a = double(x0) / 1000.0\n  b = float(x0) / 1000.0\n';
    for (const f of FN) src += `  ${f}_d = ${f}(a)\n  ${f}_f = ${f}(b)\n`;
    src += '  pw_d = pow(abs(a), 1.7)\n  pw_f = pow(abs(b), 1.7)\n  at_d = atan2(a, 0.3)\n  at_f = atan2(b, 0.3)\nend\n';
    const r = build(src);
    const stim = [];
    for (let i = 0; i <= 120; i++) stim.push({ cyc: i, kind: 'AI', chan: 0, val: Math.round(Math.sin(i * 7.3) * 4000) });
    const rows = (txt) => txt.split('\n').map((l) => l.split(' ').slice(2).map(Number));
    const c = rows(cTrace(r, stim, 120, 'math')), j = rows(jsTrace(r, stim, 120));
    let worst = 0;
    for (const s of r.symbols.filter((s) => s.kind === 'var')) {
      const t = s.type === 'double' ? T.F64 : T.F32, eps = s.type === 'double' ? 2 ** -52 : 2 ** -23;
      for (let i = 0; i < c.length; i++) {
        const cv = fromCells(t, c[i][s.slot], c[i][s.slot + 1]), jv = fromCells(t, j[i][s.slot], j[i][s.slot + 1]);
        if (Object.is(cv, jv) || (Number.isNaN(cv) && Number.isNaN(jv))) continue;
        const ulps = Math.abs(cv - jv) / (eps * Math.max(Math.abs(jv), 2 ** -1000));
        worst = Math.max(worst, ulps);
        ok(ulps <= 2, `${s.name} cycle ${i}: C ${cv}, JS ${jv} (${ulps.toFixed(1)} ulp)`);
      }
    }
  });

  await t('C VM == JS VM on 300 random typed programs (int64, uint, float, double, func, switch)', () => {
    const rand = rng(777);
    for (let k = 0; k < 300; k++) {
      const src = randomTypedProgram(rand);
      const r = compile(src);
      if (!r.ok) throw new Error(`generator made a bad program: ${r.errors[0].msg} (line ${r.errors[0].line})\n${src}`);
      const stim = randomStim(r, 40, rand);
      const c = cTrace(r, stim, 40, 'trand');
      const j = jsTrace(r, stim, 40);
      if (c !== j) { writeFileSync(join(tmp, 'tfail.tsn'), src); throw new Error(`mismatch on program ${k} (saved ${join(tmp, 'tfail.tsn')})`); }
    }
  });

  await t('C VM == JS VM on 300 random programs', () => {
    const rand = rng(1234);
    for (let k = 0; k < 300; k++) {
      const src = randomProgram(rand);
      const r = compile(src);
      if (!r.ok) throw new Error(`generator made a bad program: ${r.errors[0].msg}\n${src}`);
      const stim = randomStim(r, 60, rand);
      const c = cTrace(r, stim, 60, 'rand');
      const j = jsTrace(r, stim, 60);
      if (c !== j) { writeFileSync(join(tmp, 'fail.tsn'), src); throw new Error(`mismatch on program ${k} (saved ${join(tmp, 'fail.tsn')})`); }
    }
  });

  await t('C verifier agrees with JS verifier on corrupted images', () => {
    const rand = rng(7);
    const base = build(readFileSync(join(root, 'ide/examples/conveyor.tsn'), 'utf8'));
    for (let k = 0; k < 300; k++) {
      const img = Uint8Array.from(base.image);
      const at = HEADER_OR_CODE(base, rand);
      img[at] = Math.floor(rand() * 256);
      const c = crc32(img, img.length - 4);
      img.set([c & 0xff, (c >>> 8) & 0xff, (c >>> 16) & 0xff, c >>> 24], img.length - 4);
      let js = 0;
      try { new VM(img, mkIO(), { vars: 4096, stack: 255, ch: [255, 255, 255, 255] }); } catch (e) { js = e.code; }
      const p = join(tmp, 'bad.tsb');
      writeFileSync(p, img);
      const out = spawnSync(TSRUN, [p, '-n', '0'], { encoding: 'utf8' }).stdout;
      const cc = /load error (\d+)/.exec(out);
      eq(cc ? Number(cc[1]) : 0, js, `corrupt byte ${at}`);
    }
    function HEADER_OR_CODE(r, rand) { return 2 + Math.floor(rand() * (r.image.length - 6)); }
  });

  await t('C VM == JS VM on 300 random 1.1 programs (arrays, for loops, retained variables, power cycles)', () => {
    const rand = rng(4242);
    let restored = 0;
    for (let k = 0; k < 300; k++) {
      const src = randomArrayProgram(rand);
      const r = compile(src);
      if (!r.ok) throw new Error(`generator made a bad program: ${r.errors[0].msg} (line ${r.errors[0].line})\n${src}`);
      if (r.image[2] !== 3) throw new Error('expected version 3');
      const stim = randomStim(r, 30, rand);
      const power = [5 + Math.floor(rand() * 10), 18 + Math.floor(rand() * 10)];
      const c = cTraceP(r, stim, 30, power, 'arand');
      const j = jsTraceP(r, stim, 30, power);
      if (c !== j) { writeFileSync(join(tmp, 'afail.tsn'), src); throw new Error(`mismatch on program ${k}, power cycles ${power} (saved ${join(tmp, 'afail.tsn')})`); }
      // retained values really came back (hl starts at 5 and only grows by 0..4 per scan)
      const hl = r.symbols.find((x) => x.name === 'hl').slot;
      const at = j.split('\n')[power[0]].split(' ').slice(2).map(Number);
      if (at[hl] !== 5) restored++;
    }
    ok(restored > 200, `retained values restored in only ${restored} of 300 programs`);
  });

  await t('C verifier agrees with JS verifier on corrupted 1.1 images', () => {
    const rand = rng(99);
    const base = build('cycle 10ms\nretain var h : int64 = 1\nvar t : int[4]\nvar d : double[2]\nvar s = 0\nloop\n  for i = 0 to 3\n    t[i] = t[i] + i\n    s = s + t[s % 5]\n  end\n  d[s % 3] = 1.5\n  h = h + 1\nend\n');
    for (let k = 0; k < 400; k++) {
      const img = Uint8Array.from(base.image);
      const at = 2 + Math.floor(rand() * (img.length - 6));
      img[at] = rand() < 0.3 ? img[at] ^ (1 << Math.floor(rand() * 8)) : Math.floor(rand() * 256);
      const c = crc32(img, img.length - 4);
      img.set([c & 0xff, (c >>> 8) & 0xff, (c >>> 16) & 0xff, c >>> 24], img.length - 4);
      let js = 0;
      try { new VM(img, mkIO(), { vars: 4096, stack: 255, ch: [255, 255, 255, 255] }); } catch (e) { js = e.code; }
      const p = join(tmp, 'bad3.tsb');
      writeFileSync(p, img);
      const out = spawnSync(TSRUN, [p, '-n', '3'], { encoding: 'utf8' }).stdout;
      const cc = /load error (\d+)/.exec(out);
      eq(cc ? Number(cc[1]) : 0, js, `corrupt byte ${at}`);
      if (!js) { // it loads: C and JS must still run it the same way
        const r = { image: img };
        eq(cTraceP(r, [], 3, [2], 'bad3r'), jsTraceP(r, [], 3, [2]), `run after corrupting byte ${at}`);
      }
    }
  });

  await t('retained values are saved once settled, at most once per interval', () => {
    const r = compile(`program rd
cycle 100ms
input knob : int @ AI0
input count : bool @ DI0
retain var sp : int
retain var n : int
loop
  sp = knob
  if count then
    n = n + 1
  end
end
`);
    ok(r.ok, JSON.stringify(r.errors));
    const img = join(tmp, 'rd.tsb'), ex = join(tmp, 'rdt');
    writeFileSync(img, r.image);
    execFileSync('cc', ['-std=c99', '-O2', '-Wall', '-Wextra', '-Werror', '-Iruntime/src', 'tests/c/retain_delay_test.c',
      'runtime/src/ts_runtime.c', 'runtime/src/tinyscan_vm.c', '-lm', '-o', ex], { cwd: root });
    const o = execFileSync(ex, [img], { encoding: 'utf8' });
    ok(/^ok:/.test(o), o);
  });

  await t('I/O expander driver (MCP23017 + ADS1115) against simulated chips, with faults', () => {
    const ex = join(tmp, 'xio');
    execFileSync('cc', ['-std=c99', '-O2', '-Wall', '-Wextra', '-Werror', '-Wconversion', '-Iruntime/src', 'tests/c/xio_test.c',
      'runtime/src/ts_xio.c', '-o', ex], { cwd: root });
    const o = execFileSync(ex, { encoding: 'utf8' });
    ok(/xio ok/.test(o), o);
    // the sketch with it (as on a Pico), behind a simulated Wire bus
    const xo = join(tmp, 'xio.o'), vo = join(tmp, 'xvm.o'), sx = join(tmp, 'sxt');
    execFileSync('cc', ['-std=c99', '-O2', '-c', '-Iruntime/src', 'runtime/src/ts_xio.c', '-o', xo], { cwd: root });
    execFileSync('cc', ['-std=c99', '-O2', '-c', '-Iruntime/src', 'runtime/src/tinyscan_vm.c', '-o', vo], { cwd: root });
    execFileSync('c++', ['-std=c++11', '-O2', '-DXIO_SDA=0', '-DXIO_SCL=1', '-Wall', '-Wextra', '-Werror', '-Itests/c/arduino', '-Iruntime/src',
      'tests/c/sketch_xio_test.cpp', xo, vo, '-lm', '-o', sx], { cwd: root });
    const so = execFileSync(sx, { encoding: 'utf8' });
    ok(/^ok: sketch with the I\/O expander/.test(so), so);
  });

  await t('the flash log and the Arduino EEPROM ring keep retained values through power cuts', () => {
    const cc = (args, out) => execFileSync('cc', [...args, '-o', out], { cwd: root, encoding: 'utf8' });
    const ex1 = join(tmp, 'rlt');
    // memory-mapped flash (STM32, RP2040), and read through a function at a flash offset (ESP8266)
    for (const v of [['-DRT_MAPPED'], [], ['-DPAGE=4096u', '-DNPAGES=8u']]) {
      cc(['-std=c99', '-O2', '-Wall', '-Wextra', '-Werror', ...v, '-Iruntime/src', 'tests/c/retain_log_test.c', 'runtime/src/tinyscan_vm.c', '-lm'], ex1);
      const o1 = execFileSync(ex1, { encoding: 'utf8' });
      ok(/^ok: 20000 saves, \d{3,} power cuts/.test(o1), `${v.join(' ')}: ${o1}`);
    }
    // the sketch, as on an Uno (16 retained cells)
    const vm = join(tmp, 'vm16.o'), rt = join(tmp, 'rt16.o'), ex2 = join(tmp, 'srt');
    execFileSync('cc', ['-std=c99', '-O2', '-DTS_RETAIN_MAX=16u', '-c', '-Iruntime/src', 'runtime/src/tinyscan_vm.c', '-o', vm], { cwd: root });
    execFileSync('cc', ['-std=c99', '-O2', '-DTS_RETAIN_MAX=16u', '-c', '-Iruntime/src', 'runtime/src/ts_runtime.c', '-o', rt], { cwd: root });
    execFileSync('c++', ['-std=c++11', '-O2', '-DTS_RETAIN_MAX=16u', '-Wall', '-Wextra', '-Werror', '-Itests/c/arduino', '-Iruntime/src', 'tests/c/sketch_retain_test.cpp', vm, rt, '-o', ex2], { cwd: root });
    const o2 = execFileSync(ex2, { encoding: 'utf8' });
    ok(/^ok: 20000 saves, \d{3,} power cuts, 7 slots of 80 bytes/.test(o2), o2);
    // the sketch, as on an ESP8266: its own flash log below the file system
    const vm64 = join(tmp, 'vm64.o'), rt64 = join(tmp, 'rt64.o'), ex3 = join(tmp, 'sft');
    execFileSync('cc', ['-std=c99', '-O2', '-c', '-Iruntime/src', 'runtime/src/tinyscan_vm.c', '-o', vm64], { cwd: root });
    execFileSync('cc', ['-std=c99', '-O2', '-c', '-Iruntime/src', 'runtime/src/ts_runtime.c', '-o', rt64], { cwd: root });
    execFileSync('c++', ['-std=c++11', '-O2', '-DARDUINO_ARCH_ESP8266', '-DE2END=4095', '-Wall', '-Wextra', '-Werror', '-Itests/c/arduino', '-Iruntime/src', 'tests/c/sketch_flash_test.cpp', vm64, rt64, '-o', ex3], { cwd: root });
    const o3 = execFileSync(ex3, { encoding: 'utf8' });
    ok(/^ok: 20000 saves, \d{3,} power cuts/.test(o3), o3);
  });

  await t('serial link: 1.1 program, retained values through reset, cold reset and a new upload', async () => {
    const dev = spawn(TSDEV, [], { stdio: ['pipe', 'pipe', 'inherit'] });
    const link = new Link({ write: (b) => new Promise((res) => dev.stdin.write(b, res)) });
    dev.stdout.on('data', (d) => link.receive(d));
    try {
      const info = await link.info();
      eq([info.imageVersion, info.retainMax], [3, 64], 'INFO: image version 3, 64 retained cells');
      const src = 'cycle 10ms\nretain var n : int64 = 100\nretain var keep : int[2]\nvar t : int[3]\nloop\n  n = n + 1\n  for i = 0 to 2\n    t[i] = t[i] + i\n  end\n  keep[1] = int(n)\nend\n';
      const r = build(src);
      await link.upload(r.image, { run: false });
      const n = sym(r, 'n');
      for (let k = 0; k < 5; k++) await link.step();
      eq((await link.readVars(n, 1))[0], 105);
      await link.reset();
      eq((await link.readVars(n, 1))[0], 105, 'warm reset keeps n');
      eq((await link.readVars(sym(r, 't'), 3)), [0, 0, 0], '…and clears the others');
      await link.step();
      await link.reset({ cold: true });
      eq((await link.readVars(n, 1))[0], 100, 'cold reset: back to 100');
      await link.step(); await link.step();
      // the same retained variables in a changed program: uploading keeps them
      const r2 = build(src.replace('n = n + 1', 'n = n + 10'));
      eq(r2.retain.key, r.retain.key, 'same layout, same key');
      await link.upload(r2.image, { run: false });
      eq((await link.readVars(sym(r2, 'n'), 1))[0], 102, 'new upload restores n');
      await link.step();
      eq((await link.readVars(sym(r2, 'n'), 1))[0], 112);
      // a different layout starts from its initial values
      const r3 = build(src.replace(/\bn\b/g, 'count'));
      await link.upload(r3.image, { run: false });
      eq((await link.readVars(sym(r3, 'count'), 1))[0], 100, 'renamed: initial value');
      let code = 0;
      const tooMuch = Uint8Array.from(r.image);
      tooMuch[18] = 65; // 65 retained cells
      const c = crc32(tooMuch, tooMuch.length - 4);
      tooMuch.set([c & 0xff, (c >>> 8) & 0xff, (c >>> 16) & 0xff, c >>> 24], tooMuch.length - 4);
      await link.upload(tooMuch).catch((e) => { code = e.code; });
      eq(code, 14, 'more retained cells than the device keeps');
    } finally { dev.kill(); }
  });

  await t('serial link end to end (upload, run, read, force)', async () => {
    const dev = spawn(TSDEV, [], { stdio: ['pipe', 'pipe', 'inherit'] });
    const link = new Link({ write: (b) => new Promise((res) => dev.stdin.write(b, res)) });
    dev.stdout.on('data', (d) => link.receive(d));
    try {
      const info = await link.info();
      eq([info.proto, info.progMax, info.varsMax, info.stackMax, info.ch, info.state, info.features, info.callMax], [2, 4096, 256, 32, [8, 8, 4, 4, 2], 0, 15, 8]);
      const r = build(readFileSync(join(root, 'ide/examples/conveyor.tsn'), 'utf8'));
      await link.upload(r.image, { run: false });
      eq((await link.status()).state, 1, 'stopped after upload');
      const running = sym(r, 'running'), parts = sym(r, 'parts');
      await link.setVar(parts, 41);
      await link.force(sym(r, 'sensor'), 1);
      await link.step();
      eq((await link.readVars(parts, 1))[0], 42, 'rise(sensor) counted');
      await link.unforce();
      await link.force(sym(r, 'start'), 1);
      await link.step();
      eq((await link.readVars(running, 1))[0], 1, 'start latched');
      await link.run();
      await new Promise((res) => setTimeout(res, 120));
      const st = await link.status();
      ok(st.state === 2 && st.cycles >= 3, `running: ${JSON.stringify(st)}`);
      const all = await link.readVars(0, r.stats.vars);
      eq(all.length, r.stats.vars);
      let code = 0;
      await link.request(0x07, [0, 1, 200]).catch((e) => { code = e.code; });
      eq(code, 11, 'bad READ rejected');
      // corrupt upload is refused
      const bad = Uint8Array.from(r.image); bad[20] ^= 1;
      code = 0;
      await link.upload(bad).catch((e) => { code = e.code; });
      eq(code, 4, 'bad CRC refused');
      eq((await link.status()).state, 0);
    } finally { dev.kill(); }
  });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
