#!/usr/bin/env node
// The four HVAC examples on real boards: ESP32-C6, ESP32-S3, Raspberry Pi
// Pico and Pico 2. The examples use the Generic board's 8 DI, 8 DO, 4 AI and
// 4 AO; these boards have fewer field channels, so each example gets an I/O
// allocation per board: a point is wired to a slot, written or read by a BMS
// over the TinyScan link ("network point"), or merged with another output in
// the wiring. This file holds those allocations, writes the program for a
// board, and writes the tables of docs/HVAC_EXAMPLES.md (board matrix,
// allocations, bills of materials).
//
//   node tools/hvac-boards.mjs ahu_opt esp32c6 > ahu_opt_c6.tsn   the program for a board
//   node tools/hvac-boards.mjs rtu picox > rtu_pico.tsn           ... with the I/O expander
//   node tools/hvac-boards.mjs --doc                              update the guide's tables
//
// The tests compile every variant for its board and run it.

import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---- Boards ------------------------------------------------------------------
// Field channels only: the ESP32 boards' DI4 is the BOOT button (GPIO0 or
// GPIO9, a strapping pin: a contact closed at power-up would start the
// bootloader) and their AO2..AO4 are the on-board RGB LED, so neither is used.
// The 4-20 mA inputs use a 100 ohm shunt: 4 mA = 0.4 V, 20 mA = 2.0 V, which
// stays in the ADC's linear range with room for over-range. The counts below
// follow from the ADC's full scale (3.3 V on the RP2040/RP2350, about 3.1 V on
// the ESP32s, which varies from chip to chip: calibrate on site).
export const BOARDS = {
  esp32c6: {
    title: 'ESP32-C6', board: 'ESP32-C6-DevKitC-1', profile: 'ESP32-C6 (IDF port)',
    pins: { DI: ['GPIO18', 'GPIO19', 'GPIO20', 'GPIO21'], DO: ['GPIO22', 'GPIO23', 'GPIO10', 'GPIO11'], AI: ['GPIO0', 'GPIO1', 'GPIO2', 'GPIO3'], AO: ['GPIO6', 'GPIO7'], PWM: ['GPIO4', 'GPIO5'] },
    raw: { RAW_ZERO: 129, RAW_FULL: 645, RAW_FAULT: 116 }, fs: 3.1,
  },
  esp32s3: {
    title: 'ESP32-S3', board: 'ESP32-S3-DevKitC-1', profile: 'ESP32-S3 (IDF port)',
    pins: { DI: ['GPIO4', 'GPIO5', 'GPIO6', 'GPIO7'], DO: ['GPIO15', 'GPIO16', 'GPIO17', 'GPIO18'], AI: ['GPIO1', 'GPIO2'], AO: ['GPIO39', 'GPIO40'], PWM: ['GPIO10', 'GPIO11'] },
    raw: { RAW_ZERO: 129, RAW_FULL: 645, RAW_FAULT: 116 }, fs: 3.1,
  },
  pico: {
    title: 'Pico / Pico 2', board: 'Raspberry Pi Pico or Pico 2', profile: 'RP2040 Pico', also: 'RP2350 Pico 2',
    pins: {
      DI: ['GP2 (4)', 'GP3 (5)', 'GP4 (6)', 'GP5 (7)', 'GP6 (9)', 'GP7 (10)', 'GP8 (11)', 'GP9 (12)'],
      DO: ['GP10 (14)', 'GP11 (15)', 'GP12 (16)', 'GP13 (17)', 'GP14 (19)', 'GP15 (20)', 'GP16 (21)', 'GP25 (on-board LED)'],
      AI: ['GP26 (31)', 'GP27 (32)', 'GP28 (34)'], AO: ['GP18 (24)', 'GP19 (25)', 'GP20 (26)', 'GP21 (27)'], PWM: [],
    },
    raw: { RAW_ZERO: 121, RAW_FULL: 606, RAW_FAULT: 109 }, fs: 3.3,
  },
};
// The same boards with the TinyScan I/O expander (runtime/src/ts_xio.h) on
// their I2C pins: an MCP23017 for 8 contacts (XI0..XI7) and 8 relays
// (XO0..XO7), an ADS1115 for 4 analog inputs (XA0..XA3, 0..1000 = 0..2.048 V);
// the 0-10 V outputs stay on the board's own pins. With a 100 ohm shunt,
// 4 mA = 0.4 V = 195 and 20 mA = 2.0 V = 977 on every board, and the
// ADS1115's reference doesn't vary from chip to chip as an ESP32's ADC does.
const XPINS = {
  XI: Array.from({ length: 8 }, (_, i) => `GPA${i} (${21 + i})`),
  XO: Array.from({ length: 8 }, (_, i) => `GPB${i} (${1 + i})`),
  XA: Array.from({ length: 4 }, (_, i) => `AIN${i} (${4 + i})`),
};
const XRAW = { RAW_ZERO: 195, RAW_FULL: 977, RAW_FAULT: 176 };
for (const [k, base, sda, scl] of [['esp32c6x', 'esp32c6', 'GPIO15', 'GPIO9'], ['esp32s3x', 'esp32s3', 'GPIO8', 'GPIO9'], ['picox', 'pico', 'GP0 (1)', 'GP1 (2)']]) {
  const b = BOARDS[base];
  BOARDS[k] = {
    title: `${b.title} + expander`, board: `${b.board} with the I/O expander`, base,
    profile: b.profile.replace(/ \(IDF port\)$/, '') + ' + I/O expander', also: b.also && `${b.also} + I/O expander`,
    pins: { ...XPINS, AO: b.pins.AO, PWM: b.pins.PWM }, sda, scl, raw: XRAW, fs: 2.048,
  };
}
export const BOARD_KEYS = ['esp32c6', 'esp32s3', 'pico', 'esp32c6x', 'esp32s3x', 'picox'];
export const NATIVE_KEYS = ['esp32c6', 'esp32s3', 'pico'];
export const XIO_KEYS = ['esp32c6x', 'esp32s3x', 'picox'];

