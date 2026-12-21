// Flash the TinyScan firmware (VM + runtime) onto an ESP32 chip over Web Serial,
// using Espressif's esptool-js. The images and their flash offsets come from
// firmware/manifest.json (made by tools/build-firmware.mjs).

import { ESPLoader, Transport } from '../vendor/esptool-js/esptool.js';

export async function loadManifest(base = 'firmware/') {
  const r = await fetch(base + 'manifest.json', { cache: 'no-cache' });
  if (!r.ok) throw new Error(`firmware manifest not found (${r.status})`);
  return r.json();
}

// ESP32 targets (flashed with esptool-js); the STM32/GD32 ones (family
// 'stm32') are flashed by stmflash.js
const espTargets = (manifest) => Object.entries(manifest.targets).filter(([, t]) => t.family !== 'stm32');
export const supportedChips = (manifest) => espTargets(manifest).map(([, t]) => t.chip);

/**
 * Flash the firmware that matches the connected chip.
 * port:       a closed Web Serial SerialPort (from navigator.serial.requestPort())
 * opts.log(text), opts.onProgress(fraction 0..1, label), opts.eraseAll, opts.compress, opts.tweakLoader
 * Returns { chip, target, description }.
 */
export async function flashFirmware(port, manifest, { log = () => {}, onProgress = () => {}, eraseAll = false, base = 'firmware/', baudrate = 460800, trace = false, compress = true, tweakLoader = null } = {}) {
  const terminal = {
    clean() {},
    writeLine: (s) => log(s),
    write: (s) => log(s),
  };
  // An open port (our debug link, a serial monitor, another tab) can't be
  // opened again, and esptool-js would then wait for it forever.
  if (port.readable || port.writable) {
    throw new Error('this serial port is already open (in the IDE\'s Device link or another program). Disconnect it first');
  }
  const transport = new Transport(port, trace);
  const loader = new ESPLoader({ transport, baudrate, romBaudrate: 115200, terminal });
  tweakLoader?.(loader); // test hook (QEMU), see ports/esp-idf/qemu_flash_test.mjs
  try {
    onProgress(0, 'Connecting to the chip…');
    const description = await loader.main(); // resets into the ROM bootloader, loads the flasher stub
    const chip = loader.chip.CHIP_NAME;
    const entry = espTargets(manifest).find(([, t]) => t.chip === chip);
    if (!entry) {
      throw new Error(`This board is an ${chip}. The IDE can flash: ${supportedChips(manifest).join(', ')}.`);
    }
    const [target, info] = entry;
    log(`Firmware for ${chip}: ${info.files.map((f) => `${f.path} @ 0x${f.offset.toString(16)}`).join(', ')}`);

    onProgress(0, 'Loading firmware images…');
    const fileArray = [];
    for (const f of info.files) {
      checkEntry(f);
      const r = await fetch(base + f.path, { cache: 'no-cache' });
      if (!r.ok) throw new Error(`could not load ${f.path} (${r.status})`);
      const data = new Uint8Array(await r.arrayBuffer());
      if (f.size && data.length !== f.size) throw new Error(`${f.path} has the wrong size (${data.length}, expected ${f.size})`);
      // The manifest pins every image by SHA-256: a damaged or swapped .bin
      // is refused before anything is written to the chip.
      const hash = await sha256Hex(data);
      if (hash !== f.sha256) throw new Error(`${f.path} does not match its SHA-256 in the manifest; not flashing it`);
      fileArray.push({ address: f.offset, data });
    }
    const total = fileArray.reduce((n, f) => n + f.data.length, 0);
    const before = fileArray.map((_, i) => fileArray.slice(0, i).reduce((n, f) => n + f.data.length, 0));

    if (eraseAll) onProgress(0, 'Erasing the whole flash (this can take 20 s or more)…');
    await loader.writeFlash({
      fileArray,
      flashMode: 'keep',
      flashFreq: 'keep',
      flashSize: 'keep',
      eraseAll,
      compress,
      reportProgress: (i, written, size) => onProgress((before[i] + (written / size) * fileArray[i].data.length) / total, `Writing ${info.files[i].path.split('/').pop()}…`),
      calculateMD5Hash: (image) => md5Hex(image), // lets esptool-js verify every image after writing
    });
    onProgress(1, 'Restarting the board…');
    await loader.after('hard_reset');
    return { chip, target, description };
  } finally {
    // transport.disconnect() waits for the streams to unlock: don't let a stuck
    // port hang the dialog.
    await Promise.race([transport.disconnect().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
  }
}

// ---------------------------------------------------------------- MD5 (RFC 1321)
const S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

export function md5Hex(bytes) {
  const n = bytes.length;
  const padded = new Uint8Array(((n + 8) >> 6) * 64 + 64);
  padded.set(bytes);
  padded[n] = 0x80;
  const bits = n * 8;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, bits >>> 0, true);
  dv.setUint32(padded.length - 4, Math.floor(bits / 2 ** 32), true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const M = new Uint32Array(16);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) M[i] = dv.getUint32(off + i * 4, true);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + K[i] + M[g]) >>> 0;
      A = D; D = C; C = B;
      B = (B + ((F << S[i]) | (F >>> (32 - S[i])))) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  return [a0, b0, c0, d0].map((x) => [0, 8, 16, 24].map((s) => ((x >>> s) & 0xff).toString(16).padStart(2, '0')).join('')).join('');
}

// A manifest entry must name a file inside the firmware folder, at a
// sector-aligned offset, with a SHA-256 to check it against.
function checkEntry(f) {
  const ok = typeof f.path === 'string' && /^[\w-]+\/[\w.-]+\.bin$/.test(f.path) && !f.path.includes('..')
    && Number.isInteger(f.offset) && f.offset >= 0 && f.offset % 4096 === 0 && f.offset < 0x1000000
    && typeof f.sha256 === 'string' && /^[0-9a-f]{64}$/.test(f.sha256);
  if (!ok) throw new Error(`the firmware manifest has a bad entry (${JSON.stringify(f).slice(0, 120)}); not flashing`);
}

async function sha256Hex(data) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
}
