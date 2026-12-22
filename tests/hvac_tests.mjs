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

export async function hvacTests({ t, eq, ok, cTrace, jsTrace }) {
  await t('generators: pulse, saw, triangle and sinewave keep time; C VM == JS VM', () => {
    const p = prog('var en = true\nvar q : bool\nvar sw, tr, sn : float\nvar per = 1000',
      'q = pulse(en, 300ms, 200ms)\n sw = saw(per, 0.0, 10.0)\n tr = triangle(per, -1.0, 1.0)\n sn = sinewave(per, 0.0, 10.0)');
    const seq = [];
    for (let i = 0; i < 10; i++) { p.step(); seq.push(p.get('q') ? 1 : 0); if (i < 6) ok(near(p.get('sw'), i, 1e-5) && near(p.get('tr'), [-1, -0.6, -0.2, 0.2, 0.6, 1][i], 1e-5), `scan ${i}: ${p.get('sw')} ${p.get('tr')}`); }
    eq(seq.join(''), '1110011100', '300 ms on, 200 ms off, starting on');
    ok(near(p.get('sn'), 10 * (0.5 - 0.5 * Math.cos(2 * Math.PI * 0.9)), 1e-4), `sinewave ${p.get('sn')}`);
    p.set('en', 0); p.step(3);
    eq(p.get('q'), 0, 'off while en is false');
    p.set('en', 1); p.step();
    eq(p.get('q'), 1, 'starts afresh, on');
    p.set('per', 0); p.step();
    eq(p.get('sw'), 0, 'period 0 gives lo');
    if (cTrace) eq(cTrace(p.r, [], 40, 'gen'), jsTrace(p.r, [], 40), 'C VM');
  });

  await t('random: in range, every value about as often, a different sequence for each call', () => {
    const p = prog('var d, e, big, one : int\nvar f : float', 'd = random(1, 6)\n e = random(1, 6)\n big = random(-2147483648, 2147483647)\n one = random(5, 5)\n f = randomf(2.0, 3.0)');
    const n = new Array(7).fill(0); let same = 0, fmin = 9, fmax = 0, neg = 0;
    for (let i = 0; i < 6000; i++) {
      p.step();
      n[p.get('d')]++; if (p.get('d') === p.get('e')) same++;
      fmin = Math.min(fmin, p.get('f')); fmax = Math.max(fmax, p.get('f'));
      if (p.get('big') < 0) neg++;
      if (p.get('one') !== 5) throw new Error('random(5, 5)');
    }
    eq(n[0], 0, 'nothing outside 1..6');
    ok(n.slice(1).every((c) => c > 850 && c < 1150), `counts ${n.slice(1)}`);
    ok(same > 800 && same < 1200, `two calls are independent: ${same} equal of 6000`);
    ok(fmin >= 2 && fmax < 3 && fmin < 2.01 && fmax > 2.99, `randomf ${fmin} … ${fmax}`);
    ok(neg > 2700 && neg < 3300, `full int range: ${neg} negative`);
    if (cTrace) eq(cTrace(p.r, [], 50, 'rand'), jsTrace(p.r, [], 50), 'C VM');
    // a variable may still be called random, pulse or saw
    ok(compile('var random = 1\nvar saw = 2.0\nloop\n random = random + 1\n saw = saw + 1.0\nend').ok, 'names stay free');
  });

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
      'oa_fraction(18.0, 22.0, 10.0)', 'oa_fraction(18.0, 22.0, 22.2)', 'chw_kw(10.0, 12.0, 7.0)', 'air_kw(1000.0, 24.0, 13.0)', 'f_to_c(212.0)', 'c_to_f(20.0)'];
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

  await t('HVAC: psychrometrics in SI and I-P agree with ASHRAE (PsychroLib) values', () => {
    // [ip, t, rh, psat, dew point, wet bulb, humidity ratio (g/kg | gr/lb), enthalpy (kJ/kg | Btu/lb), specific volume]
    const ref = [
      [false, 25.0, 50, 3169.2165, 13.864, 17.8894, 9.881, 50.322, 0.858],
      [false, -10.0, 80, 259.9029, -12.4896, -10.6482, 1.2789, -6.8853, 0.747],
      [true, 77.0, 50, 0.4597, 56.9552, 64.1961, 69.167, 29.3016, 13.7444],
      [true, 14.0, 80, 0.0377, 9.5188, 12.8321, 8.9521, 4.7248, 11.9658],
    ];
    const tol = [1e-4, 0.002, 0.002, 0.002, 0.002, 1e-4];
    for (const [ip, tt, rh, ...want] of ref) {
      const s = ip ? '_ip' : '', a = `${tt.toFixed(1)}, ${rh}.0`;
      const fns = [`psat${s}(${tt.toFixed(1)})`, `dewpoint${s}(${a})`, `wetbulb${s}(${a})`, `humratio${s}(${a})`, `enthalpy${s}(${a})`, `specvol${s}(${a})`,
        `rh_dp${s}(${tt.toFixed(1)}, ${want[1]})`, `rh_wb${s}(${tt.toFixed(1)}, ${want[2]})`, `rh_w${s}(${tt.toFixed(1)}, ${want[3]})`];
      const p = prog(`var v : float[${fns.length}]`, fns.map((f, i) => `v[${i}] = ${f}`).join('\n'));
      p.step();
      const sv = p.r.symbols.find((x) => x.name === 'v');
      const got = fns.map((_, i) => fromCells(T.F32, p.vm.vars[sv.slot + i], 0));
      want.forEach((w, i) => ok(i === 0 ? Math.abs(got[i] / w - 1) < tol[i] * 5 : near(got[i], w, tol[i] * Math.max(1, Math.abs(w) / 10)), `${fns[i]} = ${got[i]}, want ${w}`));
      [6, 7, 8].forEach((i) => ok(near(got[i], rh, 0.05), `${fns[i]} = ${got[i]}, want ${rh} %`));
    }
    // edges: saturated, bone dry, out of range
    const q = prog('var v : float[5]', 'v[0] = dewpoint(20.0, 100.0)\n v[1] = wetbulb(20.0, 100.0)\n v[2] = humratio(20.0, 0.0)\n v[3] = rh_dp(20.0, 30.0)\n v[4] = rh_w(20.0, -5.0)');
    q.step();
    const sq = q.r.symbols.find((x) => x.name === 'v');
    const g = [0, 1, 2, 3, 4].map((i) => fromCells(T.F32, q.vm.vars[sq.slot + i], 0));
    ok(near(g[0], 20, 0.01) && near(g[1], 20, 0.01), `saturated: dp ${g[0]}, wb ${g[1]}`);
    eq([g[2], g[3], g[4]], [0, 100, 0], 'dry air; rh limited to 0..100');
  });

  await t('HVAC: unit conversions go both ways and match their definitions', () => {
    const conv = Object.keys(FUNCS).filter((f) => FUNCS[f].group === 'conv');
    const pairs = conv.map((f) => [f, f.replace(/^(\w+?)_to_(\w+)$/, '$2_to_$1')]);
    for (const [a, b] of pairs) ok(FUNCS[b], `${a} has a reverse ${b}`);
    const x = 123.4;
    const p = prog(`var v : float[${conv.length}]`, pairs.map(([a, b], i) => `v[${i}] = ${b}(${a}(${x}))`).join('\n'));
    p.step();
    const sv = p.r.symbols.find((s) => s.name === 'v');
    pairs.forEach(([a, b], i) => ok(near(fromCells(T.F32, p.vm.vars[sv.slot + i], 0), x, 1e-3), `${b}(${a}(x))`));
    const known = { 'c_to_f(100.0)': 212, 'f_to_c(-40.0)': -40, 'c_to_k(0.0)': 273.15, 'pa_to_inwc(498.1778)': 2, 'psi_to_kpa(1.0)': 6.894757, 'bar_to_psi(1.0)': 14.50377,
      'lps_to_cfm(1000.0)': 2118.88, 'm3h_to_cfm(1699.011)': 1000, 'gpm_to_lps(15.85032)': 1, 'kw_to_tons(3.516853)': 1, 'kw_to_btuh(1.0)': 3412.142, 'hp_to_kw(1.0)': 0.7457,
      'ms_to_fpm(1.0)': 196.8504, 'gkg_to_grlb(10.0)': 70, 'kjkg_to_btulb(50.322)': 29.32, 'm3kg_to_ft3lb(0.858)': 13.744, 'kpa_to_ftwc(2.989067)': 1, 'kpa_to_inhg(101.325)': 29.921 };
    const e = Object.keys(known);
    const q = prog(`var v : float[${e.length}]`, e.map((f, i) => `v[${i}] = ${f}`).join('\n'));
    q.step();
    const sq = q.r.symbols.find((s) => s.name === 'v');
    e.forEach((f, i) => ok(near(fromCells(T.F32, q.vm.vars[sq.slot + i], 0), known[f], Math.abs(known[f]) * 2e-4 + 1e-4), `${f} = ${fromCells(T.F32, q.vm.vars[sq.slot + i], 0)}`));
    // I-P plant loads
    const l = prog('var a, b : float', 'a = chw_tons(240.0, 56.0, 44.0)\n b = air_btuh(1000.0, 75.0, 55.0)');
    l.step();
    eq([l.get('a'), l.get('b')], [120, 21600]);
  });

  await t('HVAC: each call has its own state; names stay free; clear messages', () => {
    const p = prog('var a, b : bool\nvar x = 0.0', 'a = hyst(x, 1.0, 0.0)\n b = hyst(x + 2.0, 1.0, 0.0)');
    p.step(); eq([p.get('a'), p.get('b')], [0, 1], 'two calls, two states');
    // a program's own names win: old programs keep compiling
    ok(compile('var __pws = 1.0\nvar y : float\nloop\n y = enthalpy(20.0, 50.0) + __pws\nend').ok, 'a helper\'s name is free for a variable');
    let r = compile('var stage = 1\nvar lag = 2.0\nfunc pid(x: int): int\n  return x + stage\nend\nvar o : int\nloop\n o = pid(3) + int(lag)\nend');
    ok(r.ok, JSON.stringify(r.errors));
    r = compile('var y : float\nloop\n y = pid(true, 1.0, 2.0)\nend');
    ok(!r.ok && /pid takes 8 argument\(s\): pid\(en, sp/.test(r.errors[0].msg) && r.errors[0].line === 3, r.errors[0]?.msg);
    r = compile('var y : float\nvar z = 2.5\nloop\n y = lag(1.0, z)\nend');
    ok(!r.ok && /argument 2 \(tau\) of lag/.test(r.errors[0].msg), r.errors[0]?.msg);
    r = compile('var y : float[2]\nloop\n for i = 0 to 1\n  y[i] = lag(y[i], 1s)\n end\nend');
    ok(r.ok && r.warnings.some((w) => /lag\(\) inside a for loop/.test(w.msg)), 'warned in a for loop');
    r = compile('var y : float\nfunc f(x: float): float\n  return lag(x, 1s)\nend\nloop\n y = f(1.0) + f(2.0)\nend');
    ok(r.ok && r.warnings.some((w) => /lag\(\) in func f, which is called from 2 places/.test(w.msg) && w.line === 3), 'warned in a shared func');
    // the library brings no warnings, and its state is not in the watch list
    r = compile(`cycle 100ms\nvar y : float\nloop\n y = ${Object.keys(BLOCKS).map((b) => ({
      pid: 'pid(true, 1.0, 2.0, 1.0, 1s, 1s, 0.0, 1.0)', hyst: 'float(int(hyst(1.0, 2.0, 0.0)))', ramp: 'ramp(1.0, 1.0, 1s)', lag: 'lag(1.0, 1s)',
      minrun: 'float(int(minrun(true, 1s, 1s)))', stage: 'float(stage(1.0, 2, 1.0, 0.0, 1s))', trim_respond: 'trim_respond(true, 1, 1.0, 0.0, 2.0, 1.0, 1.0, 1.0, 0, 1s)',
      econ: 'float(int(econ(1.0, 2.0, 3.0, 0.5)))',
      pulse: 'float(int(pulse(true, 1s, 1s)))', saw: 'saw(1s, 0.0, 1.0)', triangle: 'triangle(1s, 0.0, 1.0)', sinewave: 'sinewave(1s, 0.0, 1.0)', random: 'float(random(1, 6))', randomf: 'randomf(0.0, 1.0)' }[b])).join(' + ')} + ${Object.keys(FUNCS).map((f) => ({
      seq_on: 'float(int(seq_on(0, 1, 0, 2)))',
    }[f] ?? `${f}(${FUNCS[f].doc.split('(')[1].split(')')[0].split(',').map((_, i) => `${i + 1}.0`).join(', ')})`)).join(' + ')}\nend`);
    ok(r.ok, JSON.stringify(r.errors));
    eq(r.warnings.filter((w) => !/'y' is never read/.test(w.msg)), [], 'no warnings from the library');
    eq(r.symbols.filter((s) => !s.lib).map((s) => s.name), ['y']);
    eq(Object.keys(LIBRARY).length, Object.keys(BLOCKS).length + Object.keys(FUNCS).length);
  });

  await t('HVAC: a NaN input (failed sensor) does not stick in a block', () => {
    const p = prog('var x = 20.0\nvar pv = 20.0\nvar y, l, r, s : float',
      'y = pid(true, 21.0, pv, 10.0, 10s, 1s, 0.0, 100.0)\n l = lag(x, 1s)\n r = ramp(x, 1.0, 1s)\n s = trim_respond(true, 0, 5.0, 0.0, 10.0, x, 1.0, 1.0, 0, 1s)');
    p.step(20);
    const before = ['y', 'l', 'r'].map(p.get);
    p.set('x', NaN); p.set('pv', NaN); p.step(20);
    eq(['l', 'r'].map(p.get), before.slice(1), 'lag and ramp hold');
    const held = p.get('y'); p.step(5);
    ok(held > 0 && held < before[0] && p.get('y') === held, `pid gives its integral part, unchanged: ${held}`);
    ok(p.get('s') === p.get('s'), 'trim_respond keeps a number');
    p.set('x', 25.0); p.set('pv', 21.0); p.step(10);
    ok([p.get('y'), p.get('l'), p.get('r'), p.get('s')].every((v) => Number.isFinite(v)) && p.get('l') > 20, `recovers: ${['y', 'l', 'r', 's'].map(p.get)}`);
  });

  await t('HVAC: blocks share code and a clock; another call costs only its state', () => {
    const slots = (body) => compile(`var y : float\nloop\n${body}\nend`).stats.vars - 1;
    const pid = 'y = pid(true, 1.0, y, 1.0, 1s, 0, 0.0, 1.0)\n';
    ok(slots(pid) <= 18, `one pid: ${slots(pid)} slots`);
    eq(slots(pid.repeat(3)) - slots(pid.repeat(2)), 3, 'a third pid: its 3 state values');
    const img = (body) => compile(`var y : float\nloop\n${body}\nend`).stats.imageBytes;
    ok(img(pid.repeat(3)) - img(pid.repeat(2)) < 40, 'and a few bytes of code');
    // functions that never run at once share their parameters and locals
    eq(slots('y = wetbulb(20.0, 50.0) + enthalpy(20.0, 50.0) + dewpoint(20.0, 50.0)'), slots('y = wetbulb(20.0, 50.0)'));
  });

  await t('frames: functions share memory only when they never run at once', () => {
    const funcs = [
      'func inner(x: int): int', '  var t = x * 2', '  return t + 1', 'end',
      'func outer(x: int): int', '  var u = x + 100', '  var v = inner(x)', '  return u + v + inner(u)', 'end',
      'func side(x: int): int', '  var w = x - 1', '  timer tt', '  if ton(tt, true, 1s) then', '    w = w + 1000', '  end', '  return w', 'end',
      'func one(x: int): int', '  var w = side(x) + 1', '  return w', 'end'].join('\n');
    const p = prog(`var a, b, c, d : int\n${funcs}`, 'a = outer(5)\n b = side(7)\n c = outer(b)\n d = one(1)');
    p.step();
    eq(['a', 'b', 'c', 'd'].map(p.get), [105 + 11 + 211, 6, 106 + 13 + 213, 1]);
    p.step(10);
    eq(['b', 'd'].map(p.get), [1006, 1001], "a function's timer keeps running between calls");
  });
}