// ---- Points of each example and the field device on each --------------------
// kind: DI (contact), DO (relay), AI (4-20 mA), POT (potentiometer), AO (0-10 V)
const P = (name, kind, device) => ({ name, kind, device });
export const APPS = {
  ahu_opt: {
    title: 'ahu_opt: VAV air handling unit',
    points: [
      P('occupied', 'DI', 'Time switch or BMS relay contact'),
      P('fanProof', 'DI', 'Fan dP switch 20–300 Pa (or the VFD run relay)'),
      P('freezeOk', 'DI', 'Freeze-stat, capillary, manual reset, NC'),
      P('fireOk', 'DI', 'Fire alarm panel relay, NC (by the fire contractor)'),
      P('filterDP', 'DI', 'Filter dP switch 50–500 Pa'),
      P('pressReq', 'DI', 'Pressure request contact from the VAV system'),
      P('coolReq', 'DI', 'Cooling request contact from the VAV system'),
      P('hiRH', 'DI', 'Return air humidistat, 30–90 % RH'),
      P('satRaw', 'AI', 'Duct temperature transmitter, Pt1000, 4–20 mA, 0–50 °C'),
      P('oatRaw', 'AI', 'Outdoor temperature transmitter, 4–20 mA, −40–60 °C, sun shield'),
      P('dspRaw', 'AI', 'Duct static pressure transmitter, 4–20 mA, 0–500 Pa'),
      P('co2Raw', 'AI', 'CO2 transmitter, NDIR, 4–20 mA, 0–2000 ppm'),
      P('fanCmd', 'DO', 'VFD run input'),
      P('alarm', 'DO', 'Critical alarm to the BMS or a lamp'),
      P('maint', 'DO', 'Maintenance alarm to the BMS or a lamp'),
      P('heatV', 'AO', 'Heating valve actuator, 0–10 V'),
      P('coolV', 'AO', 'Chilled water valve actuator, 0–10 V'),
      P('oaDamper', 'AO', 'Outdoor air damper actuator, 0–10 V, spring return'),
      P('fanSpeed', 'AO', 'VFD speed reference input, 0–10 V'),
    ],
  },
  rtu: {
    title: 'rtu: packaged rooftop unit',
    points: [
      P('occupied', 'DI', 'Time switch or BMS relay contact'),
      P('preOcc', 'DI', 'Optimum start window contact (time switch)'),
      P('fanProof', 'DI', 'Fan dP switch or current switch'),
      P('fireOk', 'DI', 'Duct smoke detector / fire panel relay, NC'),
      P('c1Ok', 'DI', 'Compressor 1 safety chain auxiliary contact, NC'),
      P('c2Ok', 'DI', 'Compressor 2 safety chain auxiliary contact, NC'),
      P('heatOk', 'DI', 'Furnace controller lockout contact, NC'),
      P('filterDP', 'DI', 'Filter dP switch 50–500 Pa'),
      P('ztRaw', 'AI', 'Room temperature transmitter, 4–20 mA, 0–50 °C'),
      P('satRaw', 'AI', 'Duct temperature transmitter, 4–20 mA, 0–80 °C'),
      P('oatRaw', 'AI', 'Outdoor temperature transmitter, 4–20 mA, −40–60 °C'),
      P('rhRaw', 'AI', 'Room humidity transmitter, 4–20 mA, 0–100 % RH'),
      P('fanLo', 'DO', 'Fan low-speed contactor coil, 24 V AC'),
      P('fanHi', 'DO', 'Fan high-speed contactor coil, 24 V AC'),
      P('comp1', 'DO', 'Compressor 1 contactor coil, 24 V AC'),
      P('comp2', 'DO', 'Compressor 2 contactor coil, 24 V AC'),
      P('heat1', 'DO', 'Furnace W1 (low fire) input'),
      P('heat2', 'DO', 'Furnace W2 (high fire) input'),
      P('alarm', 'DO', 'Critical alarm to the BMS or a lamp'),
      P('maint', 'DO', 'Maintenance alarm to the BMS or a lamp'),
      P('oaDamper', 'AO', 'Economizer damper actuator, 0–10 V, spring return'),
    ],
  },
  fcu: {
    title: 'fcu: fan coil unit',
    points: [
      P('sched', 'DI', 'Time switch or BMS relay contact'),
      P('present', 'DI', 'Occupancy sensor (PIR), relay output'),
      P('winShut', 'DI', 'Window contact (reed), NC'),
      P('drainOk', 'DI', 'Condensate float switch, NC'),
      P('rtRaw', 'AI', 'Room temperature transmitter, 4–20 mA, 0–50 °C'),
      P('adjRaw', 'POT', 'Setpoint knob, 10 kΩ linear potentiometer'),
      P('datRaw', 'AI', 'Discharge air temperature transmitter, 4–20 mA, 0–50 °C'),
      P('rhRaw', 'AI', 'Room humidity transmitter, 4–20 mA, 0–100 % RH'),
      P('fan1', 'DO', 'Fan speed 1 (motor tap, via the unit\'s relay)'),
      P('fan2', 'DO', 'Fan speed 2'),
      P('fan3', 'DO', 'Fan speed 3'),
      P('alarm', 'DO', 'Critical alarm to the BMS or a lamp'),
      P('maint', 'DO', 'Maintenance alarm to the BMS or a lamp'),
      P('heatV', 'AO', 'Hot water valve actuator, 0–10 V (4-pipe only)'),
      P('coolV', 'AO', 'Chilled water valve actuator, 0–10 V'),
      P('ecFan', 'AO', 'EC fan speed input, 0–10 V (EC units only)'),
    ],
  },
  chiller2: {
    title: 'chiller2: two-chiller plant',
    points: [
      P('enable', 'DI', 'Plant enable: time switch or BMS relay contact'),
      P('ch1Ok', 'DI', 'Chiller 1 common alarm relay, NC'),
      P('ch2Ok', 'DI', 'Chiller 2 common alarm relay, NC'),
      P('chwFlow', 'DI', 'Chilled water paddle flow switch'),
      P('cwFlow', 'DI', 'Condenser water paddle flow switch'),
      P('chwReq', 'DI', 'Chilled water request contact from the BMS'),
      P('supRaw', 'AI', 'Immersion temperature transmitter, 4–20 mA, 0–30 °C, thermowell'),
      P('retRaw', 'AI', 'Immersion temperature transmitter, 4–20 mA, 0–30 °C, thermowell'),
      P('cwsRaw', 'AI', 'Immersion temperature transmitter, 4–20 mA, 0–50 °C, thermowell'),
      P('wbRaw', 'AI', 'Outdoor temperature and humidity transmitter with wet bulb output, 4–20 mA'),
      P('ch1', 'DO', 'Chiller 1 remote start/stop input'),
      P('ch2', 'DO', 'Chiller 2 remote start/stop input'),
      P('chwp1', 'DO', 'Chilled water pump 1 starter coil'),
      P('chwp2', 'DO', 'Chilled water pump 2 starter coil'),
      P('cwp1', 'DO', 'Condenser water pump 1 starter coil'),
      P('cwp2', 'DO', 'Condenser water pump 2 starter coil'),
      P('towerFan', 'DO', 'Cooling tower VFD run input'),
      P('alarm', 'DO', 'Common alarm to the BMS or a lamp'),
      P('spOut', 'AO', 'Chiller setpoint input, 0–10 V (both chillers in parallel)'),
      P('towerV', 'AO', 'Cooling tower VFD speed reference, 0–10 V'),
      P('bypassV', 'AO', 'Tower bypass valve actuator, 0–10 V'),
      P('loadOut', 'AO', 'Plant load to the BMS, 0–10 V'),
    ],
  },
};

