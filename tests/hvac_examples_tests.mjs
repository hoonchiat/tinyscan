// The optimised HVAC examples (ahu_opt, rtu, fcu, chiller2), run in the JS VM
// through scenarios: does each sequence do what its comments say?

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile } from '../ide/js/compiler.js';
import { VM } from '../ide/js/vm.js';
import { T, fromCells } from '../ide/js/num.js';
import { IO } from '../ide/js/opcodes.js';

const TY = { float: T.F32, int: T.I32, bool: T.I32 };

// load an example; set inputs by name, read outputs and variables by name,
// and run for a time (ms) with step()
function sim(root, name, invariant) {
  const src = readFileSync(join(root, 'ide/examples', `${name}.tsn`), 'utf8');
  const r = compile(src);
  if (!r.ok) throw new Error(`${name}: ${JSON.stringify(r.errors)}`);
  const pins = {};
  for (const m of src.matchAll(/^(?:input|output)\s+(\w+)\s*:\s*\w+\s*@\s*(DI|DO|AI|AO)(\d+)/gm)) pins[m[1]] = [IO[m[2]], +m[3]];
  const io = { val: {} };
  io.read = (k, c) => io.val[`${k}:${c}`] ?? 0;
  io.write = (k, c, v) => { io.val[`${k}:${c}`] = v; };
  const vm = new VM(r.image, io);
  vm.reset();
  const set = (vals) => { for (const [n, v] of Object.entries(vals)) { const [k, c] = pins[n]; io.val[`${k}:${c}`] = typeof v === 'boolean' ? +v : Math.round(v); } };
  const out = (n) => { const [k, c] = pins[n]; return io.val[`${k}:${c}`] ?? 0; };
  const get = (n, i = 0) => {
    const s = r.symbols.find((x) => x.name === n);
    if (!s) throw new Error(`no ${n}`);
    return fromCells(TY[s.type] ?? T.I32, vm.vars[s.slot + i], 0);
  };
  const step = (ms) => {
    for (let i = 0; i < Math.round(ms / r.cycleMs); i++) {
      if (vm.cycle() === 'fault') throw new Error(`${name}: fault`);
      const bad = invariant?.(out);
      if (bad) throw new Error(`${name}: ${bad}, at ${(api.scans * r.cycleMs / 60000).toFixed(2)} min`);
      api.scans++;
    }
  };
  const api = { r, set, out, get, step, vm, scans: 0 };
  return api;
}

// safety rules checked on every scan of every scenario
const AHU_SAFE = (o) => (o('heatV') > 0 && o('coolV') > 0 && 'heating and cooling together')
  || (!o('fan') && (o('damperO') || o('coolV') || o('fanSpeed')) && 'damper, cooling or speed with the fan off');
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
    || (n === 0 && (o('heatV') || o('coolV')) && 'a valve open with the fan off');
};
const CHILLER_SAFE = (o) => [1, 2].map((n) => o(`ch${n}`) && !(o(`chwp${n}`) && o(`cwp${n}`)) && `chiller ${n} without its pumps`).find(Boolean)
  || (o('tower') && !(o('cwp1') || o('cwp2')) && 'tower fan with no condenser pump');
const S = 1000, M = 60000;
const tenths = (c) => c * 10;                // tenths of a degree
const oat = (c) => (c + 40) * 10;            // -40..+60 C scale

