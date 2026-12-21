// Web Serial transport for the TinyScan link (Chrome / Edge, https or localhost).
import { Link } from './protocol.js';

export const serialSupported = () => 'serial' in navigator;

export class SerialDevice {
  async connect(baudRate = 115200) {
    this.port = await navigator.serial.requestPort();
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