const DECL = /^(input|output)(\s+)(\w+)(\s*:\s*)(\w+)(\s*@\s*)(\w+)(\s*)\/\/\s*(.*)$/;

// ---- Allocations -------------------------------------------------------------
// A point not listed keeps its Generic slot. 'BMS' = network point: an input
// becomes a variable the BMS writes (a sensor's 4-20 mA count, see the guide),
// an output a variable the BMS reads; without a BMS the sequence's fallback
// for that point applies. { with: 'x' } = no relay of its own: started
// together with output x (a 2-pole relay).
// rating: full | bms (every function, some points through a BMS) |
//         reduced (functions lost, fallbacks used) | no
export const VARIANTS = {
  ahu_opt: {
    esp32c6: {
      rating: 'bms', summary: 'Requests, filter and humidity contacts through a BMS',
      map: { filterDP: 'BMS', pressReq: 'BMS', coolReq: 'BMS', hiRH: 'BMS', oaDamper: 'PWM0', fanSpeed: 'PWM1' },
    },
    esp32s3: {
      rating: 'reduced', summary: 'No outdoor or CO2 sensor: no economizer, supply air at SAT_MIN, design outdoor air (suits hot, humid climates)',
      map: { filterDP: 'BMS', pressReq: 'BMS', coolReq: 'BMS', hiRH: 'BMS', satRaw: 'AI0', dspRaw: 'AI1', oatRaw: 'BMS', co2Raw: 'BMS', oaDamper: 'PWM0', fanSpeed: 'PWM1' },
    },
    pico: {
      rating: 'bms', summary: 'CO2 through a BMS (or design outdoor air)',
      map: { co2Raw: 'BMS' },
    },
  },
  rtu: {
    esp32c6: { rating: 'no', summary: 'Needs 8 contacts and 8 relays; the board has 4 and 4' },
    esp32s3: { rating: 'no', summary: 'Needs 8 contacts, 8 relays and 4 analog inputs; the board has 4, 4 and 2' },
    pico: {
      rating: 'bms', summary: 'Humidity through a BMS; maintenance alarm on the on-board LED and the BMS',
      map: { rhRaw: 'BMS', maint: 'DO7' },
    },
  },
  fcu: {
    esp32c6: {
      rating: 'bms', summary: 'Maintenance alarm through the BMS (no relay)',
      map: { maint: 'BMS', ecFan: 'PWM0' },
    },
    esp32s3: {
      rating: 'reduced', summary: 'No discharge air sensor (no low limit, cooling valve at most 70 %) and no knob (setpoint offset from a BMS)',
      map: { rtRaw: 'AI0', rhRaw: 'AI1', datRaw: 'BMS', adjRaw: 'BMS', maint: 'BMS', ecFan: 'PWM0' },
    },
    pico: {
      rating: 'bms', summary: 'No local knob: the setpoint offset comes from a BMS',
      map: { rtRaw: 'AI0', datRaw: 'AI1', rhRaw: 'AI2', adjRaw: 'BMS' },
    },
  },
  chiller2: {
    esp32c6: { rating: 'no', summary: 'Needs 6 contacts and 8 relays; the board has 4 and 4' },
    esp32s3: { rating: 'no', summary: 'Needs 6 contacts, 8 relays and 4 analog inputs; the board has 4, 4 and 2' },
    pico: {
      rating: 'reduced', summary: 'Each chiller\'s two pumps on one 2-pole relay (no idle tower circulation); wet bulb through a BMS (else condenser water at CW_MAX)',
      map: { wbRaw: 'BMS', cwp1: { with: 'chwp1' }, cwp2: { with: 'chwp2' }, towerFan: 'DO4', alarm: 'DO5' },
    },
  },
};

