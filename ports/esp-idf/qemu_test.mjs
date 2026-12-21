// Smoke test of the ESP32 firmware in Espressif's QEMU, over UART0, using the IDE's link code.
// It checks: INFO, upload, running at the programmed cycle, typed values, functions and PWM
// against the simulator, and that the program and its retained variables come back from
// NVS after a power cycle.
// (QEMU does not model GPIO/ADC pins.)
//
//   idf.py build
//   cd build && esptool.py --chip esp32 merge_bin --fill-flash-size 4MB -o flash.bin @flash_args && cd ..
//   node qemu_test.mjs build/flash.bin       # needs qemu-system-xtensa on PATH (idf_tools.py install qemu-xtensa)
import net from 'node:net';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Link } from '../../ide/js/protocol.js';
import { VM } from '../../ide/js/vm.js';
import { T, fromCells } from '../../ide/js/num.js';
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

// blink, plus retained variables (1.1): a boot counter and an array filled by a for loop
const src = readFileSync(new URL('../../ide/examples/blink.tsn', import.meta.url), 'utf8')
  .replace('timer  flash', 'timer  flash\nretain var boots : int\nretain var seen : int[3]\ninit\n  boots = boots + 1\nend')
  .replace('busy = button', 'busy = button\n  for i = 0 to 2\n    seen[i] = boots * 10 + i\n  end');
const BOARD = { name: 'esp32', DI: 5, DO: 4, AI: 4, AO: 2, PWM: 2 };
const r = compile(src, BOARD);
if (!r.ok) throw new Error(JSON.stringify(r.errors));
const slot = (n) => r.symbols.find((s) => s.name === n).slot;

let q = boot();
let { s, link } = await connect();
const i1 = await info(link);
console.log('boot 1 info:', JSON.stringify(i1));
if (i1.proto !== 2 || i1.imageVersion !== 3 || i1.ch[4] !== 2 || i1.features !== 15 || i1.callMax !== 8) fail('INFO: expected protocol 2, 2 PWM channels, all features, 8 calls');

// Typed values, a function, the math library and PWM, stepped cycle by cycle on the
// device and in the simulator. Integers must match exactly; the math library's
// results within a few ulp (newlib vs JavaScript).
const tsrc = `cycle 10ms
output m : pwm @ PWM0
var n = 0
var f : float = 0.0
var d : double = 0.0
var l : int64 = 1
var w : uint64 = 0
func step(x: double): double
  return sqrt(x) + sin(x) / 3.0
end
init
  pwm_freq(m, 25000)
end
loop
  n = n + 1
  d = step(double(n))
  f = float(d) * 2.5
  l = l * 3 + int64(n)
  w = uint64(l) * 7
  m = n * 37 % 1001
end
`;
const tr = compile(tsrc, BOARD);
if (!tr.ok) throw new Error(JSON.stringify(tr.errors));
await link.upload(tr.image, { run: false });
const N = 45;
for (let k = 0; k < N; k++) await link.step();
const sym = (n) => tr.symbols.find((x) => x.name === n);
const nv = tr.stats.vars, dev = await link.readVars(0, nv);
const vm = new VM(tr.image, { read: () => 0, write: () => {} });
vm.reset();
for (let k = 0; k < N; k++) vm.cycle();
const val = (vars, n, t) => fromCells(t, vars[sym(n).slot], vars[sym(n).slot + 1]);
for (const [n, t] of [['n', T.I32], ['l', T.I64], ['w', T.U64], ['m', T.I32]]) {
  const a = val(dev, n, t), b = val(vm.vars, n, t);
  console.log(`  ${n}: device ${a}, simulator ${b}`);
  if (a !== b) fail(`${n} differs`);
}
if (dev[sym('m').slot + 1] !== 25000) fail('PWM frequency slot');
for (const [n, t, eps] of [['d', T.F64, 2 ** -50], ['f', T.F32, 2 ** -21]]) {
  const a = val(dev, n, t), b = val(vm.vars, n, t);
  console.log(`  ${n}: device ${a}, simulator ${b}`);
  if (Math.abs(a - b) > eps * Math.abs(b)) fail(`${n} differs by more than a few ulp`);
}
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
const [b1] = await link.readVars(slot('boots'), 1);
if (b1 !== 1) fail(`boots is ${b1} after the first start, expected 1`);
await link.stop();                                  // saves the retained variables
s.destroy(); q.kill(); await sleep(500);

// Power cycle: the program must come back from NVS and run on its own.
q = boot();
({ s, link } = await connect());
const i2 = await info(link);
await sleep(1000);
const st2 = await link.status();
console.log('boot 2 state:', ['empty', 'stopped', 'running', 'fault'][i2.state], 'cycles after 1s:', st2.cycles, 'scan us:', st2.lastUs);
if (i2.state !== 2 || st2.cycles < 50) fail('program did not restart from NVS after reboot');
const rv = await link.readVars(slot('boots'), 4);
console.log('retained after the power cycle: boots', rv[0], 'seen', rv.slice(1).join(','));
if (rv[0] !== 2 || rv[3] !== 22) fail('retained variables were not restored from NVS');
console.log('PASS');
s.destroy(); q.kill();
process.exit(0);