export async function hvacExampleTests({ t, eq, ok, root }) {
  await t('ahu_opt: static and supply air trim & respond, DCV, economizer, freeze', () => {
    const a = sim(root, 'ahu_opt', AHU_SAFE);
    a.set({ occupied: true, fanProof: true, satRaw: tenths(16), oatRaw: oat(10), sapRaw: 200, co2Raw: 200 });
    a.step(10 * S);
    eq(a.out('fan'), 1, 'fan on');
    ok(a.out('fanSpeed') >= 300 && a.out('fanSpeed') < 1000, `soft start, ${a.out('fanSpeed')}`);
    // no requests: the static setpoint trims 10 Pa every 2 min
    a.step(6 * M);
    ok(Math.abs(a.get('spSap') - 220) < 0.01, `static sp ${a.get('spSap')} after 3 trims`);
    a.set({ sapReq: true });
    a.step(2 * M);
    ok(Math.abs(a.get('spSap') - 235) < 0.01, `+15 Pa for a request: ${a.get('spSap')}`);
    // supply air: stays at the warmest with no cooling requests, colder with them
    eq(+a.get('spTr').toFixed(2), 18, 'SAT reset starts at the warmest');
    a.set({ coolReq: true });
    a.step(15 * M);
    ok(Math.abs(a.get('spTr') - 17.4) < 0.01, `three responses of -0.2 C: ${a.get('spTr')}`);
    // warm weather: SAT_MIN whatever the reset says
    a.set({ oatRaw: oat(30), coolReq: false });
    a.step(5 * M);
    ok(Math.abs(a.get('spSat') - 12.8) < 0.01, `hot outside: ${a.get('spSat')}`);
    eq(a.get('econOk'), 0, 'no economizer above the high limit');
    // DCV: 400 ppm = 15 %, 1000 ppm = 40 %; supply air too warm and economizer off, damper at the minimum
    a.set({ co2Raw: 200, satRaw: tenths(20) });
    a.step(3 * M);
    eq(a.out('damperO'), 150, 'minimum outdoor air at low CO2');
    ok(a.out('coolV') > 0 && a.out('heatV') === 0, 'mechanical cooling, no heating');
    a.set({ co2Raw: 500 });
    a.step(3 * M);
    ok(Math.abs(a.out('damperO') - 400) <= 2, `more outdoor air at 1000 ppm: ${a.out('damperO')}`);
    // cool outside: free cooling before the valve
    a.set({ oatRaw: oat(12), satRaw: tenths(19) });
    a.step(3 * M);
    eq(a.get('econOk'), 1, 'economizer on');
    ok(a.out('damperO') > 400, `economizer opens the damper: ${a.out('damperO')}`);
    // freeze-stat: fan off, heating full open, alarm, latched until the unit is off
    a.set({ freeze: true });
    a.step(S);
    eq([a.out('fan'), a.out('heatV'), a.out('alarm'), a.out('coolV')], [0, 1000, 1, 0], 'freeze trip');
    a.set({ freeze: false });
    a.step(S);
    eq(a.out('fan'), 0, 'stays tripped');
    a.set({ occupied: false });
    a.step(S);
    a.set({ occupied: true });
    a.step(S);
    eq(a.out('fan'), 1, 'reset by switching off');
  });

  await t('rtu: economizer first, stages with lockouts, lead/lag, dehumidify, smoke', () => {
    const u = sim(root, 'rtu', RTU_SAFE);
    // hot day, occupied, warm room: economizer off, compressors stage up
    u.set({ occupied: true, fanProof: true, ztRaw: tenths(27), satRaw: tenths(14), oatRaw: oat(32), rhRaw: 500 });
    u.step(30 * S);
    eq([u.out('fanLo'), u.out('fanHi')], [1, 0], 'occupied: fan on low');
    eq(u.out('damperO'), 200, 'ventilation minimum');
    u.step(7 * M);   // the zone loop builds up in about a minute, then the 5 min stage delay
    eq([u.out('comp1'), u.out('comp2')], [1, 0], 'stage 1, compressor 1 leads (equal hours)');
    u.step(5 * M);
    eq([u.out('comp1'), u.out('comp2'), u.out('fanHi'), u.out('fanLo')], [1, 1, 1, 0], 'stage 2 and high speed');
    eq(u.out('heat1') + u.out('heat2'), 0, 'no heat while cooling');
    // compressor 1 trips: compressor 2 carries on, alarm
    u.set({ trip1: true });
    u.step(S);
    eq([u.out('comp1'), u.out('comp2'), u.out('alarm')], [0, 1, 1], 'trip');
    u.set({ trip1: false });
    // run hours count
    u.step(61 * M);
    ok(u.get('hours', 1) >= 1, `compressor 2 hours ${u.get('hours', 1)}`);
    // mild day: economizer first, compressors held off while it can cope
    u.set({ ztRaw: tenths(25), oatRaw: oat(15) });
    u.step(20 * M);
    eq(u.get('econOk'), 1, 'economizer on at 15 C outside');
    eq(u.get('cMax'), 0, 'compressors wait for the economizer');
    ok(u.out('damperO') > 200, `damper ${u.out('damperO')}`);
    // the economizer can't get the supply air down: 5 min fully open, then compressors may run
    u.set({ satRaw: tenths(18) });
    u.step(15 * M);
    eq(u.get('cMax'), 2, 'compressors allowed after 5 min at full economizer');
    // cold outside: compressors locked out
    u.set({ oatRaw: oat(5), satRaw: tenths(14) });
    u.step(2 * M);
    eq([u.out('comp1'), u.out('comp2')], [0, 0], 'locked out at 5 C outside (after the min run)');
    // cold room in winter: gas heat stages, never with cooling
    u.set({ ztRaw: tenths(17) });
    u.step(20 * M);
    eq([u.out('heat1'), u.out('heat2'), u.out('comp1'), u.out('comp2')], [1, 1, 0, 0], 'two heat stages');
    // humid room, neither too warm nor too cold: compressor 1 at low speed
    u.set({ ztRaw: tenths(22.5), oatRaw: oat(20), rhRaw: 650 });
    u.step(35 * M);   // the heating loop winds down first
    eq(u.get('dehum'), 1, 'dehumidifying');
    eq(u.out('comp1') + u.out('comp2'), 1, 'one compressor');
    eq([u.out('fanLo'), u.out('fanHi')], [1, 0], 'at low fan speed');
    // smoke: everything off
    u.set({ smoke: true });
    u.step(S);
    eq([u.out('fanLo'), u.out('fanHi'), u.out('damperO'), u.out('alarm')], [0, 0, 0, 1], 'smoke shutdown');
    eq(u.out('comp1') + u.out('comp2') + u.out('heat1') + u.out('heat2'), 0, 'stages stop at once, whatever their min run');
    // the safeties act inside a stage's minimum run time, too
    for (const [what, set] of [['fan proof lost', { fanProof: false }], ['smoke', { smoke: true }], ['trip', { trip1: true }]]) {
      const v = sim(root, 'rtu', RTU_SAFE);
      v.set({ occupied: true, fanProof: true, ztRaw: tenths(27), satRaw: tenths(14), oatRaw: oat(32), rhRaw: 500 });
      v.step(7 * M);
      eq(v.out('comp1'), 1, `${what}: compressor 1 has just started`);
      v.set(set);
      v.step(500);
      eq(v.out('comp1'), 0, `${what}: compressor 1 stops at once, inside its 3 min minimum run`);
    }
  });

  await t('fcu: occupied, standby and window modes, fan speed follows load, condensate', () => {
    const f = sim(root, 'fcu', FCU_SAFE);
    f.set({ sched: true, present: true, rtRaw: tenths(22), adjRaw: 500, datRaw: tenths(20) });
    f.step(M);
    eq([f.out('fan1'), f.out('fan2'), f.out('fan3')], [1, 0, 0], 'occupied, comfortable: speed 1 for ventilation');
    eq(f.out('heatV') + f.out('coolV'), 0, 'dead band: both valves closed');
    // too warm: cooling, faster fan; never heat
    f.set({ rtRaw: tenths(25.5) });
    f.step(10 * M);
    ok(f.out('coolV') > 500 && f.out('heatV') === 0, `cooling ${f.out('coolV')}`);
    eq(f.out('fan3'), 1, 'high speed at high load');
    eq(f.out('fan1') + f.out('fan2') + f.out('fan3'), 1, 'one speed relay');
    // discharge air near 12 C: the low limit closes the valve down
    const before = f.out('coolV');
    f.set({ datRaw: tenths(11.5) });
    f.step(2 * M);
    ok(f.out('coolV') < before / 2, `low limit: ${before} -> ${f.out('coolV')}`);
    // condensate pan full: no cooling, alarm
    f.set({ datRaw: tenths(16), drain: true });
    f.step(10 * S);
    eq([f.out('coolV'), f.out('alarm')], [0, 1], 'pan full');
    f.set({ drain: false });
    // the knob: +2 C moves the cooling setpoint to 25 C
    f.set({ adjRaw: 1000 });
    f.step(S);
    ok(Math.abs(f.get('spC') - 25) < 0.01, `spC ${f.get('spC')}`);
    // nobody there for 15 min, room in the wider dead band: fan stops after its run-on
    f.set({ adjRaw: 500, present: false, rtRaw: tenths(23.5) });
    f.step(16 * M);
    eq(f.get('mode'), 1, 'standby');
    f.step(30 * M);
    eq([f.out('fan1'), f.out('fan2'), f.out('fan3'), f.out('coolV')], [0, 0, 0, 0], 'standby: fan off, no load');
    // window open in winter: off, then frost protection below 8 C
    f.set({ window: true, rtRaw: tenths(15) });
    f.step(10 * M);
    eq(f.out('fan1') + f.out('fan2') + f.out('fan3') + f.out('heatV'), 0, 'window open: off');
    f.set({ rtRaw: tenths(6) });
    f.step(10 * M);
    ok(f.out('heatV') > 0 && f.out('fan1') + f.out('fan2') + f.out('fan3') === 1, 'frost protection heats');
  });

  await t('chiller2: reset, load staging, lead by hours, fault standby, pumps, tower', () => {
    const c = sim(root, 'chiller2', CHILLER_SAFE);
    // 5 K across one chiller at 24 L/s = 503 kW: more than 90 % of 500 kW
    c.set({ enable: true, flowOk: true, supRaw: tenths(7), retRaw: tenths(12), cwsRaw: tenths(27), wbRaw: oat(22) });
    c.step(10 * S);
    eq([c.out('chwp1'), c.out('cwp1'), c.out('ch1')], [1, 1, 0], 'pumps first');
    c.step(30 * S);
    eq(c.out('ch1'), 0, 'after power-up the chiller waits out its 10 min off time');
    c.step(10 * M);
    eq(c.out('ch1'), 1, 'chiller 1 runs');
    eq(c.out('ch2'), 0, 'one chiller at first');
    // a later start, with the pumps stopped: 30 s of pumping first
    c.set({ enable: false });
    c.step(25 * M);
    eq(c.out('chwp1') + c.out('ch1'), 0, 'all off');
    c.set({ enable: true });
    const first = c.get('lead') === 0 ? ['chwp1', 'ch1'] : ['chwp2', 'ch2'];
    c.step(10 * S);
    eq([c.out(first[0]), c.out(first[1])], [1, 0], 'pump on, chiller waits');
    c.step(30 * S);
    eq(c.out(first[1]), 1, 'chiller after 30 s of pumping');
    for (let i = 0; i < 66; i++) {      // 11 min, checking every 10 s
      c.step(10 * S);
      for (const n of [1, 2]) if (c.out(`ch${n}`)) ok(c.out(`chwp${n}`) && c.out(`cwp${n}`), `chiller ${n} runs without its pumps`);
    }
    eq([c.out('ch1'), c.out('ch2')], [1, 1], 'second chiller after 10 min above 90 %');
    // both at 2.5 K: 25 % each, below 40 %: back to one after 10 min (and its 15 min min run)
    c.set({ retRaw: tenths(8) });
    let waited = 0;
    while (c.out('ch1') + c.out('ch2') === 2 && waited < 30 * M) { c.step(10 * S); waited += 10 * S; }
    eq(c.out('ch1') + c.out('ch2'), 1, 'back to one chiller');
    ok(waited >= 10 * M, `not before 10 min below 40 %: ${waited / M} min`);
    const off = c.out('ch1') ? 2 : 1;
    // a chiller never runs without its pumps (minrun can keep it on after the request goes)
    eq([c.out(`chwp${off}`), c.out(`cwp${off}`)], [1, 1], "the stopped chiller's pumps run on");
    c.step(3 * M + 10 * S);
    eq([c.out(`chwp${off}`), c.out(`cwp${off}`)], [0, 0], 'then stop');
    // trim & respond: no requests for 20 min -> warmer
    const sp0 = c.out('spOut');
    c.set({ chwReq: true });
    c.step(10 * M);
    ok(c.out('spOut') < sp0, `colder on request: ${sp0} -> ${c.out('spOut')}`);
    c.set({ chwReq: false });
    c.step(30 * M);
    ok(c.out('spOut') >= 60 && c.out('spOut') <= 100, `within 6..10 C: ${c.out('spOut')}`);
    // condenser water: 22 + 4 = 26 C; 27 C leaving the tower: fan runs
    eq(c.get('cwSp'), 26, 'wet bulb + approach');
    ok(c.out('tower') === 1 && c.out('towerV') >= 200, `tower fan ${c.out('towerV')}`);
    // winter start, cold condenser water: bypass opens, fan off
    c.set({ cwsRaw: tenths(15), wbRaw: oat(2) });
    c.step(5 * M);
    eq(c.get('cwSp'), 20, 'clamped at CW_MIN');
    ok(c.out('bypassV') > 500 && c.out('tower') === 0, `bypass ${c.out('bypassV')}`);
    // the running chiller faults: the other takes over, alarm
    const lead = c.get('lead');
    c.set({ [lead === 0 ? 'fault1' : 'fault2']: true });
    c.step(11 * M);
    eq([c.out('ch1'), c.out('ch2')], lead === 0 ? [0, 1] : [1, 0], 'standby chiller takes over');
    eq(c.out('alarm'), 1, 'fault alarm');
    c.set({ fault1: false, fault2: false, enable: false });
    c.step(20 * M);
    eq(c.out('ch1') + c.out('ch2') + c.out('chwp1') + c.out('chwp2'), 0, 'plant off');
    // run hours were counted, and the lead is now the chiller with fewer
    ok(c.get('hours', 0) + c.get('hours', 1) >= 1, `hours ${c.get('hours', 0)}, ${c.get('hours', 1)}`);
    eq(c.get('lead'), c.get('hours', 1) < c.get('hours', 0) ? 1 : 0, 'lead = fewer hours');
    // no flow: chillers stop, alarm
    c.set({ enable: true, flowOk: false, retRaw: tenths(12) });
    c.step(M);
    eq([c.out('ch1') + c.out('ch2'), c.out('alarm')], [0, 1], 'low flow');
  });
}