// With the expander every point has a channel: a Generic DIn, DOn, AIn goes to
// XIn, XOn, XAn; AOn to the board's AOn (on the ESP32s, AO2 and AO3 are the RGB
// LED, so the third and fourth 0-10 V outputs are PWM0 and PWM1).
for (const app of Object.keys(VARIANTS)) {
  const src = readFileSync(join(ROOT, 'ide/examples', `${app}.tsn`), 'utf8');
  for (const k of XIO_KEYS) {
    const map = {};
    for (const line of src.split('\n')) {
      const m = DECL.exec(line);
      if (!m) continue;
      const [, kind, n] = /^(DI|DO|AI|AO)(\d+)$/.exec(m[7]);
      const ao = k === 'picox' || +n < 2 ? `AO${n}` : `PWM${n - 2}`;
      map[m[3]] = { DI: `XI${n}`, DO: `XO${n}`, AI: `XA${n}`, AO: ao }[kind];
    }
    VARIANTS[app][k] = { rating: 'full', summary: 'Every point on its own channel (contacts, relays and analog inputs on the expander)', map };
  }
}

export const RATING = {
  full: 'Full',
  bms: 'Yes, with a BMS',
  reduced: 'Reduced',
  no: 'No',
};

const DEFAULTS = { adjRaw: 500 }; // a network input's value with no BMS (sensors: 0 = failed)

// ---- The program for a board ------------------------------------------------------

