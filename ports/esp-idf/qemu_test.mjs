// Smoke test of the ESP32 firmware in Espressif's QEMU, over UART0, using the IDE's link code.
// It checks: INFO, upload, running at the programmed cycle, and that the program comes back
// from NVS after a power cycle. (QEMU does not model GPIO/ADC pins.)
//
//   idf.py build
//   cd build && esptool.py --chip esp32 merge_bin --fill-flash-size 4MB -o flash.bin @flash_args && cd ..
//   node qemu_test.mjs build/flash.bin       # needs qemu-system-xtensa on PATH (idf_tools.py install qemu-xtensa)
import net from 'node:net';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Link } from '../../ide/js/protocol.js';
import { compile } from '../../ide/js/compiler.js';

const flash = process.argv[2];
if (!flash) { console.error('usage: node qemu_test.mjs build/flash.bin'); process.exit(2); }
const fail = (m) => { console.error('FAIL ' + m); process.exit(1); };
const boot = () => {
  const q = spawn('qemu-system-xtensa', ['-nographic', '-machine', 'esp32', '-drive', `file=${flash},if=mtd,format=raw`,
    '-global', 'driver=timer.esp32.timg,property=wdt_disable,value=true',
    '-serial', 'tcp:127.0.0.1:5555,server,nowait', '-monitor', 'none'], { stdio: 'ignore' });
  return q;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const s = await new Promise((res, rej) => { const s = net.connect(5555, '127.0.0.1', () => res(s)); s.on('error', rej); });
      const link = new Link({ write: (b) => new Promise((r) => s.write(b, r)) }, { timeoutMs: 3000 });
      s.on('data', (d) => link.receive(d));
      return { s, link };
    } catch { await sleep(200); }
  }
  throw new Error('no qemu');
}
async function info(link) {
  for (let i = 0; ; i++) { try { return await link.info(); } catch (e) { if (i > 10) throw e; await sleep(500); } }
}

const src = readFileSync(new URL('../../ide/examples/blink.tsn', import.meta.url), 'utf8');
const r = compile(src, { name: 'esp32', DI: 4, DO: 4, AI: 4, AO: 2 });
if (!r.ok) throw new Error(JSON.stringify(r.errors));
const slot = (n) => r.symbols.find((s) => s.name === n).slot;

let q = boot();
let { s, link } = await connect();
const i1 = await info(link);
console.log('boot 1 info:', JSON.stringify(i1));
await link.upload(r.image, { run: true });
await sleep(1500);
const st = await link.status();
console.log('after upload:', JSON.stringify(st));
// led = blink(flash, 500ms): sample the LED and the timer a few times
const seen = new Set();
for (let k = 0; k < 8; k++) { const [led] = await link.readVars(slot('led'), 1); seen.add(led); await sleep(180); }
console.log('led values seen:', [...seen].sort().join(','));
if (st.state !== 2 || st.cycles < 50) fail('program is not running after upload');
if (seen.size !== 2) fail('led did not blink');
s.destroy(); q.kill(); await sleep(500);

// Power cycle: the program must come back from NVS and run on its own.
q = boot();
({ s, link } = await connect());
const i2 = await info(link);
await sleep(1000);
const st2 = await link.status();
console.log('boot 2 state:', ['empty', 'stopped', 'running', 'fault'][i2.state], 'cycles after 1s:', st2.cycles, 'scan us:', st2.lastUs);
if (i2.state !== 2 || st2.cycles < 50) fail('program did not restart from NVS after reboot');
console.log('PASS');
s.destroy(); q.kill();
process.exit(0);
