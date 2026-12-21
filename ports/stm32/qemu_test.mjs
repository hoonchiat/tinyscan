// Test of the STM32 firmware in QEMU's stm32vldiscovery machine (STM32F100), over
// USART1, using the IDE's link code. It checks INFO, upload, running at the
// programmed cycle, and typed values, functions and PWM against the simulator.
// (QEMU models the USART, SysTick and NVIC, not GPIO, ADC, timers or flash.)
//
//   make TARGET=qemu
//   node qemu_test.mjs            # needs qemu-system-arm on PATH
import net from 'node:net';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Link } from '../../ide/js/protocol.js';
import { VM } from '../../ide/js/vm.js';
import { T, fromCells } from '../../ide/js/num.js';
import { compile } from '../../ide/js/compiler.js';

const elf = process.argv[2] || new URL('build/qemu/tinyscan.elf', import.meta.url).pathname;
const PORT = 5566;
const fail = (m) => { console.error('FAIL ' + m); q.kill(); process.exit(1); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = spawn('qemu-system-arm', ['-M', 'stm32vldiscovery', '-nographic', '-kernel', elf,
  '-serial', `tcp:127.0.0.1:${PORT},server,nowait`, '-monitor', 'none'], { stdio: 'ignore' });
async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const s = await new Promise((res, rej) => { const s = net.connect(PORT, '127.0.0.1', () => res(s)); s.on('error', rej); });
      const link = new Link({ write: (b) => new Promise((r) => s.write(b, r)) }, { timeoutMs: 3000 });
      s.on('data', (d) => link.receive(d));
      return { s, link };
    } catch { await sleep(200); }
  }
  throw new Error('no qemu');
}
const { s, link } = await connect();
let info;
for (let i = 0; ; i++) { try { info = await link.info(); break; } catch (e) { if (i > 10) fail('no INFO: ' + e.message); await sleep(500); } }
console.log('info:', JSON.stringify(info));
if (info.proto !== 2 || info.imageVersion !== 3 || info.features !== 15 || info.callMax !== 8 || info.retainMax !== 16 ||
    info.ch.join() !== '4,4,4,4,3') fail('INFO: expected protocol 2, image 3, channels 4,4,4,4,3, all features, 8 calls, 16 retained');

const BOARD = { name: 'stm32', DI: 4, DO: 4, AI: 4, AO: 4, PWM: 3 };
const tsrc = `cycle 10ms
output m : pwm @ PWM2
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
if (!tr.ok) fail(JSON.stringify(tr.errors));
await link.upload(tr.image, { run: false });
const N = 45;
for (let k = 0; k < N; k++) await link.step();
const sym = (n) => tr.symbols.find((x) => x.name === n);
const dev = await link.readVars(0, tr.stats.vars);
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

// 1.1: arrays, for loops, retained variables (kept in RAM on QEMU)
const asrc = `cycle 10ms
retain var total : int64 = 5
retain var hist : int[3]
var t : int[8] = [3, 1, 4, 1, 5, 9, 2, 6]
var d : double[4]
var s = 0
loop
  s = 0
  for i = 0 to 7
    s = s + t[i]
    t[i] = t[i] * 3 % 17
  end
  for j = 3 to 0 step -1
    d[j] = double(t[j * 2]) / 4.0
  end
  total = total + int64(s)
  hist[s % 3] = hist[s % 3] + 1
end
`;
const ar = compile(asrc, BOARD);
if (!ar.ok) fail(JSON.stringify(ar.errors));
if (ar.image[2] !== 3) fail('expected an image of version 3');
await link.upload(ar.image, { run: false });
for (let k = 0; k < 20; k++) await link.step();
const kept = new Map();
const avm = new VM(ar.image, { read: () => 0, write: () => {} }, undefined, { load: (n, key) => kept.get(key) ?? null, save: (c, key) => kept.set(key, c) });
avm.reset();
for (let k = 0; k < 20; k++) avm.cycle();
const same = async (what) => {
  const dv = await link.readVars(0, ar.stats.vars);
  for (let k = 0; k < ar.stats.vars; k++) if (dv[k] !== avm.vars[k]) fail(`${what}: slot ${k} device ${dv[k]}, simulator ${avm.vars[k]}`);
  console.log(`  ${what}: ${ar.stats.vars} slots equal`);
};
await same('arrays and for loops');
await link.reset();              // warm: retained values stay
avm.saveRetained(); avm.reset();
await same('after a warm reset');
const tot = ar.symbols.find((x) => x.name === 'total').slot;
if (avm.vars[tot] === 5) fail('total was not retained');
await link.reset({ cold: true }); // cold: back to the initial values
avm.reset({ cold: true });
await same('after a cold reset');
if (avm.vars[tot] !== 5) fail('cold reset kept total');

// The blink example, running on its own at its cycle time.
const src = readFileSync(new URL('../../ide/examples/blink.tsn', import.meta.url), 'utf8');
const r = compile(src, BOARD);
if (!r.ok) fail(JSON.stringify(r.errors));
await link.upload(r.image, { run: true });
const t0 = Date.now(), c0 = (await link.status()).cycles;
await sleep(1500);
const st = await link.status();
const rate = (st.cycles - c0) / ((Date.now() - t0) / 1000);
console.log('after upload:', JSON.stringify(st), `~${rate.toFixed(0)} cycles/s`);
const slot = r.symbols.find((x) => x.name === 'led').slot;
const seen = new Set();
for (let k = 0; k < 8; k++) { const [led] = await link.readVars(slot, 1); seen.add(led); await sleep(180); }
console.log('led values seen:', [...seen].sort().join(','));
if (st.state !== 2 || st.cycles < 50) fail('program is not running after upload');
if (seen.size !== 2) fail('led did not blink');
console.log('PASS');
s.destroy(); q.kill();
process.exit(0);