export function variant(app, boardKey, src = readFileSync(join(ROOT, 'ide/examples', `${app}.tsn`), 'utf8')) {
  const v = VARIANTS[app][boardKey], b = BOARDS[boardKey];
  if (!v || v.rating === 'no') throw new Error(`${app} is not supported on ${b.title}: ${v?.summary}`);
  const map = v.map ?? {};
  const dropped = [];
  let out = src.split('\n').map((line) => {
    const m = DECL.exec(line);
    if (!m || !(m[3] in map)) return line;
    const [, dir, sp, name, colon, type, at, slot, gap, comment] = m;
    const to = map[name];
    if (to === 'BMS' || typeof to === 'object') {
      dropped.push(name);
      const why = to === 'BMS'
        ? (dir === 'input' ? `network point, written by the BMS (was ${slot})` : `network point, read by the BMS (was ${slot})`)
        : `no relay on this board: started by ${to.with}'s 2-pole relay (was ${slot})`;
      const init = dir === 'input' ? ` = ${DEFAULTS[name] ?? (type === 'bool' ? 'false' : 0)}` : '';
      return `var    ${name} : ${type}${init}`.padEnd(32) + ` // ${why}: ${comment}`;
    }
    const nt = to.startsWith('PWM') && type === 'int' ? 'pwm' : type;
    return `${dir}${sp}${name}${colon}${nt}${at}${to}${' '.repeat(Math.max(1, gap.length + slot.length - to.length + type.length - nt.length))}// ${comment}`;
  }).join('\n');
  // a sensor written by the BMS: no maintenance alarm when no BMS writes it
  for (const n of dropped) {
    const bad = n.replace(/Raw$/, 'Bad');
    if (bad === n) continue;
    out = out.replace(new RegExp(`^(  (?:maint|sensorBad) = .*?)(?: or ${bad}\\b|\\b${bad} or )`, 'm'), '$1');
  }
  for (const [k, val] of Object.entries(b.raw)) {
    out = out.replace(new RegExp(`^(const\\s+${k}\\s*=\\s*)(-?\\d+)( *)`, 'm'), (m0, h, num, sp) => h + String(val).padEnd(num.length + sp.length));
  }
  const head = `// Board variant for ${b.board}, made by tools/hvac-boards.mjs: ${v.summary}.\n` +
    `// 4-20 mA inputs on a 100 ohm shunt${b.base ? ', read by the ADS1115' : ''} (RAW_ZERO, RAW_FULL, RAW_FAULT set for it). Wiring: docs/HVAC_EXAMPLES.md.\n`;
  return out.replace(/^program /m, `${head}program `);
}

// ---- Tables for the guide --------------------------------------------------------
function slotOf(app, boardKey, p) {
  const v = VARIANTS[app][boardKey];
  if (v.rating === 'no') return null;
  const generic = /@\s*(\w+)/.exec(readFileSync(join(ROOT, 'ide/examples', `${app}.tsn`), 'utf8').split('\n').find((l) => DECL.test(l) && DECL.exec(l)[3] === p.name))[1];
  return v.map?.[p.name] ?? generic;
}

function cell(app, boardKey, p) {
  const s = slotOf(app, boardKey, p);
  if (s === 'BMS') return 'BMS';
  if (typeof s === 'object') return `with ${s.with}`;
  const [, kind, n] = /^(DI|DO|AI|AO|PWM|XI|XO|XA)(\d+)$/.exec(s);
  return `${s} · ${BOARDS[boardKey].pins[kind][+n]}`;
}

// physical channels a variant uses
export function channels(app, boardKey) {
  const c = { DI: 0, DO: 0, DO2: 0, AI: 0, POT: 0, AO: 0, LED: 0, X: BOARDS[boardKey].base ? 1 : 0 };
  if (VARIANTS[app][boardKey].rating === 'no') return null;
  for (const p of APPS[app].points) {
    const s = slotOf(app, boardKey, p);
    if (s === 'BMS' || typeof s === 'object') continue;
    if (boardKey === 'pico' && s === 'DO7') c.LED++;
    else if (p.kind === 'DO' && Object.values(VARIANTS[app][boardKey].map ?? {}).some((x) => typeof x === 'object' && x.with === p.name)) c.DO2++;
    else c[p.kind]++;
  }
  return c;
}

function matrix() {
  const rows = ['| Application | ' + BOARD_KEYS.map((k) => BOARDS[k].title).join(' | ') + ' |', '|---|' + BOARD_KEYS.map(() => '---').join('|') + '|'];
  for (const app of Object.keys(APPS)) {
    rows.push(`| **${app}** | ` + BOARD_KEYS.map((k) => {
      const v = VARIANTS[app][k];
      return `**${RATING[v.rating]}**: ${v.summary}`;
    }).join(' | ') + ' |');
  }
  return rows.join('\n');
}

