// The HVAC examples ahu_opt, rtu, fcu and chiller2, run in the JS VM through
// scenarios, in SI units and again as their I-P versions (made by
// tools/hvac-units.mjs): does each sequence do what its SOO says? Safety
// rules are checked on every scan of every scenario.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile } from '../ide/js/compiler.js';
import { VM } from '../ide/js/vm.js';
import { T, fromCells } from '../ide/js/num.js';
import { IO } from '../ide/js/opcodes.js';
import { settings, convert } from '../tools/hvac-units.mjs';
import { BOARDS as HW, VARIANTS, variant, docWithTables } from '../tools/hvac-boards.mjs';
import { BOARDS as PROFILES } from '../ide/js/boards.js';
import { sheets } from '../tools/gen-hvac-schematics.mjs';

const TY = { float: T.F32, int: T.I32, bool: T.I32 };
const S = 1000, M = 60000;

// Load an example, optionally patched and converted to I-P. Inputs are set
// with engineering values in SI (ai({ satRaw: 14 }) = 14 °C), converted to
// the program's units and to a 4-20 mA count from the range named in the
// input's comment (SAT_LO..SAT_HI). si('NAME') is a setting's SI value.
export function sim(root, name, { ip = false, invariant, patch, source, board } = {}) {
  let src = source ?? readFileSync(join(root, 'ide/examples', `${name}.tsn`), 'utf8');
  if (patch) src = patch(src);
  if (ip) src = convert(src, 'ip');
  const r = compile(src, board);
  if (!r.ok) throw new Error(`${name}: ${JSON.stringify(r.errors)}`);
  const consts = {};
  for (const m of src.matchAll(/^const\s+(\w+)\s*=\s*(-?\d+(?:\.\d+)?)\b/gm)) consts[m[1]] = +m[2];
  const siOf = Object.fromEntries(settings(src).map((x) => [x.name, x.si]));
  const pins = {};
  for (const m of src.matchAll(/^(input|output)\s+(\w+)\s*:\s*\w+\s*@\s*(\w+)\s*\/\/(.*)$/gm)) {
    // a named slot (XI0 on a board with the I/O expander) is another name for a numbered one
    const [, kind, ch] = /^(DI|DO|AI|AO|PWM)(\d+)$/.exec(board?.aliases?.[m[3]] ?? m[3]);
    const range = /(\w+_LO)\.\.(\w+_HI)/.exec(m[4]);
    pins[m[2]] = { k: IO[kind], c: +ch, range, kind: /\(°C/.test(m[4]) ? 'T' : /\(Pa/.test(m[4]) ? 'P' : '' };
  }
  const io = { val: {} };
  io.read = (k, c) => io.val[`${k}:${c}`] ?? 0;
  io.write = (k, c, v) => { io.val[`${k}:${c}`] = v; };
  const vm = new VM(r.image, io);
  vm.reset();
  const key = (n) => { if (!pins[n]) throw new Error(`no pin ${n}`); return `${pins[n].k}:${pins[n].c}`; };
  const api = {
    r, src, ip, scans: 0,
    has: (n) => !!pins[n],
    si: (n) => { const v = n in siOf ? siOf[n] : consts[n]; if (v === undefined) throw new Error(`no setting ${n}`); return v; },
    set(vals) { for (const [n, v] of Object.entries(vals)) io.val[key(n)] = typeof v === 'boolean' ? +v : Math.round(v); },
    ai(vals) {
      for (const [n, v] of Object.entries(vals)) {
        const p = pins[n];
        let x = v;
        if (ip && p.kind === 'T') x = v * 1.8 + 32;
        if (ip && p.kind === 'P') x = v / 249.0889;
        const lo = consts[p.range[1]], hi = consts[p.range[2]], z = consts.RAW_ZERO, full = consts.RAW_FULL;
        io.val[key(n)] = Math.round(z + (full - z) * (x - lo) / (hi - lo));
      }
    },
    out: (n) => (pins[n] ? io.val[key(n)] ?? 0 : +api.get(n)), // a variable (network point) when not wired
    pct: (n) => (api.out(n) - consts.AO_ZERO) / (1000 - consts.AO_ZERO) * 100,
    get(n, i = 0) {
      const s = r.symbols.find((x) => x.name === n);
      if (!s) throw new Error(`no ${n}`);
      return fromCells(TY[s.type] ?? T.I32, vm.vars[s.slot + i], 0);
    },
    step(ms) {
      for (let i = 0; i < Math.round(ms / r.cycleMs); i++) {
        if (vm.cycle() === 'fault') throw new Error(`${name}: fault`);
        const bad = invariant?.(api.out);
        if (bad) throw new Error(`${name}${ip ? ' (I-P)' : ''}: ${bad}, at ${(api.scans * r.cycleMs / M).toFixed(2)} min`);
        api.scans++;
      }
    },
  };
  return api;
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// safety rules checked on every scan
const AHU_SAFE = (o) => (o('heatV') > 0 && o('coolV') > 0 && 'heating and cooling together')
  || (!o('fanCmd') && (o('oaDamper') || o('coolV') || o('fanSpeed')) && 'damper, cooling or speed with the fan off');
const RTU_SAFE = (o) => {
  const fan = o('fanLo') || o('fanHi');
  return (o('fanLo') && o('fanHi') && 'both fan speeds')
    || ((o('comp1') || o('comp2')) && (o('heat1') || o('heat2')) && 'compressor and heat together')
    || (!fan && (o('comp1') || o('comp2') || o('heat1') || o('heat2')) && 'a stage without the fan')
    || (o('heat2') && !o('heat1') && 'high fire without low fire');
};
const FCU_SAFE = (o) => {
  const n = o('fan1') + o('fan2') + o('fan3');
  return (n > 1 && 'two fan speed relays') || (o('heatV') > 0 && o('coolV') > 0 && 'heating and cooling together')
    || (n === 0 && (o('heatV') || o('coolV')) && 'a valve open with the fan off')
    || (n === 0 && o('ecFan') > 0 && 'EC speed with the fan off');
};
const CHILLER_SAFE = (o) => [1, 2].map((n) => o(`ch${n}`) && !(o(`chwp${n}`) && o(`cwp${n}`)) && `chiller ${n} without its pumps`).find(Boolean)
  || (o('towerFan') && !(o('cwp1') || o('cwp2')) && 'tower fan with no condenser pump');

export async function hvacExampleTests({ t, eq, ok, root }) {
  await t('HVAC examples: every setting has an I-P value that agrees with its SI value', () => {
    for (const f of ['ahu_opt', 'rtu', 'fcu', 'chiller2']) {
      const src = readFileSync(join(root, 'ide/examples', `${f}.tsn`), 'utf8');
      const s = settings(src);
      ok(s.length >= 15, `${f}: only ${s.length} settings with units`);
      for (const x of s) ok(x.ok, `${f}: ${x.name} ${x.si} ${x.siUnit} vs [IP: ${x.ip} ${x.ipUnit}]`);
      eq(convert(convert(src, 'ip'), 'si'), src, `${f}: SI -> I-P -> SI gives the same program`);
      ok(/SEQUENCE OF OPERATION/.test(src), `${f}: has its SOO`);
      // every input and output says its unit, range or meaning
      for (const m of src.matchAll(/^(input|output)\s+(\w+)[^\n]*$/gm)) ok(/\/\/\s*\S/.test(m[0]), `${f}: ${m[2]} has no comment`);
    }
  });

  for (const ip of [false, true]) {
    const U = ip ? ' (I-P)' : ' (SI)';

    await t(`ahu_opt${U}: trim & respond, DCV, economizer, humidity, freeze, fire, sensor faults`, () => {
      const a = sim(root, 'ahu_opt', { ip, invariant: AHU_SAFE });
      const pa = (n) => (ip ? a.si(n) : a.si(n)); // settings' SI values (Pa)
      const dsp0 = ip ? 0.5 * 249.0889 : a.si('DSP_0'), dtrim = ip ? -0.05 * 249.0889 : a.si('DSP_TRIM');
      const dres = ip ? 0.06 * 249.0889 : a.si('DSP_RES');
      a.set({ occupied: true, fanProof: true, freezeOk: true, fireOk: true });
      a.ai({ satRaw: 16, oatRaw: 10, dspRaw: 100, co2Raw: 400 });
      a.step(10 * S);
      eq(a.out('fanCmd'), 1, 'fan on');
      ok(a.pct('fanSpeed') >= a.si('FAN_MIN') - 0.2 && a.pct('fanSpeed') < 100, `soft start ${a.pct('fanSpeed')}`);
      // trim & respond waits T_DELAY (10 min), then trims every 2 min
      a.step(9 * M);
      ok(near(a.get('dspSp'), dsp0, 0.01), `static held at DSP_0 for T_DELAY: ${a.get('dspSp')}`);
      a.step(7 * M);
      ok(near(a.get('dspSp'), dsp0 + 3 * dtrim, 0.05), `three trims: ${a.get('dspSp')} (${pa('DSP_0')})`);
      a.set({ pressReq: true });
      a.step(2 * M);
      ok(near(a.get('dspSp'), dsp0 + 3 * dtrim + dres, 0.05), `one response: ${a.get('dspSp')}`);
      a.set({ pressReq: false });
      // supply air: SAT_MAX with no requests, colder with them
      const satMax = ip ? (65 - 32) / 1.8 : a.si('SAT_MAX'), satRes = ip ? -0.3 / 1.8 : a.si('SAT_RES');
      const satMin = ip ? (55 - 32) / 1.8 : a.si('SAT_MIN');
      ok(near(a.get('satTr'), satMax, 0.01), `SAT reset at SAT_MAX: ${a.get('satTr')}`);
      a.set({ coolReq: true });
      a.step(6 * M);
      ok(near(a.get('satTr'), satMax + 3 * satRes, 0.01), `three responses: ${a.get('satTr')}`);
      ok(near(a.get('satSp'), a.get('satTr'), 0.01), 'cool outside: the reset value applies');
      a.set({ coolReq: false, hiRH: true });
      a.step(S);
      ok(near(a.get('satSp'), satMin, 0.01), `humid return air: SAT_MIN ${a.get('satSp')}`);
      a.set({ hiRH: false });
      // hot outside: SAT_MIN, no economizer
      a.ai({ oatRaw: 30 });
      a.step(5 * M);
      ok(near(a.get('satSp'), satMin, 0.01), `hot outside: ${a.get('satSp')}`);
      eq(a.get('econOk'), 0, 'no economizer above the high limit');
      // DCV: low CO2 = OA_AREA, high = OA_DESIGN, cooling with the economizer off
      a.ai({ satRaw: 20, co2Raw: 400 });
      a.step(3 * M);
      ok(near(a.pct('oaDamper'), a.si('OA_AREA'), 0.2), `minimum OA at low CO2: ${a.pct('oaDamper')}`);
      ok(a.out('coolV') > 0 && a.out('heatV') === 0, 'cooling, no heating');
      a.ai({ co2Raw: 1000 });
      a.step(4 * M);
      ok(near(a.pct('oaDamper'), a.si('OA_DESIGN'), 0.5), `design OA at 1000 ppm: ${a.pct('oaDamper')}`);
      // cool outside: free cooling first
      a.ai({ oatRaw: 12, satRaw: 19 });
      a.step(3 * M);
      eq(a.get('econOk'), 1, 'economizer on');
      ok(a.pct('oaDamper') > a.si('OA_DESIGN'), `economizer opens the damper: ${a.pct('oaDamper')}`);
      // sensor failures
      a.set({ co2Raw: 0 });
      a.step(S);
      ok(near(a.pct('oaDamper'), Math.max(a.si('OA_DESIGN'), a.pct('oaDamper')), 0.01) && a.out('maint') === 1, 'failed CO2: at least OA_DESIGN, maintenance alarm');
      a.ai({ co2Raw: 600 });
      a.set({ oatRaw: 50 });
      a.step(S);
      eq([a.get('econOk'), a.out('maint')], [0, 1], 'failed outdoor sensor: economizer off, alarm');
      ok(near(a.get('satSp'), satMin, 0.01), 'failed outdoor sensor: SAT_MIN');
      a.ai({ oatRaw: 12 });
      a.step(S);
      eq(a.out('maint'), 0, 'sensors good again: no alarm');
      // dirty filter after 60 s
      a.set({ filterDP: true });
      a.step(30 * S);
      eq(a.out('maint'), 0, 'not before 60 s');
      a.step(35 * S);
      eq(a.out('maint'), 1, 'dirty filter');
      a.set({ filterDP: false });
      // freeze stage 1: supply air below FRZ_SAT for 5 min
      a.ai({ satRaw: 3 });
      a.step(6 * M);
      eq([a.get('frz1'), a.get('econOk'), a.out('maint')], [1, 0, 1], 'freeze stage 1');
      a.ai({ satRaw: 14 });
      a.step(2 * M);
      eq(a.get('frz1'), 0, 'stage 1 clears');
      // freeze-stat: off, heating 100 %, latched until the unit is switched off
      a.set({ freezeOk: false });
      a.step(S);
      eq([a.out('fanCmd'), a.pct('heatV'), a.out('alarm'), a.out('coolV'), a.out('oaDamper')], [0, 100, 1, 0, 0], 'freeze-stat trip');
      a.set({ freezeOk: true });
      a.step(S);
      eq(a.out('fanCmd'), 0, 'latched');
      a.set({ occupied: false });
      a.step(S);
      a.set({ occupied: true });
      a.step(S);
      eq(a.out('fanCmd'), 1, 'reset by switching off');
      // fire: fan off, damper closed, alarm
      a.set({ fireOk: false });
      a.step(S);
      eq([a.out('fanCmd'), a.out('oaDamper'), a.out('alarm')], [0, 0, 1], 'fire');
      a.set({ fireOk: true });
      // fan failure and fan in hand
      a.step(M);
      a.set({ fanProof: false });
      a.step(31 * S);
      eq([a.out('alarm'), a.out('coolV'), a.out('oaDamper')], [1, 0, 0], 'fan failure: alarm, loops off');
      a.set({ occupied: false, fanProof: true });
      a.step(31 * S);
      eq(a.out('alarm'), 1, 'fan in hand');
    });

    await t(`rtu${U}: optimum start, economizer, stages, lockouts, lead/lag, dehumidify, safeties`, () => {
      const healthy = { fanProof: true, fireOk: true, c1Ok: true, c2Ok: true, heatOk: true };
      const u = sim(root, 'rtu', { ip, invariant: RTU_SAFE });
      // dead band: at least 2.8 K whatever the settings say
      ok(u.get('occC') - u.get('occH') >= 2.8 - 0.01, `dead band ${u.get('occC') - u.get('occH')}`);
      // hot day, occupied, warm room
      u.set({ ...healthy, occupied: true });
      u.ai({ ztRaw: 27, satRaw: 14, oatRaw: 32, rhRaw: 50 });
      u.step(30 * S);
      eq([u.out('fanLo'), u.out('fanHi')], [1, 0], 'occupied: fan on low');
      ok(near(u.pct('oaDamper'), u.si('OA_MIN'), 0.2), 'ventilation minimum');
      u.step(10 * M);
      eq([u.out('comp1'), u.out('comp2')], [1, 0], 'stage 1 (demand over 70 % for 5 min), compressor 1 leads (equal hours)');
      u.step(5 * M);
      eq([u.out('comp1'), u.out('comp2'), u.out('fanHi'), u.out('fanLo')], [1, 1, 1, 0], 'stage 2 at high speed');
      // compressor 1 trips: 2 carries on
      u.set({ c1Ok: false });
      u.step(S);
      eq([u.out('comp1'), u.out('comp2'), u.out('alarm')], [0, 1, 1], 'trip');
      u.set({ c1Ok: true });
      u.step(61 * M);
      ok(u.get('hours', 1) >= 1, `hours ${u.get('hours', 1)}`);
      // mild day: economizer first (it reaches the supply air target), compressors wait for it
      u.ai({ ztRaw: 25, oatRaw: 15, satRaw: 12.5 });
      u.step(20 * M);
      eq([u.get('econOk'), u.get('cMax')], [1, 0], 'economizer, compressors held');
      // it can't get the supply air down: full open 5 min, compressors may run, damper stays 100 %
      u.ai({ satRaw: 18 });
      u.step(25 * M);
      eq(u.get('cMax'), 2, 'compressors allowed');
      ok(u.out('comp1') + u.out('comp2') >= 1, 'a compressor runs');
      ok(near(u.pct('oaDamper'), 100, 0.2), `integrated economizer: damper full open with DX: ${u.pct('oaDamper')}`);
      // cold: compressors locked out
      u.ai({ oatRaw: 5, satRaw: 14 });
      u.step(6 * M);
      eq([u.out('comp1'), u.out('comp2')], [0, 0], 'compressor lockout');
      // cold room: two heat stages, then furnace lockout stops them at once
      u.ai({ ztRaw: 17 });
      u.step(20 * M);
      eq([u.out('heat1'), u.out('heat2')], [1, 1], 'two heat stages');
      u.set({ heatOk: false });
      u.step(500);
      eq([u.out('heat1'), u.out('heat2'), u.out('alarm')], [0, 0, 1], 'furnace lockout');
      u.set({ heatOk: true });
      // humid room: compressor 1 at low fan speed
      u.ai({ ztRaw: 23, oatRaw: 20, rhRaw: 70 });
      u.step(40 * M);
      eq(u.get('dehum'), 1, 'dehumidifying');
      eq(u.out('comp1') + u.out('comp2'), 1, 'one compressor');
      eq([u.out('fanLo'), u.out('fanHi')], [1, 0], 'low speed');
      // failed zone sensor: stages off, maintenance alarm
      u.set({ ztRaw: 0 });
      u.step(6 * M);
      eq([u.out('comp1') + u.out('comp2') + u.out('heat1') + u.out('heat2'), u.out('maint')], [0, 1], 'zone sensor failed');
      u.ai({ ztRaw: 23 });
      // fire: everything off at once
      u.step(M);
      u.set({ fireOk: false });
      u.step(500);
      eq([u.out('fanLo'), u.out('fanHi'), u.out('oaDamper'), u.out('alarm')], [0, 0, 0, 1], 'fire shutdown');

      // optimum start: 3.1 K below the occupied heating setpoint needs 46.5 min,
      // so in a 120 min window recovery starts after about 73.5 min
      const o = sim(root, 'rtu', { ip, invariant: RTU_SAFE });
      o.set({ ...healthy, preOcc: true });
      o.ai({ ztRaw: 18, satRaw: 20, oatRaw: 5, rhRaw: 50 });
      o.step(70 * M);
      eq(o.get('recov'), 0, 'too early to start');
      eq(o.out('heat1'), 0, 'no heat yet (setback holds 15.6 C)');
      o.step(6 * M);
      eq(o.get('recov'), 1, 'recovery started');
      o.step(5 * M);
      ok(o.out('heat1') === 1 && o.out('oaDamper') === 0, 'heating with the outdoor air closed');
      o.set({ occupied: true, preOcc: false });
      o.step(30 * S);
      ok(o.pct('oaDamper') >= o.si('OA_MIN') - 0.2, 'occupied: outdoor air open');

      // the safeties act inside a stage's minimum run time, too
      for (const [what, set] of [['fan proof lost', { fanProof: false }], ['fire', { fireOk: false }], ['trip', { c1Ok: false }]]) {
        const v = sim(root, 'rtu', { ip, invariant: RTU_SAFE });
        v.set({ ...healthy, occupied: true });
        v.ai({ ztRaw: 27, satRaw: 14, oatRaw: 32, rhRaw: 50 });
        v.step(10 * M);
        eq(v.out('comp1'), 1, `${what}: compressor 1 has just started`);
        v.set(set);
        v.step(500);
        eq(v.out('comp1'), 0, `${what}: compressor 1 stops at once`);
      }
    });

    await t(`fcu${U}: modes, dead band, fan speeds, EC fan, dehumidify, condensate, window, sensor faults`, () => {
      const f = sim(root, 'fcu', { ip, invariant: FCU_SAFE });
      f.set({ sched: true, present: true, winShut: true, drainOk: true, adjRaw: 500 });
      f.ai({ rtRaw: 22.5, datRaw: 20, rhRaw: 50 });
      f.step(M);
      eq([f.out('fan1'), f.out('fan2'), f.out('fan3')], [1, 0, 0], 'occupied, comfortable: speed 1 for ventilation');
      ok(near(f.pct('ecFan'), f.si('EC_SPEED1'), 0.2), `EC speed 1: ${f.pct('ecFan')}`);
      eq(f.out('heatV') + f.out('coolV'), 0, 'dead band: valves closed');
      ok(f.get('spC') - f.get('spH') >= 2.8 - 0.01, `dead band at least 2.8 K: ${f.get('spC') - f.get('spH')}`);
      // too warm: cooling, high speed
      f.ai({ rtRaw: 26 });
      f.step(10 * M);
      ok(f.pct('coolV') > 50 && f.out('heatV') === 0, `cooling ${f.pct('coolV')}`);
      eq(f.out('fan3'), 1, 'high speed');
      ok(near(f.pct('ecFan'), 100, 0.2), 'EC full speed');
      // discharge air low limit
      const before = f.out('coolV');
      f.ai({ datRaw: 10.5 });
      f.step(2 * M);
      ok(f.out('coolV') < before / 2, `low limit ${before} -> ${f.out('coolV')}`);
      // condensate pan full
      f.ai({ datRaw: 16 });
      f.set({ drainOk: false });
      f.step(S);
      eq([f.out('coolV'), f.out('alarm')], [0, 1], 'pan full');
      f.set({ drainOk: true });
      // knob: the setpoints move together, at most ADJ
      f.set({ adjRaw: 1000 });
      f.step(S);
      const adjK = ip ? 3.0 / 1.8 : f.si('ADJ'), occC = ip ? (76 - 32) / 1.8 : f.si('OCC_COOL');
      ok(near(f.get('spC'), occC + adjK, 0.01), `knob: ${f.get('spC')}`);
      f.set({ adjRaw: 500 });
      // humid room in the dead band: cooling valve at DEHUM_VALVE, speed 1
      f.ai({ rtRaw: 23, rhRaw: 72 });
      f.step(30 * M);
      eq(f.get('dehum'), 1, 'dehumidifying');
      ok(f.pct('coolV') >= f.si('DEHUM_VALVE') - 0.5 && f.out('fan1') === 1, `dehum valve ${f.pct('coolV')} at speed 1`);
      f.ai({ rhRaw: 50 });
      // nobody there: standby, wider band, fan off with no load
      f.set({ present: false });
      f.ai({ rtRaw: 23.5 });
      f.step(16 * M);
      eq(f.get('mode'), 2, 'standby');
      f.step(30 * M);
      eq(f.out('fan1') + f.out('fan2') + f.out('fan3') + f.out('coolV'), 0, 'standby: fan off');
      // window open in winter: off, then frost protection
      f.set({ winShut: false });
      f.ai({ rtRaw: 15 });
      f.step(10 * M);
      eq(f.out('fan1') + f.out('fan2') + f.out('fan3') + f.out('heatV'), 0, 'window open: off');
      f.ai({ rtRaw: 6 });
      f.step(10 * M);
      ok(f.out('heatV') > 0 && f.out('fan1') + f.out('fan2') + f.out('fan3') === 1, 'frost protection');
      // failed room sensor: valves closed, alarm
      f.set({ rtRaw: 0 });
      f.step(S);
      eq([f.out('heatV'), f.out('coolV'), f.out('maint')], [0, 0, 1], 'room sensor failed');

      // 2-pipe, cooling only: no heating in a cold room
      const c = sim(root, 'fcu', { ip, invariant: FCU_SAFE, patch: (s) => s.replace(/const  HEATING    = true/, 'const  HEATING    = false') });
      c.set({ sched: true, present: true, winShut: true, drainOk: true, adjRaw: 500 });
      c.ai({ rtRaw: 15, datRaw: 20, rhRaw: 50 });
      c.step(10 * M);
      eq(c.out('heatV'), 0, 'cooling-only unit never heats');
    });

    await t(`chiller2${U}: reset, staging, lead, faults, flows, tower, idle circulation, sensor faults`, () => {
      const c = sim(root, 'chiller2', { ip, invariant: CHILLER_SAFE });
      const healthy = { ch1Ok: true, ch2Ok: true, chwFlow: true, cwFlow: true };
      // 5.6 K across one chiller at FLOW: about 100 % of CAP
      c.set({ ...healthy, enable: true });
      c.ai({ supRaw: 6.7, retRaw: 12.5, cwsRaw: 30, wbRaw: 24 });
      c.step(10 * S);
      eq([c.out('chwp1'), c.out('cwp1'), c.out('ch1')], [1, 1, 0], 'pumps first');
      c.step(10 * M + 30 * S);
      eq([c.out('ch1'), c.out('ch2')], [1, 0], 'lead chiller after its power-up off time');
      c.step(11 * M);
      eq([c.out('ch1'), c.out('ch2')], [1, 1], 'second chiller above 90 %');
      // two chillers move twice the water: 1.3 K across them is about 23 %: back to one after 10 min below 40 %
      c.ai({ retRaw: 8.0 });
      let waited = 0;
      while (c.out('ch1') + c.out('ch2') === 2 && waited < 30 * M) { c.step(10 * S); waited += 10 * S; }
      eq(c.out('ch1') + c.out('ch2'), 1, 'back to one');
      ok(waited >= 10 * M, `not before 10 min: ${waited / M}`);
      const off = c.out('ch1') ? 2 : 1;
      eq([c.out(`chwp${off}`), c.out(`cwp${off}`)], [1, 1], 'pumps run on');
      c.step(3 * M + 10 * S);
      eq([c.out(`chwp${off}`), c.out(`cwp${off}`)], [0, 0], 'then stop');
      // load output: one chiller at FLOW x 1.3 K, as % of LOAD_HI
      const flow = ip ? 1189 / 15.8503 : c.si('FLOW'), loadHi = ip ? 1137 * 3.51685 : c.si('LOAD_HI');
      const exp = 100 * flow * 4.19 * 1.3 / loadHi;
      ok(near(c.pct('loadOut'), exp, 0.6), `load output ${c.pct('loadOut')} % (expected ${exp.toFixed(1)})`);
      // setpoint: requests make it colder, none warmer, within CHW_MIN..CHW_MAX
      c.step(20 * M);
      const spSite = (pct) => { const lo = ip ? 32 : 0, hi = ip ? 68 : 20; return lo + (hi - lo) * pct / 100; };
      const warm = spSite(c.pct('spOut'));
      c.set({ chwReq: true });
      c.step(10 * M);
      ok(spSite(c.pct('spOut')) < warm, `colder on request: ${warm} -> ${spSite(c.pct('spOut'))}`);
      c.set({ chwReq: false });
      // condenser water: wet bulb + approach; fan runs at 30 C
      const appr = ip ? 7 / 1.8 : c.si('APPROACH');
      ok(near(c.get('cwSp'), 24 + appr, 0.1), `wet bulb + approach: ${c.get('cwSp')}`);
      ok(c.out('towerFan') === 1 && c.pct('towerV') >= c.si('TOWER_MIN') - 0.2, 'tower fan');
      // cold condenser water: bypass opens, fan off
      c.ai({ cwsRaw: 15, wbRaw: 2 });
      c.step(10 * M);
      ok(c.pct('bypassV') > 50 && c.out('towerFan') === 0, `bypass ${c.pct('bypassV')}`);
      // sensor faults
      c.set({ wbRaw: 0 });
      c.step(S);
      const cwMax = ip ? (85 - 32) / 1.8 : c.si('CW_MAX');
      ok(near(c.get('cwSp'), cwMax, 0.01) && c.out('alarm') === 1, 'failed wet bulb: CW_MAX, alarm');
      c.set({ cwsRaw: 0 });
      c.step(S);
      ok(c.out('towerFan') === 1 && near(c.pct('towerV'), 100, 0.2), 'failed condenser sensor: tower fan 100 %');
      c.ai({ wbRaw: 24, cwsRaw: 30 });
      c.step(S);
      // the running chiller faults: the other takes over
      const lead = c.get('lead');
      c.set({ [lead === 0 ? 'ch1Ok' : 'ch2Ok']: false });
      c.step(S);
      eq(c.out(lead === 0 ? 'ch1' : 'ch2'), 0, 'faulted chiller stops at once');
      c.step(11 * M);
      eq(c.out(lead === 0 ? 'ch2' : 'ch1'), 1, 'standby takes over');
      eq(c.out('alarm'), 1, 'fault alarm');
      // lost condenser flow stops the chillers at once
      c.set({ ...healthy });
      c.step(M);
      c.set({ cwFlow: false });
      c.step(S);
      eq(c.out('ch1') + c.out('ch2'), 0, 'no condenser flow: chillers off');
      c.step(25 * S);
      eq(c.out('alarm'), 1, 'flow alarm');
      c.set({ ...healthy, enable: false });
      c.step(20 * M);
      eq(c.out('ch1') + c.out('ch2') + c.out('chwp1') + c.out('chwp2'), 0, 'plant off');
      ok(c.get('hours', 0) + c.get('hours', 1) >= 1, 'hours counted');
      eq(c.get('lead'), c.get('hours', 1) < c.get('hours', 0) ? 1 : 0, 'lead = fewer hours');

      // switched off inside the chiller's minimum run: its pumps must stay with it
      const e = sim(root, 'chiller2', { ip, invariant: CHILLER_SAFE });
      e.set({ ...healthy, enable: true });
      e.ai({ supRaw: 6.7, retRaw: 9, cwsRaw: 30, wbRaw: 24 });
      e.step(11 * M);
      eq(e.out('ch1'), 1, 'chiller 1 started');
      e.set({ enable: false });
      e.step(M);
      eq(e.out('ch1'), 1, 'held by its minimum run');
      e.step(18 * M);
      eq(e.out('ch1') + e.out('chwp1') + e.out('cwp1'), 0, 'then off, pumps after it');

      // idle tower circulation (STAG_IDLE shortened to 1 h for the test)
      const d = sim(root, 'chiller2', { ip, invariant: CHILLER_SAFE, patch: (s) => s.replace(/STAG_IDLE  = 24h/, 'STAG_IDLE  = 1h') });
      d.set({ ...healthy });
      d.ai({ supRaw: 10, retRaw: 10, cwsRaw: 25, wbRaw: 20 });
      d.step(59 * M);
      eq(d.out('cwp1') + d.out('cwp2'), 0, 'idle');
      d.step(2 * M);
      eq([d.out('cwp1') + d.out('cwp2'), d.out('towerFan'), d.out('ch1') + d.out('ch2')], [1, 0, 0], 'one condenser pump circulates, fan and chillers off');
      d.step(10 * M);
      eq(d.out('cwp1') + d.out('cwp2'), 0, 'for STAG_RUN only');
    });
  }

  // the examples on ESP32-C6, ESP32-S3, Pico and Pico 2 (tools/hvac-boards.mjs)
  const only = (a, vals) => Object.fromEntries(Object.entries(vals).filter(([n]) => a.has(n)));
  const RUN = {
    ahu_opt: (a) => {
      a.set({ occupied: true, fanProof: true, freezeOk: true, fireOk: true });
      a.ai(only(a, { satRaw: 20, oatRaw: 30, dspRaw: 100, co2Raw: 600 }));
      a.step(20 * M);
      return [[a.out('fanCmd'), 1, 'fan runs'], [a.out('coolV') > 0, true, 'cooling'], [a.out('alarm'), 0, 'no alarm'], [a.out('maint'), 0, 'no maintenance alarm']];
    },
    rtu: (a) => {
      a.set({ occupied: true, fanProof: true, fireOk: true, c1Ok: true, c2Ok: true, heatOk: true });
      a.ai(only(a, { ztRaw: 27, satRaw: 14, oatRaw: 32, rhRaw: 50 }));
      a.step(15 * M);
      return [[a.out('comp1'), 1, 'compressor 1'], [a.out('alarm'), 0, 'no alarm'], [a.out('maint'), 0, 'no maintenance alarm']];
    },
    fcu: (a) => {
      a.set(only(a, { sched: true, present: true, winShut: true, drainOk: true, adjRaw: 500 }));
      a.ai(only(a, { rtRaw: 26, datRaw: 18, rhRaw: 50 }));
      a.step(10 * M);
      return [[a.out('coolV') > 0, true, 'cooling'], [a.out('fan1') + a.out('fan2') + a.out('fan3'), 1, 'one fan speed'], [a.out('alarm') + a.out('maint'), 0, 'no alarm']];
    },
    chiller2: (a) => {
      a.set({ enable: true, ch1Ok: true, ch2Ok: true, chwFlow: true, cwFlow: true });
      a.ai(only(a, { supRaw: 6.7, retRaw: 10, cwsRaw: 30, wbRaw: 24 }));
      a.step(12 * M);
      return [[a.out('ch1'), 1, 'chiller 1'], [a.out('chwp1'), 1, 'its pump relay'], [a.out('towerFan'), 1, 'tower fan'], [a.out('alarm'), 0, 'no alarm']];
    },
  };
  const SAFE = { ahu_opt: AHU_SAFE, rtu: RTU_SAFE, fcu: FCU_SAFE, chiller2: CHILLER_SAFE };
  await t('HVAC examples on ESP32-C6, ESP32-S3, Pico and Pico 2: each variant fits its board and runs', () => {
    let n = 0;
    for (const app of Object.keys(VARIANTS)) {
      for (const [k, v] of Object.entries(VARIANTS[app])) {
        if (v.rating === 'no') continue;
        for (const prof of [HW[k].profile, HW[k].also].filter(Boolean)) {
          const board = PROFILES.find((b) => b.name === prof);
          const a = sim(root, app, { source: variant(app, k), board, invariant: SAFE[app] });
          for (const [got, want, what] of RUN[app](a)) eq(got, want, `${app} on ${prof}: ${what}`);
          n++;
        }
      }
    }
    eq(n, 28, 'variants tested');
  });

  await t('HVAC guide: the board tables are up to date (node tools/hvac-boards.mjs --doc)', () => {
    const doc = readFileSync(join(root, 'docs/HVAC_EXAMPLES.md'), 'utf8');
    ok(doc === docWithTables(doc), 'run node tools/hvac-boards.mjs --doc');
  });

  await t('HVAC guide: the schematic sheets are up to date and linked (node tools/gen-hvac-schematics.mjs)', () => {
    const doc = readFileSync(join(root, 'docs/HVAC_EXAMPLES.md'), 'utf8');
    for (const [name, svg] of Object.entries(sheets())) {
      let file = '';
      try { file = readFileSync(join(root, 'docs/wiring', `${name}.svg`), 'utf8'); } catch { /* missing */ }
      ok(file === svg, `docs/wiring/${name}.svg is stale or missing: run node tools/gen-hvac-schematics.mjs`);
      ok(doc.includes(`(wiring/${name}.svg)`), `the guide does not link ${name}.svg`);
    }
  });
}
