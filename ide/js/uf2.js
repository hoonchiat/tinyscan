// The Raspberry Pi Pico (RP2040) and Pico 2 (RP2350) firmware: a UF2 file
// for the drive the chip's boot ROM shows in BOOTSEL mode. A web page can't
// write to that drive itself, so the IDE checks the file, saves it for the
// person to drag onto the drive, and can restart a Pico that already runs an
// Arduino-Pico sketch (TinyScan) into BOOTSEL, as the Arduino IDE does.

export const UF2 = {
  BLOCK: 512,
  MAGIC0: 0x0A324655, MAGIC1: 0x9E5D5157, MAGIC_END: 0x0AB16F30,
  FLAG_NOT_MAIN: 0x1, FLAG_FAMILY: 0x2000,
  // the RP2350 boot ROM's erratum E10 workaround: a first block for this
  // family at the top of the flash window, which the boot ROM ignores
  ABSOLUTE: 0xe48bff57, E10_ADDR: 0x10ffff00,
};
const FLASH = 0x10000000, FLASH_END = 0x11000000; // XIP flash, 16 MB at most

/**
 * Check a UF2 file: whole blocks, every magic number, one family (plus the
 * RP2350's ignored first block), numbered in order, and data only in flash,
 * in ascending order with no overlap. Returns { blocks, start, end }
 * (the flash range written), or throws with the reason.
 */
export function parseUf2(bytes, family) {
  const d = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!d.length || d.length % UF2.BLOCK) throw new Error(`not a UF2 file (${d.length} bytes is not a whole number of 512-byte blocks)`);
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const n = d.length / UF2.BLOCK;
  let start = Infinity, end = 0, last = -1, abs = 0;
  for (let i = 0; i < n; i++) {
    const o = i * UF2.BLOCK, u = (k) => v.getUint32(o + k, true);
    if (u(0) !== UF2.MAGIC0 || u(4) !== UF2.MAGIC1 || u(508) !== UF2.MAGIC_END) throw new Error(`not a UF2 file (block ${i} has no UF2 marks)`);
    const flags = u(8), addr = u(12), size = u(16), no = u(20), total = u(24), fam = u(28);
    if (!(flags & UF2.FLAG_FAMILY)) throw new Error(`UF2 block ${i} names no chip family`);
    if (flags & UF2.FLAG_NOT_MAIN) continue;
    if (size === 0 || size > 476 || size % 4) throw new Error(`UF2 block ${i} has a bad size (${size})`);
    if (fam === UF2.ABSOLUTE && family !== UF2.ABSOLUTE) {
      // only as the erratum block, before the image
      if (i !== abs || addr !== UF2.E10_ADDR) throw new Error(`UF2 block ${i} is for another family (0x${fam.toString(16)})`);
      abs++;
      continue;
    }
    if (fam !== family) throw new Error(`this UF2 file is for another chip (family 0x${fam.toString(16)}, expected 0x${family.toString(16)})`);
    if (no !== i - abs || total !== n - abs) throw new Error(`UF2 block ${i} is out of sequence (${no} of ${total})`);
    if (addr < FLASH || addr + size > FLASH_END) throw new Error(`UF2 block ${i} writes outside flash (0x${addr.toString(16)})`);
    if (addr < end) throw new Error(`UF2 block ${i} overlaps an earlier one (0x${addr.toString(16)})`);
    if (addr < start) start = addr;
    end = addr + size;
    last = i;
  }
  if (last < 0) throw new Error('the UF2 file holds no firmware');
  if (start !== FLASH) throw new Error(`the UF2 firmware does not start at the beginning of flash (0x${start.toString(16)})`);
  return { blocks: n, start, end };
}

// A manifest entry must name a .uf2 file inside the firmware folder, with a
// SHA-256 to check it against, and the chip family it is for.
export function checkUf2Target(t) {
  const f = t?.files?.[0];
  const ok = t?.family === 'uf2' && t.files.length === 1 && Number.isInteger(t.uf2Family)
    && typeof f.path === 'string' && /^[\w-]+\/[\w.-]+\.uf2$/.test(f.path) && !f.path.includes('..')
    && Number.isInteger(f.size) && f.size > 0 && typeof f.sha256 === 'string' && /^[0-9a-f]{64}$/.test(f.sha256)
    && typeof t.fileName === 'string' && /^[\w.-]+\.uf2$/.test(t.fileName);
  if (!ok) throw new Error(`the firmware manifest has a bad UF2 entry (${JSON.stringify(t).slice(0, 120)})`);
}

async function sha256Hex(data) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Load the target's UF2 file and check it: size, SHA-256 and contents. */
export async function loadUf2(manifest, target, { base = 'firmware/', f = fetch } = {}) {
  const t = manifest.targets[target];
  checkUf2Target(t);
  const e = t.files[0];
  const r = await f(base + e.path, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`could not load ${e.path} (${r.status})`);
  const data = new Uint8Array(await r.arrayBuffer());
  if (data.length !== e.size) throw new Error(`${e.path} has the wrong size (${data.length}, expected ${e.size})`);
  if (await sha256Hex(data) !== e.sha256) throw new Error(`${e.path} does not match its SHA-256 in the manifest`);
  return { data, info: parseUf2(data, t.uf2Family) };
}

/**
 * Restart a Pico that runs an Arduino-Pico sketch (TinyScan) into BOOTSEL:
 * its USB serial port resets the chip into the boot ROM when it is set to
 * 1200 baud with DTR off. port: a closed SerialPort.
 */
export async function rebootToBootsel(port) {
  if (port.readable || port.writable) throw new Error('this serial port is already open (in the IDE\'s Device link or another program). Disconnect it first');
  await port.open({ baudRate: 1200 });
  try {
    await port.setSignals({ dataTerminalReady: false, requestToSend: false });
    await new Promise((r) => setTimeout(r, 200));
  } finally {
    await port.close().catch(() => {}); // the Pico may already be gone
  }
}

/**
 * Save the bytes where the person chooses, ideally straight onto the board's
 * drive: the browser's save window (Chrome, Edge), which reopens in the same
 * folder next time (id). Must run soon after a click. Without that window
 * (Firefox, Safari) the file is downloaded instead. Returns 'written',
 * 'gone' (written, then the drive went away while the browser finished: the
 * board restarting with the new firmware), 'downloaded' or 'cancelled'.
 */
export async function saveToPlace(data, name, win = globalThis) {
  if (typeof win.showSaveFilePicker !== 'function') { saveFile(data, name, win.document); return 'downloaded'; }
  let handle;
  try {
    handle = await win.showSaveFilePicker({
      id: 'tinyscan-uf2', suggestedName: name,
      types: [{ description: 'UF2 firmware', accept: { 'application/octet-stream': ['.uf2'] } }],
    });
  } catch (e) {
    if (e?.name === 'AbortError') return 'cancelled';
    saveFile(data, name, win.document); // e.g. the click was too long ago
    return 'downloaded';
  }
  const w = await handle.createWritable();
  let written = false;
  try {
    await w.write(data);
    written = true;
    await w.close(); // the browser writes a temporary file, then renames it
    return 'written';
  } catch (e) {
    // The boot ROM takes UF2 blocks whatever the file is called: once all are
    // written it restarts, and the drive can vanish before the rename.
    if (written) return 'gone';
    await w.abort?.().catch(() => {});
    throw e;
  }
}

/** Offer the bytes as a file download. */
export function saveFile(data, name, doc = document) {
  const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
  const a = doc.createElement('a');
  a.href = url;
  a.download = name;
  doc.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