function allocation(app) {
  const rows = [`| Point | Kind | Field device | ${BOARD_KEYS.map((k) => BOARDS[k].title).join(' | ')} |`, '|---|---|---|' + BOARD_KEYS.map(() => '---').join('|') + '|'];
  for (const p of APPS[app].points) {
    rows.push(`| \`${p.name}\` | ${p.kind === 'POT' ? 'AI (pot)' : p.kind} | ${p.device} | ` + BOARD_KEYS.map((k) => {
      const c = VARIANTS[app][k].rating === 'no' ? '—' : cell(app, k, p);
      return c.startsWith('PWM') ? c + ' (as AO)' : c;
    }).join(' | ') + ' |');
  }
  return rows.join('\n');
}

// bill of materials: controller parts by channel, then the field devices
const BOM_COMMON = [
  ['A1', 'MCU board', (k) => ({ esp32c6: 'Espressif ESP32-C6-DevKitC-1-N8', esp32s3: 'Espressif ESP32-S3-DevKitC-1-N8R8', pico: 'Raspberry Pi Pico (RP2040) or Pico 2 (RP2350), no W' })[BOARDS[k].base ?? k], () => 1],
  ['PS1', '24 V DC power supply, DIN rail, NEC Class 2 / LPS, UL 62368-1 or UL 61010-1, CE', () => 'Mean Well HDR-30-24 (24 V 1.5 A) or equal', () => 1],
  ['F1', 'Fuse 1 A time-lag, UL 248-14', () => 'Littelfuse 0452001.MRL (NANO² 452)', () => 1],
  ['D1', 'Reverse polarity diode, Schottky 40 V 3 A', () => 'SS34 (SMC)', () => 1],
  ['L1', 'Common-mode choke, ≥ 1 A, ≥ 1 mH', () => 'Würth WE-CMB series or equal', () => 1],
  ['D2', 'TVS 33 V, 600 W, unidirectional', () => 'Littelfuse SMBJ33A', () => 1],
  ['C1', 'Electrolytic 100 µF 50 V, 105 °C', () => 'Panasonic EEU-FR1H101', () => 1],
  ['C2, C4', 'Ceramic 1 µF 50 V X7R 1206', () => '', () => 2],
  ['U1', 'DC/DC converter 24 V → 5 V 1 A, UL 62368-1', () => 'RECOM R-78E5.0-1.0', () => 1],
  ['C3', 'Ceramic 10 µF 25 V X5R 1206', () => '', () => 1],
  ['D3', 'Schottky 40 V 1 A (Pico VSYS OR-ing)', () => 'SS14 (SMA)', (k) => (k.startsWith('pico') ? 1 : 0)],
  ['LED1, R1', 'Power LED green + 10 kΩ', () => '', () => 1],
  ['R2, C5', 'Functional earth: 1 MΩ 0.25 W + 4.7 nF 1 kV', () => '', () => 1],
  ['F2', 'PTC 0.2 A 60 V, contact wetting supply', () => 'Bourns MF-R020', (k, c) => (c.DI ? 1 : 0)],
  ['J', 'Plug-in terminal blocks 5.08 mm, UL 1059 (300 V, 10 A), per position', () => 'Phoenix Contact MSTB 2,5/..-ST-5,08 + MSTBA 2,5/..-G-5,08', (k, c) => 3 + 2 * (c.DI + c.DO + c.DO2 + c.AI + c.AO) + 3 * c.POT],
  ['PCB', 'FR-4, UL 94 V-0, UL 796 recognized, 4 layers (solid ground plane)', () => '', () => 1],
  ['ENC', 'DIN-rail enclosure, UL 94 V-0, IP20 inside a panel', () => 'Phoenix Contact ME-MAX or BC series, or equal', () => 1],
];
const BOM_CH = [
  // [refs, description, part, kind, qty per channel (or per group)]
  ['U10', 'Optocoupler, 5 kV, UL 1577 / VDE', 'Lite-On LTV-817', 'DI', 1],
  ['R10', '4.7 kΩ 0.25 W 1206 (LED current, about 5 mA at 24 V)', '', 'DI', 1],
  ['R11', '22 kΩ 0.125 W (across the LED: ignores leakage)', '', 'DI', 1],
  ['D11', '1N4148W (reverse protection of the LED)', '', 'DI', 1],
  ['D10', 'TVS 33 V 400 W', 'Littelfuse SMAJ33A', 'DI', 1],
  ['R12, R13', '10 kΩ pull-up to 3V3 + 1 kΩ series to the GPIO', '', 'DI', 2],
  ['C10', '100 nF 50 V X7R (debounce, ESD)', '', 'DI', 1],
  ['U20', 'Relay driver, 8 channels, 3.3 V inputs, built-in clamp diodes and input pull-downs', 'Toshiba TBD62083APG (DIP-18) or TBD62083AFWG', 'DOgroup', 1],
  ['K20…', 'Relay 1 NO 12 A 250 V AC, 24 V DC coil, reinforced insulation, UL 508 / ENEC', 'Omron G2RL-1A DC24', 'DO', 1],
  ['K22, K23', 'Relay 2 NO/NC 8 A 250 V AC, 24 V DC coil (two pumps on one relay)', 'Omron G2RL-2 DC24', 'DO2', 1],
  ['RV20…', 'Varistor across the contact (24 V AC loads; S07K275 for 230 V AC)', 'TDK S07K30', 'DOall', 1],
  ['LD20…, R20…', 'Relay LED + 4.7 kΩ across the coil', '', 'DOall', 1],
  ['Q30', 'NPN 80 V 1 A, SOT-223 (loop supply limiter, pass)', 'Nexperia BCP56', 'AI', 1],
  ['Q31', 'NPN 65 V (loop supply limiter, sense)', 'Nexperia BC846B', 'AI', 1],
  ['R31, R30', '22 Ω (limit about 30 mA) + 4.7 kΩ (bias)', '', 'AI', 2],
  ['R32', 'Shunt 100 Ω 0.1 % 25 ppm/K 0.25 W', 'Vishay TNPW1206 series', 'AI', 1],
  ['R33, C30 (R35, C31)', '10 kΩ + 100 nF C0G/X7R (ADC filter, 1 ms)', '', 'AIall', 2],
  ['D32 (D34)', 'Dual Schottky clamp to 3V3 and GND', 'Nexperia BAT54S', 'AIall', 1],
  ['D30, D31', 'TVS 30 V 400 W (signal and loop terminals)', 'Littelfuse SMAJ30A', 'AI', 2],
  ['R34', '470 Ω (3V3 feed of the potentiometer, short-circuit limit)', '', 'POTN', 1],
  ['R34', '6.2 kΩ 1 % (3V3 feed of the potentiometer: top of the knob about 2.04 V, in the ADS1115\'s 2.048 V range)', '', 'POTX', 1],
  ['D33', 'TVS 5 V 400 W (potentiometer wiper terminal)', 'Littelfuse SMAJ5.0A', 'POT', 1],
  ['U40', 'Dual Schmitt buffer, 3.3 V (isolates the PWM pin: no load on strapping pins)', 'TI SN74LVC2G17DBVR', 'AOgroup2', 1],
  ['U41', 'Dual op-amp, 3–30 V, −40…125 °C', 'TI LM2904BIDR', 'AOgroup2', 1],
  ['R40, R41, C40, C41', '2-pole filter: 2 × 10 kΩ + 2 × 1 µF X7R', '', 'AO', 4],
  ['R42, R43', 'Gain: 20.0 kΩ + 9.76 kΩ 0.1 % (gain 3.05: 3.3 V → 10 V)', '', 'AO', 2],
  ['R44', '100 Ω output resistor', '', 'AO', 1],
  ['D40', 'TVS 15 V 400 W (output terminal)', 'Littelfuse SMAJ15A', 'AO', 1],
  ['C20, C42…', '100 nF decoupling per IC', '', 'IC', 1],
  ['U50', 'I/O expander, 16 bits, I2C, 3.3 V (address 0x20)', 'Microchip MCP23017-E/SO', 'X', 1],
  ['U51', 'ADC 16 bits, 4 inputs, I2C, internal reference (address 0x48)', 'TI ADS1115IDGSR', 'X', 1],
  ['R50, R51', '4.7 kΩ I2C pull-ups (SDA, SCL)', '', 'X', 2],
  ['R52, C52', 'MCP23017 RESET: 10 kΩ pull-up + 100 nF (power-on reset)', '', 'X', 2],
  ['R53, R54', '33 Ω in SDA and SCL at the MCU (edge rate, ESD)', '', 'X', 2],
  ['C50, C51, C53', '100 nF decoupling + 1 µF bulk at U50/U51', '', 'X', 3],
];

