// Web Serial transport for the TinyScan link (Chrome / Edge, https or localhost).
import { Link } from './protocol.js';

export const serialSupported = () => 'serial' in navigator;

export class SerialDevice {
  // port: an already-granted SerialPort (e.g. after flashing); otherwise ask the user.
  async connect(baudRate = 115200, port = null) {
    this.port = port ?? await navigator.serial.requestPort();
    await this.port.open({ baudRate });
    this.writer = this.port.writable.getWriter();
    this.link = new Link({ write: (b) => this.writer.write(b) });
    this.reading = this.readLoop();
    // Many boards reset when the port opens: give the firmware time to boot.
    await new Promise((r) => setTimeout(r, 300));
    return this.link;
  }

  async readLoop() {
    while (this.port?.readable) {
      this.reader = this.port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value) this.link.receive(value);
        }
      } catch {
        break;
      } finally {
        this.reader.releaseLock();
      }
    }
    this.onDisconnect?.();
  }

  async disconnect() {
    try { await this.reader?.cancel(); } catch { /* ignore */ }
    try { this.writer?.releaseLock(); } catch { /* ignore */ }
    try { await this.port?.close(); } catch { /* ignore */ }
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
