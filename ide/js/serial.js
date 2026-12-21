// Web Serial transport for the TinyScan link (Chrome / Edge, https or localhost).
import { Link } from './protocol.js';

export const serialSupported = () => 'serial' in navigator;

export class SerialDevice {
  // port: an already-granted SerialPort (e.g. after flashing); otherwise ask the user.
  async connect(baudRate = 115200, port = null) {
    this.port = port ?? await navigator.serial.requestPort();
    this.closing = false;
    await this.port.open({ baudRate });
    this.writer = this.port.writable.getWriter();
    this.link = new Link({ write: (b) => this.writer.write(b) });
    this.reading = this.readLoop();
    // Many boards reset when the port opens: give the firmware time to boot.
    await new Promise((r) => setTimeout(r, 300));
    return this.link;
  }

  async readLoop() {
    // One reader for as long as the stream lasts. Take a new one only after a
    // line error (noise, a break): those end the stream but the port stays open.
    // Never loop on "done": port.readable would hand out a fresh stream and the
    // loop could spin (and freeze the page) or keep the port locked.
    while (!this.closing && this.port?.readable) {
      this.reader = this.port.readable.getReader();
      let retry = false;
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value) this.link.receive(value);
        }
      } catch (e) {
        retry = ['BreakError', 'FramingError', 'ParityError', 'BufferOverrunError'].includes(e?.name);
      } finally {
        this.reader.releaseLock();
      }
      if (!retry) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    this.onDisconnect?.();
  }

  async disconnect() {
    this.closing = true;
    try { await this.reader?.cancel(); } catch { /* ignore */ }
    await this.reading;
    try { this.writer?.releaseLock(); } catch { /* ignore */ }
    try { await this.port?.close(); } catch (e) { console.warn('serial close failed:', e); }
    this.port = null;
  }
}

// After a reset a USB Serial/JTAG board re-enumerates, so the SerialPort object can
// change. Find the granted port that matches the old one's USB IDs.
export async function findPort(old, timeoutMs = 6000) {
  const want = old?.getInfo?.() ?? {};
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const ports = await navigator.serial.getPorts();
    if (ports.includes(old)) return old;
    const same = ports.filter((p) => {
      const i = p.getInfo();
      return want.usbVendorId !== undefined && i.usbVendorId === want.usbVendorId && i.usbProductId === want.usbProductId;
    });
    if (same.length === 1) return same[0];
    await new Promise((r) => setTimeout(r, 400));
  }
  return null;
}