function bom(app) {
  const ks = BOARD_KEYS.filter((k) => VARIANTS[app][k].rating !== 'no');
  const ch = Object.fromEntries(ks.map((k) => [k, channels(app, k)]));
  const head = `| Ref | Description | Example part | ${ks.map((k) => BOARDS[k].title).join(' | ')} |`;
  const sep = '|---|---|---|' + ks.map(() => '---:').join('|') + '|';
  const rows = [head, sep];
  for (const [ref, desc, part, qty] of BOM_COMMON) {
    const parts = ks.map((k) => part(k));
    const p = parts.every((x) => x === parts[0]) ? parts[0] : parts.join('; ');
    rows.push(`| ${ref} | ${desc} | ${p} | ${ks.map((k) => qty(k, ch[k])).join(' | ')} |`);
  }
  const per = (c, kind) => ({
    DI: c.DI, DO: c.DO, DO2: c.DO2, DOall: c.DO + c.DO2, AI: c.AI, AIall: c.AI + c.POT, POT: c.POT, AO: c.AO,
    POTN: c.X ? 0 : c.POT, POTX: c.X ? c.POT : 0, X: c.X,
    DOgroup: c.DO + c.DO2 ? 1 : 0, AOgroup2: Math.ceil(c.AO / 2),
    IC: (c.DO + c.DO2 ? 1 : 0) + 2 * Math.ceil(c.AO / 2),
  })[kind];
  for (const [ref, desc, part, kind, n] of BOM_CH) {
    const q = ks.map((k) => per(ch[k], kind) * n);
    if (q.every((x) => x === 0)) continue;
    rows.push(`| ${ref} | ${desc} | ${part} | ${q.join(' | ')} |`);
  }
  rows.push('', `Field devices (quantity per board; a point through the BMS needs no device on this controller):`, '');
  rows.push(`| Point | Device | ${ks.map((k) => BOARDS[k].title).join(' | ')} |`, '|---|---|' + ks.map(() => '---:').join('|') + '|');
  for (const p of APPS[app].points) {
    rows.push(`| \`${p.name}\` | ${p.device} | ${ks.map((k) => { const s = slotOf(app, k, p); return s === 'BMS' || typeof s === 'object' ? 0 : 1; }).join(' | ')} |`);
  }
  return rows.join('\n');
}

