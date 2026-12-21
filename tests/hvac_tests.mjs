// The HVAC library (ide/js/hvac.js): blocks and functions, run in the JS VM.

import { compile } from '../ide/js/compiler.js';
import { VM } from '../ide/js/vm.js';
import { T, fromCells } from '../ide/js/num.js';
import { IO } from '../ide/js/opcodes.js';
import { BLOCKS, FUNCS, LIBRARY } from '../ide/js/hvac.js';

const TY = { float: T.F32, int: T.I32, bool: T.I32 };

// a program with globals `decl`, a loop body `body`; run(cycles, before) steps it
function prog(decl, body, cycle = 100) {
  const r = compile(`cycle ${cycle}ms\n${decl}\nloop\n${body}\nend`);
  if (!r.ok) throw new Error(r.errors.map((e) => `${e.line}:${e.col} ${e.msg}`).join('\n'));
  const io = { di: new Int32Array(8), ai: new Int32Array(8), out: {} };
  io.read = (k, c) => (k === IO.DI ? io.di[c] : io.ai[c]);
  io.write = (k, c, v) => { io.out[`${k}:${c}`] = v; };
  const vm = new VM(r.image, io);
  vm.reset();
  const get = (name) => { const s = r.symbols.find((x) => x.name === name); return fromCells(TY[s.type], vm.vars[s.slot], 0); };
  const set = (name, v) => { const s = r.symbols.find((x) => x.name === name); vm.vars[s.slot] = s.type === 'float' ? new Int32Array(new Float32Array([v]).buffer)[0] : v | 0; };
  return { r, vm, get, set, step: (n = 1) => { for (let i = 0; i < n; i++) if (vm.cycle() === 'fault') throw new Error('fault'); } };
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;

export async function hvacTests({ t, eq, ok }) {
  await t('HVAC: pid acts on heating and cooling, holds its limits, resets when off', () => {
    const p = prog('var en = true\nvar sp = 21.0\nvar pv = 20.0\nvar heat, cool : float',
      'heat = pid(en, sp, pv, 10.0, 10s, 0, 0.0, 100.0)\n cool = pid(en, sp, pv, -10.0, 10s, 0, 0.0, 100.0)');
    p.step();
    eq([p.get('heat'), p.get('cool')], [10, 0], 'first scan: proportional part only');
    p.step(10); // 1 s: integral adds kp*e*1s/10s = 1 per second
    ok(near(p.get('heat'), 11, 0.01), `heat ${p.get('heat')}`);
    p.set('pv', 23.0); p.step(50);
    ok(p.get('heat') === 0 && p.get('cool') > 20, `above sp: heat ${p.get('heat')}, cool ${p.get('cool')}`);
    p.set('pv', -100.0); p.step(2000);
    eq(p.get('heat'), 100, 'held at hi');
    p.set('pv', 21.0); p.step(); // integral is clamped too, so it comes back at once
    ok(p.get('heat') <= 100 && p.get('heat') > 90, `${p.get('heat')}`);
    p.set('en', 0); p.step();
    eq(p.get('heat'), 0, 'off: lo');
    p.set('en', 1); p.step();
    eq(p.get('heat'), 0, 'on again: starts from lo (e = 0)');
  });

  await t('HVAC: hyst, ramp, lag', () => {
    const p = prog('var x = 20.0\nvar c, h : bool\nvar rp, lg : float',
      'c = hyst(x, 24.0, 22.0)\n h = hyst(x, 18.0, 20.0)\n rp = ramp(x, 1.0, 1s)\n lg = lag(x, 1s)');
    const seq = [20, 24, 23, 22, 21, 17, 19, 20.5].map((v) => { p.set('x', v); p.step(); return [p.get('c'), p.get('h')]; });
    eq(seq, [[0, 0], [1, 0], [1, 0], [0, 0], [0, 0], [0, 1], [0, 1], [0, 0]]);
    const q = prog('var x = 0.0\nvar rp, lg : float', 'rp = ramp(x, 1.0, 1s)\n lg = lag(x, 1s)');
    q.step();
    q.set('x', 10.0); q.step(10);
    ok(near(q.get('rp'), 1, 1e-4), `ramp 1 per s: ${q.get('rp')}`);
    q.step(90);
    eq(q.get('rp'), 10, 'reaches x and stays');
    const lg = q.get('lg'); // after 10 s at tau 1 s: within 0.1 %
    ok(near(lg, 10, 0.01), `lag ${lg}`);
    const z = prog('var x = 0.0\nvar lg : float', 'lg = lag(x, 1s)');
    z.step(); z.set('x', 1.0); z.step(10);
    ok(near(z.get('lg'), 1 - Math.pow(10 / 11, 10), 1e-4), 'one time constant: about 63 %');
  });

  await t('HVAC: minrun holds a compressor on and off', () => {
    const p = prog('var req = true\nvar q : bool', 'q = minrun(req, 3s, 2s)', 500);
    const req = [1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 0, 1];
    const seq = req.map((v) => { p.set('req', v); p.step(); return p.get('q'); });
    // off for 2 s from the first scan; then on for at least 3 s; then off for at least 2 s
    eq(seq.join(''), '00001111110000111111');
  });

  await t('HVAC: stage adds and drops chillers with a delay; seq_on rotates the lead', () => {
    const p = prog('var d = 50.0\nvar n = 3\nvar k : int\nvar a, b, c : bool\nvar lead = 0',
      'k = stage(d, n, 90.0, 20.0, 1s)\n a = seq_on(0, k, lead, 3)\n b = seq_on(1, k, lead, 3)\n c = seq_on(2, k, lead, 3)');
    p.step(5); eq(p.get('k'), 0);
    p.set('d', 95.0); p.step(9); eq(p.get('k'), 0, 'not before the delay');
    p.step(1); eq(p.get('k'), 1, 'one after 1 s');
    p.step(10); eq(p.get('k'), 2);
    p.step(100); eq(p.get('k'), 3, 'no more than n');
    eq([p.get('a'), p.get('b'), p.get('c')], [1, 1, 1]);
    p.set('d', 50.0); p.step(100); eq(p.get('k'), 3, 'between the limits: holds');
    p.set('d', 10.0); p.step(10); eq(p.get('k'), 2);
    p.set('lead', 2); p.step();
    eq([p.get('a'), p.get('b'), p.get('c')], [1, 0, 1], 'lead 2: units 2, then 0');
    p.set('n', 0); p.step(); eq(p.get('k'), 0, 'n = 0 stops all at once');
  });

  await t('HVAC: trim_respond (Guideline 36) and econ', () => {
    const p = prog('var en = true\nvar req = 0\nvar sp : float',
      'sp = trim_respond(en, req, 250.0, 125.0, 500.0, -12.0, 15.0, 37.0, 1, 2s)');
    p.step(); eq(p.get('sp'), 250);
    p.step(20); eq(p.get('sp'), 238, 'trims every period');
    p.set('req', 3); p.step(20); eq(p.get('sp'), 268, '(3 - 1) * 15 = +30');
    p.set('req', 9); p.step(20); eq(p.get('sp'), 305, 'at most +37');
    p.step(200); eq(p.get('sp'), 500, 'up to spmax');
    p.set('req', 0); p.step(2000); eq(p.get('sp'), 125, 'down to spmin');
    p.set('en', 0); p.step(); eq(p.get('sp'), 250, 'off: sp0');
    const e = prog('var oa = 15.0\nvar q : bool', 'q = econ(oa, 22.0, 18.0, 1.0)');
    const seq = [15, 17.5, 18.5, 17.5, 16.5, 23, 21].map((v) => { e.set('oa', v); e.step(); return e.get('q'); });
    eq(seq, [1, 1, 0, 0, 1, 0, 0], 'off above the high limit or return air; on again 1 below the lower of them');
  });

  await t('HVAC: psychrometrics and plant functions', () => {
    const fns = ['dewpoint(25.0, 60.0)', 'wetbulb(20.0, 50.0)', 'humratio(25.0, 50.0)', 'enthalpy(25.0, 50.0)', 'reset_sched(10.0, 15.0, 30.0, 16.0, 12.0)', 'reset_sched(22.5, 15.0, 30.0, 16.0, 12.0)',
      'oa_fraction(18.0, 22.0, 10.0)', 'oa_fraction(18.0, 22.0, 22.2)', 'chw_kw(10.0, 12.0, 7.0)', 'air_kw(1000.0, 24.0, 13.0)', 'ftoc(212.0)', 'ctof(20.0)'];
    const p = prog(`var v : float[${fns.length}]`, fns.map((f, i) => `v[${i}] = ${f}`).join('\n'));
    p.step();
    const s = p.r.symbols.find((x) => x.name === 'v');
    const got = fns.map((_, i) => fromCells(T.F32, p.vm.vars[s.slot + i], 0));
    // reference values: ASHRAE tables / Stull 2011 (25 C 60 %: dp 16.7; 20 C 50 %: wb 13.7; 25 C 50 %: W 9.9 g/kg, h 50.3 kJ/kg)
    const want = [16.69, 13.7, 9.88, 50.3, 16, 14, 1 / 3, -1, 209, 13.28, 100, 68];
    const tol = [0.05, 0.1, 0.05, 0.2, 0, 1e-5, 1e-5, 0, 0.01, 0.01, 1e-4, 1e-4];
    got.forEach((g, i) => ok(near(g, want[i], tol[i]), `${fns[i]} = ${g}, want ${want[i]}`));
    const q = prog('var b : bool[6]', [0, 1, 2].map((u) => `b[${u}] = seq_on(${u}, 1, 1, 3)`).join('\n') + '\n b[3] = seq_on(3, 1, 0, 3)\n b[4] = seq_on(0, 2, 2, 3)\n b[5] = seq_on(0, 1, 0, 0)');
    q.step();
    const sb = q.r.symbols.find((x) => x.name === 'b');
    eq(Array.from(q.vm.vars.slice(sb.slot, sb.slot + 6)), [0, 1, 0, 0, 1, 0]);
  });

  await t('HVAC: each call has its own state; names stay free; clear messages', () => {
    const p = prog('var a, b : bool\nvar x = 0.0', 'a = hyst(x, 1.0, 0.0)\n b = hyst(x + 2.0, 1.0, 0.0)');
    p.step(); eq([p.get('a'), p.get('b')], [0, 1], 'two calls, two states');
    // a program's own names win: old programs keep compiling
    let r = compile('var stage = 1\nvar lag = 2.0\nfunc pid(x: int): int\n  return x + stage\nend\nvar o : int\nloop\n o = pid(3) + int(lag)\nend');
    ok(r.ok, JSON.stringify(r.errors));
    r = compile('var y : float\nloop\n y = pid(true, 1.0, 2.0)\nend');
    ok(!r.ok && /pid takes 8 argument\(s\): pid\(en, sp/.test(r.errors[0].msg) && r.errors[0].line === 3, r.errors[0]?.msg);
    r = compile('var y : float\nvar z = 2.5\nloop\n y = lag(1.0, z)\nend');
    ok(!r.ok && /argument 2 \(tau\) of lag/.test(r.errors[0].msg), r.errors[0]?.msg);
    r = compile('var y : float[2]\nloop\n for i = 0 to 1\n  y[i] = lag(y[i], 1s)\n end\nend');
    ok(r.ok && r.warnings.some((w) => /lag\(\) inside a for loop/.test(w.msg)), 'warned in a for loop');
    // the library brings no warnings, and its state is not in the watch list
    r = compile(`cycle 100ms\nvar y : float\nloop\n y = ${Object.keys(BLOCKS).map((b) => ({
      pid: 'pid(true, 1.0, 2.0, 1.0, 1s, 1s, 0.0, 1.0)', hyst: 'float(int(hyst(1.0, 2.0, 0.0)))', ramp: 'ramp(1.0, 1.0, 1s)', lag: 'lag(1.0, 1s)',
      minrun: 'float(int(minrun(true, 1s, 1s)))', stage: 'float(stage(1.0, 2, 1.0, 0.0, 1s))', trim_respond: 'trim_respond(true, 1, 1.0, 0.0, 2.0, 1.0, 1.0, 1.0, 0, 1s)',
      econ: 'float(int(econ(1.0, 2.0, 3.0, 0.5)))' }[b])).join(' + ')} + ${Object.keys(FUNCS).map((f) => ({
      reset_sched: 'reset_sched(1.0, 0.0, 2.0, 0.0, 1.0)', seq_on: 'float(int(seq_on(0, 1, 0, 2)))', oa_fraction: 'oa_fraction(1.0, 2.0, 0.0)', ftoc: 'ftoc(1.0)', ctof: 'ctof(1.0)',
    }[f] ?? `${f}(1.0, 2.0${['chw_kw', 'air_kw'].includes(f) ? ', 0.0' : ''})`)).join(' + ')}\nend`);
    ok(r.ok, JSON.stringify(r.errors));
    eq(r.warnings.filter((w) => !/'y' is never read/.test(w.msg)), [], 'no warnings from the library');
    eq(r.symbols.filter((s) => !s.lib).map((s) => s.name), ['y']);
    eq(Object.keys(LIBRARY).length, Object.keys(BLOCKS).length + Object.keys(FUNCS).length);
  });
}