function channelSummary() {
  const rows = ['| Board | Contacts (DI) | Relays (DO) | 4–20 mA (AI) | 0–10 V (AO, PWM) | ADC full scale | `RAW_ZERO` / `RAW_FULL` / `RAW_FAULT` |', '|---|---:|---:|---:|---:|---|---|'];
  for (const k of BOARD_KEYS) {
    const b = BOARDS[k], p = { ...b.pins, DI: b.pins.DI ?? b.pins.XI, DO: b.pins.DO ?? b.pins.XO, AI: b.pins.AI ?? b.pins.XA };
    const dos = k === 'pico' ? '7 (+ the on-board LED)' : String(p.DO.length);
    rows.push(`| ${b.board} | ${p.DI.length} | ${dos} | ${p.AI.length} | ${p.AO.length + p.PWM.length}${p.PWM.length ? ` (${p.AO.length} AO + ${p.PWM.length} PWM)` : ''} | ${b.fs} V | ${b.raw.RAW_ZERO} / ${b.raw.RAW_FULL} / ${b.raw.RAW_FAULT} |`);
  }
  return rows.join('\n');
}

export function docTables() {
  const parts = ['<!-- Generated by tools/hvac-boards.mjs. Do not edit by hand. -->', '', '#### Board matrix', '', matrix(), '',
    '**Full**: every point on the board. The **+ expander** columns are the same boards with the [I/O expander](#the-io-expander). **Yes, with a BMS**: every function works when a BMS (a gateway on the TinyScan link) writes or reads the points marked BMS; without one, those points use the sequence\'s fallback. **Reduced**: some functions are lost and their fallbacks apply. **No**: not enough channels.', '',
    '#### Field channels per board', '', channelSummary(), ''];
  for (const app of Object.keys(APPS)) {
    parts.push(`#### I/O allocation: ${app}`, '', allocation(app), '');
  }
  for (const app of Object.keys(APPS)) {
    parts.push(`#### Bill of materials: ${app}`, '', 'Quantities per board. Refs are those on the schematic sheets; a channel circuit is drawn once, so number each further channel\'s parts in a series of its own (DI1: U11, R14…).', '', bom(app), '');
  }
  return parts.join('\n').trimEnd();
}

const BEGIN = '<!-- boards:begin -->', END = '<!-- boards:end -->';
export function docWithTables(doc) {
  const i = doc.indexOf(BEGIN), j = doc.indexOf(END);
  if (i < 0 || j < i) throw new Error('no boards markers in the guide');
  return doc.slice(0, i + BEGIN.length) + '\n' + docTables() + '\n' + doc.slice(j);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [a, b] = process.argv.slice(2);
  if (a === '--doc') {
    const f = join(ROOT, 'docs/HVAC_EXAMPLES.md');
    writeFileSync(f, docWithTables(readFileSync(f, 'utf8')));
    console.log('updated docs/HVAC_EXAMPLES.md');
  } else if (APPS[a] && BOARDS[b]) {
    process.stdout.write(variant(a, b));
  } else {
    console.error(`usage: node tools/hvac-boards.mjs <${Object.keys(APPS).join('|')}> <${BOARD_KEYS.join('|')}>\n       node tools/hvac-boards.mjs --doc`);
    process.exit(2);
  }
}
