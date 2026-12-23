#!/usr/bin/env node
// Writes docs/WIRING.md and the schematics in docs/wiring/*.svg: how to
// connect power, inputs, relays, analog outputs and servos to each board,
// with the pins taken from the board profiles in ide/js/boards.js.
//   node tools/gen-wiring.mjs [--check]
// The tests fail when the files are out of date.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardByName } from '../ide/js/boards.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// ------------------------------------------------------------------ boards
// What boards.js doesn't hold: supply, logic level and the values that
// depend on them. `relay` is the DO slot the drawing uses for the relay
// (not the one with the on-board LED where that is DO0).
const V33 = {
  logic: '3.3 V', div: ['27 kΩ', '10 kΩ'], divV: '2.70 V', shunt: '120 Ω', shuntV: '2.4 V',
  gain: ['20 kΩ', '10 kΩ'], gainX: '3', aoMax: '9.9 V', notTolerant: true,
};
const V5 = {
  logic: '5 V', div: ['10 kΩ', '10 kΩ'], divV: '5.0 V', shunt: '240 Ω', shuntV: '4.8 V',
  gain: ['10 kΩ', '10 kΩ'], gainX: '2', aoMax: '10.0 V', notTolerant: false,
};
const ESP_POWER = { pin: '5V', volts: '5 V', range: '4.75–5.25 V', fivePin: '5V', v3: '3V3' };
const PROFILES = [
  {
    board: 'Arduino Uno', file: 'arduino-uno', title: 'Arduino Uno', ...V5, fs: 5.0, relay: 1,
    power: { pin: 'VIN', volts: '9 V', range: '7–12 V', fivePin: '5V', v3: '3.3V' },
    notes: [
      'Powered at **VIN** (or the barrel jack) with 7–12 V: its regulator makes the 5 V, which the relay coil uses from the **5V** pin (about 70 mA). Don\'t feed 24 V straight in.',
      '`DO0` is D13, which also lights the on-board LED: the drawing puts the relay on `DO1` (D12).',
      '`AO0`, `AO1` (D9, D10) are PWM at 490 Hz, `AO2`, `AO3` (D6, D11) at 980 Hz: the RC filter below smooths both.',
      'The Uno has no `PWM` slot, so it can\'t drive a servo: use an ESP32 or STM32 board for that.',
      'At most 20 mA per pin and 200 mA for the whole chip.',
    ],
  },
  {
    board: 'RP2040 Pico', file: 'rp2040-pico', title: 'Raspberry Pi Pico and Pico 2 (RP2040, RP2350)', ...V33, fs: 3.3, relay: 0,
    power: { pin: 'VSYS', volts: '5 V', range: '1.8–5.5 V', fivePin: null, v3: '3V3(OUT)' },
    notes: [
      'The Pico 2 (RP2350) has the same pinout and uses the same sketch tables: everything here applies to both. Choose **RP2350 Pico 2** in the IDE for it.',
      'The **VCC-GND YD-RP2040** has the Pico\'s header too, and everything here applies to it. Choose **YD-RP2040** in the IDE: it adds the USR key (GP24) as `DI8` (`KEY`) and the WS2812 RGB LED (GP23) as `AO4`–`AO6` (`LED_R`, `LED_G`, `LED_B`), both on the board. Its BOOT button is not readable by a program.',
      'Powered at **VSYS** (1.8–5.5 V). If USB may be plugged in at the same time, put a Schottky diode (e.g. 1N5819) from the 5 V supply to VSYS, as the Pico datasheet shows.',
      'The pins are **not 5 V tolerant**: never connect a 5 V signal straight to a GP pin.',
      '`DO7` is GP25, the on-board LED, which is not on the header. (On a Pico W or Pico 2 W the LED is on the Wi-Fi chip instead: GP25 does not light it.)',
      'The analog inputs are GP26–GP28 (ADC0–ADC2); their reference is the 3.3 V supply.',
      'No `PWM` slot: no servo on this board.',
    ],
  },
  {
    board: 'ESP8266 (D1 mini)', file: 'esp8266', title: 'ESP8266 (Wemos D1 mini, NodeMCU)', ...V33, fs: 3.2, relay: 0,
    power: { pin: '5V', volts: '5 V', range: '4.75–5.25 V', fivePin: '5V', v3: '3V3' },
    notes: [
      'Powered at the **5V** pin (or USB, but not both at once unless the board has a diode for it). The pins are **not 5 V tolerant**.',
      'The board\'s pin labels: `DI0`–`DI2` are D1, D2, D3; `DO0`–`DO3` are D5, D6, D7, D4; `AO0` is D8; `AI0` is A0.',
      'Boot straps: `DI2` (D3, GPIO0, the FLASH button) and `DO3` (D4, GPIO2, the blue LED, lit when low) must not be pulled low at power-up, and `AO0` (D8, GPIO15) must not be pulled high: wire nothing there that does. The relay goes on `DO0` (D5).',
      'A0 already has a divider on the board (0–3.2 V full scale); the 27 kΩ / 10 kΩ divider below loads it a little (about 3 % low): scale in the program if it matters. A bare ESP-12 module reads only 0–1 V at A0.',
      '`AO0` is PWM at 1 kHz (the RC filter below smooths it). The ESP8266 has no DAC and no `PWM` slot: no servo on this board.',
      'Retained values are kept in 8 flash sectors of their own below the file system: see [the user guide](USER_GUIDE.md#15-values-that-survive-a-power-cut-retain).',
    ],
  },
  {
    board: 'ESP32 (IDF port)', file: 'esp32', title: 'ESP32 (DevKitC)', ...V33, fs: 3.1, relay: 0, power: ESP_POWER,
    notes: [
      'Powered at the **5V** pin (or USB, but not both at once unless the board has a diode for it).',
      'The pins are **not 5 V tolerant**.',
      '`DO0` is GPIO2, a boot strapping pin (and the LED on many boards): it must not be held high at reset. The relay driver\'s 10 kΩ pull-down keeps it low, which is right.',
      '`DI4` is GPIO0, the BOOT button: holding it at reset starts the ROM bootloader.',
      'The analog inputs (GPIO36, 39, 34, 35) are input-only pins with no internal pull-ups. They are on ADC1, so they work with Wi-Fi on. Full scale is about 3.1 V.',
      '`AO2` and `AO3` (`DAC0`, `DAC1` in a program) are GPIO25 and GPIO26, true 8-bit DACs: a steady 0–3.3 V with no RC filter, so they go straight to the op-amp (leave out R6 and C3 below). They can drive only a high-impedance input (a few mA at most).',
      '`DI3` is GPIO32 (it was GPIO26 before TinyScan 1.2, which is now a DAC output): move that wire when you update the firmware.',
    ],
  },
  {
    board: 'ESP32-S3 (IDF port)', file: 'esp32-s3', title: 'ESP32-S3 (DevKitC-1)', ...V33, fs: 3.1, relay: 0, power: ESP_POWER,
    notes: [
      'Powered at the **5V** pin (or a USB port, but not both at once unless the board has a diode for it).',
      'The pins are **not 5 V tolerant**.',
      '`DI4` is GPIO0, the BOOT button. `AO2`–`AO4` are the on-board RGB LED (GPIO38 or GPIO48, by board version).',
      '`AO0`, `AO1` are GPIO39 and GPIO40, which are also the JTAG pins: fine unless you debug over JTAG.',
      'The analog inputs (GPIO1, GPIO2) are on ADC1. Full scale is about 3.1 V.',
    ],
  },
  {
    board: 'ESP32-C3 (IDF port)', file: 'esp32-c3', title: 'ESP32-C3 (DevKitM-1)', ...V33, fs: 3.1, relay: 0, power: ESP_POWER,
    notes: [
      'Powered at the **5V** pin (or USB, but not both at once unless the board has a diode for it).',
      'The pins are **not 5 V tolerant**.',
      '`DI2` is GPIO9, the BOOT button, and GPIO8 is the RGB LED (`AO1`–`AO3`): both are strapping pins, so don\'t pull them low at reset.',
      'The analog inputs (GPIO0, 1, 3) are on ADC1. Full scale is about 3.1 V.',
      'No `PWM` slot: no servo on this board.',
    ],
  },
  {
    board: 'ESP32-C6 (IDF port)', file: 'esp32-c6', title: 'ESP32-C6 (DevKitC-1)', ...V33, fs: 3.1, relay: 0, power: ESP_POWER,
    notes: [
      'Powered at the **5V** pin (or a USB port, but not both at once unless the board has a diode for it).',
      'The pins are **not 5 V tolerant**.',
      '`DI4` is GPIO9, the BOOT button, and GPIO8 is the RGB LED (`AO2`–`AO4`): both are strapping pins, so don\'t pull them low at reset.',
      '`PWM0`, `PWM1` (GPIO4, GPIO5) are strapping pins too: a servo\'s signal input is fine, but add no pull-up or pull-down resistor there.',
      'The analog inputs (GPIO0–3) are on ADC1. Full scale is about 3.1 V.',
    ],
  },
  {
    board: 'STM32F103 Blue Pill', also: 'GD32F303', file: 'stm32-gd32', title: 'STM32F103 Blue Pill and GD32F303', ...V33, fs: 3.3, relay: 1,
    power: { pin: '5V', volts: '5 V', range: '4.5–5.5 V', fivePin: '5V', v3: '3.3' },
    notes: [
      'Powered at the **5V** pin (or USB); the board\'s regulator makes the 3.3 V.',
      '`DO0` is PC13, the on-board LED (lit when the pin is low; the firmware inverts it, so `true` = lit). PC13 can only give about 3 mA: the drawing puts the relay on `DO1` (PB5).',
      'The digital inputs PB12–PB15 are 5 V tolerant; the analog inputs (PA0, PA1, PA4, PA5) are **not**.',
      'Each `PWM` slot has its own timer (PB6: TIM4, PA8: TIM1, PA2: TIM2), so each can have its own frequency. The `AO` slots share TIM3 at a fixed frequency.',
      'GD32F303 boards use the same pins (ports/stm32/board.h); check your board\'s pinout for where 5V and 3.3 are.',
    ],
  },
];

// ------------------------------------------------------------------ drawing
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const INK = '#1f2328', MUTED = '#57606a', FIELD = '#9a6700', PIN = '#0969da';
class Svg {
  constructor(w, h) { this.w = w; this.h = h; this.o = []; }
  add(s) { this.o.push(s); return this; }
  line(...p) { // a wire through the points [x, y], [x, y] …
    this.add(`<polyline points="${p.map((q) => q.join(',')).join(' ')}" fill="none" stroke="${INK}" stroke-width="1.6"/>`);
    return this;
  }
  dot(x, y) { return this.add(`<circle cx="${x}" cy="${y}" r="3" fill="${INK}"/>`); }
  text(x, y, s, { size = 12, anchor = 'start', color = INK, bold = false, italic = false } = {}) {
    return this.add(`<text x="${x}" y="${y}" font-size="${size}" text-anchor="${anchor}" fill="${color}"${bold ? ' font-weight="600"' : ''}${italic ? ' font-style="italic"' : ''}>${esc(s)}</text>`);
  }
  box(x, y, w, h, { fill = '#fff', stroke = INK, dash = false, r = 4 } = {}) {
    return this.add(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="1.6"${dash ? ' stroke-dasharray="5 4"' : ''}/>`);
  }
  // a resistor from (x, y) going right (60 px) or down
  resH(x, y, name, val) {
    this.line([x, y], [x + 15, y]).line([x + 45, y], [x + 60, y]);
    this.box(x + 15, y - 6, 30, 12, { r: 1 });
    this.text(x + 30, y - 10, name, { anchor: 'middle', size: 11, color: MUTED });
    return this.text(x + 30, y + 20, val, { anchor: 'middle', size: 11 });
  }
  resV(x, y, name, val, side = 1) {
    this.line([x, y], [x, y + 15]).line([x, y + 45], [x, y + 60]);
    this.box(x - 6, y + 15, 12, 30, { r: 1 });
    const a = side > 0 ? 'start' : 'end';
    this.text(x + side * 11, y + 28, name, { anchor: a, size: 11, color: MUTED });
    return this.text(x + side * 11, y + 42, val, { anchor: a, size: 11 });
  }
  capV(x, y, name, val, polar = false, side = 1) {
    this.line([x, y], [x, y + 17]).line([x, y + 23], [x, y + 40]);
    this.line([x - 12, y + 17], [x + 12, y + 17]).line([x - 12, y + 23], [x + 12, y + 23]);
    if (polar) this.text(x - 18, y + 16, '+', { size: 11, anchor: 'middle' });
    const a = side > 0 ? 'start' : 'end';
    this.text(x + side * 16, y + 17, name, { anchor: a, size: 11, color: MUTED });
    return this.text(x + side * 16, y + 31, val, { anchor: a, size: 11 });
  }
  gnd(x, y, label = '') {
    this.line([x, y], [x, y + 8]).line([x - 10, y + 8], [x + 10, y + 8]).line([x - 6, y + 12], [x + 6, y + 12]).line([x - 2, y + 16], [x + 2, y + 16]);
    if (label) this.text(x + 13, y + 15, label, { size: 10, color: MUTED });
    return this;
  }
  flag(x, y, name, color = INK) { // a supply net, pointing up from (x, y)
    this.line([x, y], [x, y - 12]).line([x - 9, y - 12], [x + 9, y - 12]);
    return this.text(x, y - 17, name, { anchor: 'middle', size: 11, bold: true, color });
  }
  // a diode from (x, y1) down to (x, y2); cathode at the top when `up`
  diodeV(x, y1, y2, up, name, val) {
    const m = (y1 + y2) / 2;
    this.line([x, y1], [x, m - 7]).line([x, m + 7], [x, y2]);
    if (up) this.add(`<polygon points="${x - 8},${m + 7} ${x + 8},${m + 7} ${x},${m - 7}" fill="#fff" stroke="${INK}" stroke-width="1.6"/>`).line([x - 8, m - 7], [x + 8, m - 7]);
    else this.add(`<polygon points="${x - 8},${m - 7} ${x + 8},${m - 7} ${x},${m + 7}" fill="#fff" stroke="${INK}" stroke-width="1.6"/>`).line([x - 8, m + 7], [x + 8, m + 7]);
    this.text(x + 13, m - 2, name, { size: 11, color: MUTED });
    return this.text(x + 13, m + 12, val, { size: 11 });
  }
  // NPN transistor: base at (x, y); returns the collector and emitter points
  npn(x, y, name, val) {
    const cx = x + 26;
    this.add(`<circle cx="${cx}" cy="${y}" r="17" fill="#fff" stroke="${INK}" stroke-width="1.6"/>`);
    this.line([x, y], [cx - 6, y]).line([cx - 6, y - 10], [cx - 6, y + 10]);
    this.line([cx - 6, y - 5], [cx + 8, y - 22], [cx + 8, y - 34]);
    this.line([cx - 6, y + 5], [cx + 8, y + 22], [cx + 8, y + 34]);
    this.add(`<polygon points="${cx + 8},${y + 22} ${cx - 1},${y + 19} ${cx + 4},${y + 14}" fill="${INK}"/>`);
    this.text(cx + 22, y - 2, name, { size: 11, color: MUTED });
    this.text(cx + 22, y + 12, val, { size: 11 });
    return { c: [cx + 8, y - 34], e: [cx + 8, y + 34] };
  }
  terminal(x, y, label, anchor = 'end', color = INK) {
    this.add(`<circle cx="${x}" cy="${y}" r="4" fill="#fff" stroke="${INK}" stroke-width="1.6"/>`);
    return this.text(x + (anchor === 'end' ? -9 : 9), y + 4, label, { anchor, size: 11, color });
  }
  title(x, y, s, sub) {
    this.text(x, y, s, { size: 13, bold: true });
    if (sub) this.text(x, y + 15, sub, { size: 11, color: MUTED });
    return this;
  }
  done() {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${this.w} ${this.h}" width="${this.w}" height="${this.h}" font-family="Segoe UI, Helvetica, Arial, sans-serif">\n` +
      `<rect width="100%" height="100%" fill="#ffffff"/>\n${this.o.join('\n')}\n</svg>\n`;
  }
}

// ------------------------------------------------------------------ one board
function boardSvg(p) {
  const b = boardByName(p.board);
  const pin = (k, i) => b.pins[k][i];
  const s = new Svg(1300, 870);
  const BX = 500, BW = 240, BY = 250, BH = 560;
  s.text(20, 30, `${p.title}: wiring examples`, { size: 18, bold: true });
  s.text(20, 50, `${p.logic} logic · slots from ide/js/boards.js · every GND is one common ground unless marked "field"`, { size: 12, color: MUTED });

  // power: 24 V supply, buck converter(s)
  s.title(20, 82, 'Power supply');
  s.box(20, 100, 120, 70); s.text(80, 128, '24 V DC', { anchor: 'middle', bold: true }); s.text(80, 145, 'power supply', { anchor: 'middle', size: 11 });
  s.text(146, 118, '+', { size: 12 }); s.text(146, 160, '−', { size: 12 });
  s.line([140, 115], [190, 115]); s.dot(190, 115); s.flag(190, 115, '+24V', FIELD);
  s.line([190, 115], [230, 115]);
  s.line([140, 155], [180, 155], [180, 175]); s.gnd(180, 175);
  s.box(230, 95, 130, 80); s.text(295, 125, 'DC-DC buck', { anchor: 'middle', bold: true, size: 12 });
  s.text(295, 142, `24 V → ${p.power.volts}`, { anchor: 'middle', size: 11 }); s.text(295, 158, 'e.g. LM2596 module', { anchor: 'middle', size: 10, color: MUTED });
  s.line([230, 160], [220, 160], [220, 175]); s.gnd(220, 175);
  // buck out → board supply pin (top of the board)
  const sep5 = p.power.fivePin && p.power.pin !== '5V'; // a 5V pin besides the supply pin
  const [supX, fiveX, v3X, gX] = sep5 ? [BX + 34, BX + 92, BX + 150, BX + 208] : [BX + 40, 0, BX + 120, BX + 200];
  s.line([360, 115], [supX, 115], [supX, BY]);
  s.text(370, 108, `${p.power.volts} (${p.power.range})`, { size: 11 });
  if (!p.power.fivePin) s.dot(supX, 115);
  s.line([360, 160], [370, 160], [370, 175]); s.gnd(370, 175);
  // +5V for the relay coil: the buck itself, or the board's 5V pin
  if (sep5) {
    s.line([fiveX, BY], [fiveX, 205]); s.flag(fiveX, 205, '+5V');
    s.text(fiveX + 8, 222, 'from the board', { size: 10, color: MUTED });
  } else {
    s.flag(supX, 115, '+5V');
  }
  s.line([gX, BY], [gX, 226], [gX + 22, 226]); s.gnd(gX + 22, 226);
  s.text(v3X, 240, '3.3 V out', { anchor: 'middle', size: 10, color: MUTED });
  // servo supply
  if (b.pins.PWM.length) {
    s.box(860, 95, 150, 80); s.text(935, 125, 'DC-DC buck', { anchor: 'middle', bold: true, size: 12 });
    s.text(935, 142, '24 V → 5–6 V, 3 A', { anchor: 'middle', size: 11 }); s.text(935, 158, 'for the servo only', { anchor: 'middle', size: 10, color: MUTED });
    s.line([800, 115], [860, 115]); s.flag(800, 115, '+24V', FIELD);
    s.line([1010, 115], [1060, 115]); s.flag(1060, 115, '+V servo');
    s.line([860, 160], [850, 160], [850, 175]); s.gnd(850, 175);
  }

  // the board
  s.box(BX, BY, BW, BH, { fill: '#f6f8fa', r: 10 });
  const ty = BY + 390;
  s.text(BX + BW / 2, ty, p.title.split(' and ')[0], { anchor: 'middle', bold: true, size: 14 });
  if (p.also) s.text(BX + BW / 2, ty + 18, `(or ${p.also})`, { anchor: 'middle', size: 12 });
  s.text(BX + BW / 2, ty + 38, `${p.logic} logic`, { anchor: 'middle', size: 11, color: MUTED });
  const topPin = (x, label) => { s.box(x - 26, BY - 2, 52, 18, { fill: '#fff', r: 2 }); s.text(x, BY + 11, label, { anchor: 'middle', size: 10, bold: true }); };
  topPin(supX, p.power.pin);
  if (sep5) topPin(fiveX, '5V');
  topPin(v3X, p.power.v3.split('(')[0]);
  topPin(gX, 'GND');
  const sidePin = (side, y, slot, gpio) => {
    const x = side < 0 ? BX : BX + BW;
    s.box(side < 0 ? x : x - 110, y - 11, 110, 22, { fill: '#fff', r: 2 });
    s.text(side < 0 ? x + 8 : x - 8, y + 4, slot, { anchor: side < 0 ? 'start' : 'end', size: 11, bold: true, color: PIN });
    s.text(side < 0 ? x + 102 : x - 102, y + 4, gpio, { anchor: side < 0 ? 'end' : 'start', size: 11 });
  };

  // ---- left: DI0 push button
  const yA = 300;
  sidePin(-1, yA, 'DI0', pin('DI', 0));
  s.title(20, yA - 42, 'Digital input: button or dry contact', `DI0 · ${pin('DI', 0)} · internal pull-up, pressed = true`);
  s.line([BX, yA], [330, yA]);
  // push button between 330 and 260
  s.line([330, yA], [310, yA]); s.add(`<circle cx="306" cy="${yA}" r="3" fill="#fff" stroke="${INK}" stroke-width="1.6"/><circle cx="274" cy="${yA}" r="3" fill="#fff" stroke="${INK}" stroke-width="1.6"/>`);
  s.line([270, yA - 12], [310, yA - 12]).line([290, yA - 12], [290, yA - 22]).line([282, yA - 22], [298, yA - 22]);
  s.line([271, yA], [240, yA], [240, yA + 20]); s.gnd(240, yA + 20);
  s.text(290, yA + 22, 'S1', { anchor: 'middle', size: 11, color: MUTED });
  s.line([400, yA], [400, yA + 10]); s.dot(400, yA); s.capV(400, yA + 10, 'C1 (optional)', '100 nF', false, 1); s.gnd(400, yA + 50);

  // ---- left: DI1 24 V input through an optocoupler
  const yB = 470;
  sidePin(-1, yB, 'DI1', pin('DI', 1));
  s.title(20, yB - 122, 'Digital input: 24 V sensor, isolated', `DI1 · ${pin('DI', 1)} · 24 V on = true`);
  // opto box
  const ox = 265, oy = yB - 45;
  s.box(ox, oy, 110, 90, { r: 3 });
  s.text(ox + 55, oy + 104, 'U1 PC817', { anchor: 'middle', size: 11, color: MUTED });
  // LED inside (vertical, anode top) at ox+30
  const lx = ox + 30;
  s.line([lx, oy], [lx, oy + 35]); s.add(`<polygon points="${lx - 8},${oy + 35} ${lx + 8},${oy + 35} ${lx},${oy + 49}" fill="#fff" stroke="${INK}" stroke-width="1.6"/>`);
  s.line([lx - 8, oy + 49], [lx + 8, oy + 49]).line([lx, oy + 49], [lx, oy + 90]);
  s.add(`<path d="M ${lx + 12} ${oy + 38} l 14 -4 M ${lx + 12} ${oy + 46} l 14 -4" stroke="${INK}" stroke-width="1.2"/>`);
  // transistor inside at ox+80: collector top to DI1, emitter bottom to GND
  const tx = ox + 80;
  s.line([tx - 6, oy + 33], [tx - 6, oy + 57]).line([tx - 6, oy + 40], [tx + 8, oy + 25], [tx + 8, oy]).line([tx - 6, oy + 50], [tx + 8, oy + 65], [tx + 8, oy + 90]);
  s.add(`<polygon points="${tx + 8},${oy + 65} ${tx},${oy + 63} ${tx + 4},${oy + 57}" fill="${INK}"/>`);
  // connections
  s.line([tx + 8, oy], [tx + 8, oy - 15], [420, oy - 15], [420, yB], [BX, yB]);
  s.line([tx + 8, oy + 90], [tx + 8, oy + 110], [420, oy + 110], [420, oy + 125]); s.gnd(420, oy + 125);
  // field side: terminal "24 V sensor" → R → LED anode; cathode → field 0 V
  s.terminal(80, oy - 30, '24 V in', 'end', FIELD);
  s.line([80, oy - 30], [100, oy - 30]); s.resH(100, oy - 30, 'R1', '4.7 kΩ ¼ W'); s.line([160, oy - 30], [lx, oy - 30], [lx, oy]);
  s.terminal(80, oy + 120, '0 V in', 'end', FIELD);
  s.line([80, oy + 120], [lx, oy + 120], [lx, oy + 90]);
  // D1 across the LED, after R1: a reversed supply then flows through R1, not a short
  s.diodeV(200, oy - 30, oy + 120, true, 'D1', '1N4148');
  s.dot(200, oy - 30).dot(200, oy + 120);
  s.text(40, oy + 150, 'field side (24 V): keep apart from the board\'s ground', { size: 10, color: FIELD, italic: true });

  // ---- left: AI0 0..10 V
  const yC = 700;
  sidePin(-1, yC, 'AI0', pin('AI', 0));
  s.title(20, yC - 72, 'Analog input: 0–10 V sensor', `AI0 · ${pin('AI', 0)} · 10 V → ${p.divV} at the pin`);
  s.terminal(90, yC, '0–10 V in', 'end');
  s.line([90, yC], [150, yC]); s.resH(150, yC, 'R2', p.div[0]); s.line([210, yC], [BX, yC]);
  s.dot(300, yC); s.resV(300, yC, 'R3', p.div[1], -1); s.gnd(300, yC + 60);
  s.dot(400, yC); s.capV(400, yC, 'C2', '100 nF'); s.gnd(400, yC + 40);
  s.terminal(90, yC + 50, 'sensor 0 V', 'end'); s.line([90, yC + 50], [130, yC + 50], [130, yC + 62]); s.gnd(130, yC + 62);

  // ---- right: relay on DO(relay)
  const yD = 360, rs = p.relay;
  sidePin(1, yD, `DO${rs}`, pin('DO', rs));
  s.title(760, yD - 160, 'Digital output: relay', `DO${rs} · ${pin('DO', rs)} · true = relay on`);
  const RX = BX + BW;
  s.line([RX, yD], [780, yD]); s.resH(780, yD, 'R4', '1 kΩ');
  const q = s.npn(840, yD, 'Q1', '2N2222 / BC337');
  s.dot(810, yD); s.line([810, yD], [810, yD + 20]); s.resV(810, yD + 20, 'R5', '10 kΩ', -1); s.gnd(810, yD + 80);
  s.line(q.e, [q.e[0], q.e[1] + 12]); s.gnd(q.e[0], q.e[1] + 12);
  // coil from +5V down to the collector, diode beside it
  const kx = q.c[0], ky1 = yD - 100;
  s.line(q.c, [kx, ky1 + 52]);
  s.box(kx - 11, ky1 + 12, 22, 40, { r: 1 }); s.add(`<line x1="${kx - 11}" y1="${ky1 + 52}" x2="${kx + 11}" y2="${ky1 + 12}" stroke="${INK}" stroke-width="1.2"/>`);
  s.line([kx, ky1 + 12], [kx, ky1]); s.flag(kx, ky1, '+5V');
  s.dot(kx, ky1 + 4).dot(kx, ky1 + 60);
  s.line([kx, ky1 + 4], [kx - 40, ky1 + 4]); s.line([kx, ky1 + 60], [kx - 40, ky1 + 60]);
  s.diodeV(kx - 40, ky1 + 4, ky1 + 60, true, '', '');
  s.text(kx - 52, ky1 + 30, 'D2', { size: 11, color: MUTED, anchor: 'end' }); s.text(kx - 52, ky1 + 44, '1N4007', { size: 11, anchor: 'end' });
  s.text(kx + 16, ky1 + 50, 'K1', { size: 11, color: MUTED }); s.text(kx + 16, ky1 + 64, '5 V coil', { size: 11 });
  // contacts
  const cx0 = kx + 120;
  s.add(`<line x1="${kx + 11}" y1="${ky1 + 32}" x2="${cx0 + 10}" y2="${ky1 + 32}" stroke="${MUTED}" stroke-width="1.2" stroke-dasharray="4 3"/>`);
  s.line([cx0, ky1 + 70], [cx0, ky1 + 50], [cx0 + 22, ky1 + 22]);
  s.add(`<circle cx="${cx0}" cy="${ky1 + 50}" r="3" fill="${INK}"/><circle cx="${cx0 + 28}" cy="${ky1 + 18}" r="3" fill="#fff" stroke="${INK}" stroke-width="1.6"/>`);
  s.line([cx0 + 28, ky1 + 15], [cx0 + 28, ky1 - 5], [cx0 + 70, ky1 - 5]); s.terminal(cx0 + 74, ky1 - 5, 'NO → load', 'start');
  s.line([cx0, ky1 + 70], [cx0 + 70, ky1 + 70]); s.terminal(cx0 + 74, ky1 + 70, 'COM ← supply', 'start');
  s.text(cx0 - 10, ky1 + 100, 'contacts: up to the relay\'s rating;', { size: 10, color: FIELD, italic: true });
  s.text(cx0 - 10, ky1 + 113, 'mains wiring by a qualified person', { size: 10, color: FIELD, italic: true });

  // ---- right: AO0 → 0..10 V
  const yE = 540;
  sidePin(1, yE, 'AO0', pin('AO', 0));
  s.title(760, yE - 70, 'Analog output: 0–10 V', `AO0 · ${pin('AO', 0)} · PWM filtered, ×${p.gainX}: 1000 → ${p.aoMax}`);
  s.line([RX, yE], [755, yE]); s.resH(755, yE, 'R6', '10 kΩ'); s.line([815, yE], [880, yE]);
  s.dot(845, yE); s.capV(845, yE, 'C3', '10 µF', false, -1); s.gnd(845, yE + 40);
  // op-amp: triangle, + input at yE, − input at yE+30, output at the tip
  const ax = 880, ay = yE - 25;
  s.add(`<polygon points="${ax},${ay} ${ax},${ay + 80} ${ax + 70},${ay + 40}" fill="#fff" stroke="${INK}" stroke-width="1.6"/>`);
  s.text(ax + 6, yE + 4, '+', { size: 13 }); s.text(ax + 6, yE + 34, '−', { size: 13 });
  s.text(ax + 52, ay + 6, 'U2 LM358 (½)', { size: 11, color: MUTED });
  s.line([ax + 35, ay + 17], [ax + 35, ay - 2]); s.flag(ax + 35, ay - 2, '+24V', FIELD);
  s.line([ax + 35, ay + 63], [ax + 35, ay + 75]); s.gnd(ax + 35, ay + 75);
  const outX = ax + 70, outY = ay + 40;
  // feedback: output → R7 → − input; R8 from − input to GND
  const fbY = yE + 100, nX = ax - 15, oN = outX + 25;
  s.line([outX, outY], [oN, outY]); s.dot(oN, outY);
  s.line([oN, outY], [oN, fbY], [945, fbY]); s.resH(885, fbY, 'R7', p.gain[0]);
  s.line([885, fbY], [nX, fbY], [nX, yE + 30], [ax, yE + 30]);
  s.dot(nX, fbY); s.line([nX, fbY], [nX, fbY + 10]); s.resV(nX, fbY + 10, 'R8', p.gain[1], -1); s.gnd(nX, fbY + 70);
  s.line([outX + 25, outY], [outX + 45, outY]); s.resH(outX + 45, outY, 'R9', '100 Ω'); s.line([outX + 105, outY], [outX + 125, outY]);
  s.terminal(outX + 129, outY, '0–10 V out', 'start');

  // ---- right: PWM0 servo, or a note
  const yF = 790;
  if (b.pins.PWM.length) {
    sidePin(1, yF, 'PWM0', pin('PWM', 0));
    s.title(760, yF - 50, 'Servo', `PWM0 · ${pin('PWM', 0)}`);
    s.text(760, yF + 42, 'pwm_freq(servo, 50)', { size: 11, color: MUTED });
    s.text(760, yF + 56, 'duty 50..100 = 1..2 ms', { size: 11, color: MUTED });
    s.line([RX, yF], [790, yF]); s.resH(790, yF, 'R10', '220 Ω'); s.line([850, yF], [960, yF]);
    s.box(1060, yF - 40, 110, 80); s.text(1115, yF - 5, 'SERVO', { anchor: 'middle', bold: true }); s.text(1115, yF + 12, 'hobby, 5–6 V', { anchor: 'middle', size: 11 });
    const wire = (y, col, label) => { s.add(`<line x1="960" y1="${y}" x2="1060" y2="${y}" stroke="${col}" stroke-width="3"/>`); s.text(1052, y - 4, label, { anchor: 'end', size: 10, color: MUTED }); };
    wire(yF, '#e36209', 'signal'); wire(yF - 25, '#cf222e', 'V+'); wire(yF + 25, '#6e4b2a', 'GND');
    s.flag(960, yF - 25, '+V servo');
    s.line([960, yF + 25], [960, yF + 32]); s.gnd(960, yF + 32);
    s.flag(1215, yF - 30, '+V servo'); s.capV(1215, yF - 30, 'C4', '1000 µF', true, 1); s.gnd(1215, yF + 10);
    s.text(1200, yF + 46, 'C4 at the servo', { size: 10, color: MUTED, anchor: 'middle' });
  } else {
    s.box(760, yF - 50, 440, 90, { dash: true, fill: '#fff' });
    s.text(775, yF - 25, 'Servo: not on this board', { bold: true, size: 13 });
    s.text(775, yF - 5, 'A servo needs a PWM slot (50 Hz). This board has none, and its', { size: 11 });
    s.text(775, yF + 11, 'AO slots run at a fixed frequency. Use an ESP32, ESP32-S3,', { size: 11 });
    s.text(775, yF + 27, 'ESP32-C6, STM32F103 or GD32F303 board for servos.', { size: 11 });
  }
  return s.done();
}

// 4..20 mA input on a shunt, for the generic section
function loopSvg() {
  const s = new Svg(640, 230);
  s.title(20, 26, '4–20 mA sensor on an analog input', 'two-wire transmitter, loop powered from 24 V');
  s.flag(70, 80, '+24V', FIELD); s.line([70, 80], [70, 95]);
  s.box(30, 95, 80, 60); s.text(70, 122, 'sensor', { anchor: 'middle', bold: true, size: 12 }); s.text(70, 138, '4–20 mA', { anchor: 'middle', size: 11 });
  s.line([70, 155], [70, 180], [230, 180]);
  s.line([230, 180], [230, 120], [400, 120]); s.dot(300, 120);
  s.resV(300, 120, 'R shunt', '120 Ω (3.3 V boards)', 1); s.text(311, 194, '240 Ω (Uno)', { size: 11 });
  s.line([300, 180], [300, 200]); s.gnd(300, 200);
  s.resH(400, 120, 'R series', '1 kΩ'); s.line([460, 120], [520, 120]);
  s.box(520, 105, 100, 30, { fill: '#f6f8fa' }); s.text(570, 125, 'AIn', { anchor: 'middle', bold: true, color: PIN });
  s.text(450, 170, '20 mA → 2.4 V (4.8 V)', { size: 11, color: MUTED }); s.text(450, 186, '4 mA → 0.48 V (0.96 V)', { size: 11, color: MUTED });
  return s.done();
}

// ------------------------------------------------------------------ the document
function wiringDoc() {
  const L = [];
  L.push('# Wiring: power, inputs, relays, analog outputs and servos', '');
  L.push('<!-- Generated by tools/gen-wiring.mjs from ide/js/boards.js. Do not edit by hand. -->', '');
  L.push('How to connect a TinyScan board to the real world: a power supply, buttons and');
  L.push('24 V sensors, relays, 0–10 V analog signals and hobby servos. The drawings for');
  L.push('each board use its real pins (from the same profiles as [IO_MAP.md](IO_MAP.md)),');
  L.push('and the circuits are the same on every board: only the pin names and a few');
  L.push('resistor values change with the board\'s logic voltage.', '');
  L.push('> **Safety.** These are low-voltage circuits. Switching mains (230/120 V AC)');
  L.push('> through a relay\'s contacts must be done by a qualified person, in an enclosure,');
  L.push('> with the right fuses and wire. Disconnect power before changing any wiring.', '');
  L.push('## Contents', '');
  L.push('- [Common rules](#common-rules)');
  L.push('- [The circuits](#the-circuits): [power](#power-supply), [button](#digital-input-button-or-dry-contact), [24 V input](#digital-input-24-v-sensor), [relay](#digital-output-relay), [0–10 V in](#analog-input-010-v-and-420-ma), [0–10 V out](#analog-output-010-v), [servo](#servo)');
  L.push(`- Boards: ${PROFILES.map((p) => `[${p.title}](#${slug(p.title)})`).join(', ')}`, '');

  L.push('## Common rules', '');
  L.push('- **One ground.** Every circuit\'s GND, the board\'s GND, the power supplies\' 0 V and the');
  L.push('  servo supply\'s 0 V are connected together. The one exception is the field side');
  L.push('  of an optocoupler, which is what keeps it isolated.');
  L.push('- **Logic level.** The Arduino Uno works at 5 V; every other board here at 3.3 V,');
  L.push('  and their pins (except the STM32\'s PB12–PB15) are damaged by 5 V. Never connect');
  L.push('  a 5 V or 24 V signal straight to a 3.3 V board.');
  L.push('- **Current.** A pin gives a few milliamps, not enough for a relay coil, a motor or');
  L.push('  a long LED strip: drive those through a transistor or a driver module.');
  L.push('- **What the slots do** is in [IO_MAP.md](IO_MAP.md): inputs are active-low with');
  L.push('  the internal pull-up (a contact to GND reads `true`), analog inputs read 0..1000');
  L.push('  of the ADC\'s full scale, `AO` is PWM at a fixed frequency, `PWM` has a frequency');
  L.push('  set by the program.');
  L.push('- **Safe state.** On a fault, a stop or an upload the firmware turns every output');
  L.push('  off. Wire relays so that "off" is the safe state (normally-open contacts).', '');

  L.push('## The circuits', '');
  L.push('### Power supply', '');
  L.push('A 24 V DC supply is usual in control panels. A buck (step-down) converter makes');
  L.push('the board\'s supply from it; a linear regulator from 24 V would get hot. The board');
  L.push('then makes its own 3.3 V.', '');
  L.push('| Board | Supply pin | Voltage | The 5 V for relay coils |');
  L.push('|---|---|---|---|');
  for (const p of PROFILES) L.push(`| ${p.title} | \`${p.power.pin}\` | ${p.power.range} | ${p.power.fivePin && p.power.pin !== '5V' ? 'the board\'s `5V` pin' : 'the buck converter\'s 5 V'} |`);
  L.push('');
  L.push('- Use either USB or the supply pin, not both, unless the board has a diode that');
  L.push('  allows it (the Pico needs one added: see its notes).');
  L.push('- The board\'s 3.3 V pin can feed a few sensors (tens of mA), not relays or servos.');
  L.push('- A servo gets **its own** 5–6 V supply of 2–3 A per servo: its starting current');
  L.push('  would make the board\'s supply dip and reset it. Connect the grounds.', '');

  L.push('### Digital input: button or dry contact', '');
  L.push('A button, a switch or a relay contact goes between the `DI` pin and GND. The');
  L.push('firmware turns on the pin\'s internal pull-up, so the pin is high when the');
  L.push('contact is open (`false`) and pulled low when it closes (`true`). No resistor is');
  L.push('needed. A 100 nF capacitor from the pin to GND helps with long wires; debounce in');
  L.push('the program with `ton(t, btn, 20ms)` or a 20 ms `cycle`.', '');
  L.push('```tinyscan', 'program button', 'cycle 20ms', 'input  btn  : bool @ DI0', 'output lamp : bool @ DO1', 'loop', '  if rise(btn) then', '    lamp = not lamp', '  end', 'end', '```', '');

  L.push('### Digital input: 24 V sensor', '');
  L.push('Proximity sensors, thermostats and other 24 V signals go through an optocoupler');
  L.push('(PC817, or a ready-made "24 V optocoupler input" module), which keeps the 24 V');
  L.push('wiring apart from the board:', '');
  L.push('| Part | Value | Why |', '|---|---|---|');
  L.push('| R1 | 4.7 kΩ ¼ W (2.2 kΩ for 12 V) | about 5 mA through the LED |');
  L.push('| D1 | 1N4148 across the LED (after R1), reversed | protects the LED from reverse polarity |');
  L.push('| U1 | PC817 | its transistor pulls the `DI` pin to GND when 24 V is on |', '');
  L.push('The pin\'s internal pull-up is the load, so 24 V on reads `true`. For a PNP');
  L.push('sensor, the sensor\'s output goes to R1 and its 0 V to the LED\'s cathode.', '');

  L.push('### Digital output: relay', '');
  L.push('A relay coil needs 30–100 mA, more than a pin can give. An NPN transistor switches');
  L.push('it, and a diode across the coil takes the voltage spike when it turns off:', '');
  L.push('| Part | Value | Why |', '|---|---|---|');
  L.push('| R4 | 1 kΩ | base current, 2.5–4 mA |');
  L.push('| R5 | 10 kΩ, base to GND | keeps the relay off while the board boots |');
  L.push('| Q1 | 2N2222, BC337 or similar | up to 500 mA |');
  L.push('| D2 | 1N4007 (or 1N4148), cathode to +5 V | flyback diode: **never leave it out** |');
  L.push('| K1 | 5 V relay, e.g. SRD-05VDC | coil 70 mA |', '');
  L.push('**Relay modules** have all of this on board: connect `IN` to the `DO` pin, `VCC`');
  L.push('to 5 V and `GND` to GND. Many are *active-low* (the relay is on when `IN` is low):');
  L.push('then write `relay = not run` in the program. Modules with an optocoupler and a');
  L.push('`JD-VCC` jumper can run their coils from a separate 5 V. For 3.3 V boards pick a');
  L.push('module that switches at 3.3 V.', '');
  L.push('Solid-state relays (SSR) for AC loads take 3–32 V at their input: connect them');
  L.push('like a relay module.', '');

  L.push('### Analog input: 0–10 V and 4–20 mA', '');
  L.push('A 0–10 V sensor needs a voltage divider down to the board\'s full scale:', '');
  L.push('| Logic | R2 (top) | R3 (bottom) | 10 V gives | C2 |', '|---|---|---|---|---|');
  L.push(`| 5 V (Uno) | ${V5.div[0]} | ${V5.div[1]} | ${V5.divV}, AI = 1000 | 100 nF |`);
  L.push(`| 3.3 V | ${V33.div[0]} | ${V33.div[1]} | ${V33.divV}, AI ≈ 818 (3.3 V boards), ≈ 871 (ESP32, about 3.1 V full scale) | 100 nF |`, '');
  L.push('Scale it in the program, and calibrate the top value against a meter:', '');
  L.push('```tinyscan', 'program volts', 'cycle 100ms', 'input  raw : int @ AI0', 'var    volts : float', 'loop', '  volts = mapf(float(raw), 0.0, 871.0, 0.0, 10.0)   // ESP32 with 27k/10k', 'end', '```', '');
  L.push('A 4–20 mA transmitter is read across a resistor (a shunt). A 1 kΩ in series with');
  L.push('the pin limits the current if the loop is miswired:', '');
  L.push('![4–20 mA input](wiring/loop-4-20ma.svg)', '');
  L.push('With 120 Ω, 4 mA is 0.48 V and 20 mA 2.4 V; then');
  L.push('`ma = mapf(float(raw), 155.0, 774.0, 4.0, 20.0)` on an ESP32 (0.48 V and 2.4 V of its');
  L.push('3.1 V full scale). Below about 3.5 mA the sensor or its wire has failed.', '');
  L.push('A potentiometer (1–10 kΩ) needs no divider: its ends go to the board\'s 3.3 V (5 V on');
  L.push('the Uno) and GND, its wiper to the `AI` pin.', '');

  L.push('### Analog output: 0–10 V', '');
  L.push('An `AO` slot is a PWM signal. An RC filter turns it into a steady voltage and an');
  L.push('op-amp, powered from 24 V, scales it to 0–10 V for a valve actuator, a damper or');
  L.push('a drive\'s speed input:', '');
  L.push('| Part | Value | Why |', '|---|---|---|');
  L.push('| R6, C3 | 10 kΩ, 10 µF | filter: about 0.1 s settling, little ripple at 1 kHz |');
  L.push('| U2 | LM358 (one half), powered from +24 V | its output reaches 0 V and up to 22 V |');
  L.push(`| R7, R8 | ${V33.gain[0]}, ${V33.gain[1]} (3.3 V boards: gain ${V33.gainX}); ${V5.gain[0]}, ${V5.gain[1]} (Uno: gain ${V5.gainX}) | gain = 1 + R7 / R8 |`);
  L.push('| R9 | 100 Ω | protects the output from a short and long cables |', '');
  L.push('So `ao = 1000` gives about 10 V and `ao = 500` about 5 V. A ready-made');
  L.push('"PWM to 0–10 V" converter module does the same.', '');
  L.push('On the classic ESP32, `AO2` and `AO3` (named `DAC0`, `DAC1`; GPIO25, GPIO26) are true');
  L.push('DACs: their output is already a steady voltage, so it goes straight to U2 (no R6, C3)');
  L.push('and changes at once.');
  L.push('No other supported board has a DAC: the ESP8266, ESP32-S3/C3/C6, RP2040,');
  L.push('STM32F103 and Uno have none, and on the GD32F303 its DAC pins (PA4, PA5) are `AI2`, `AI3`.', '');

  L.push('### Servo', '');
  L.push('A hobby servo takes a 1–2 ms pulse every 20 ms (50 Hz). Use a `PWM` slot (not an');
  L.push('`AO` slot, whose frequency is fixed) and set 50 Hz: then a duty of 50 is 1 ms and');
  L.push('100 is 2 ms:', '');
  L.push('```tinyscan', 'program servo', 'cycle 20ms', 'input  knob  : int @ AI0', 'output servo : pwm @ PWM0', 'init', '  pwm_freq(servo, 50)', 'end', 'loop', '  servo = map(knob, 0, 1000, 50, 100)', 'end', '```', '');
  L.push('- The servo\'s red wire goes to its own 5–6 V supply, brown or black to GND,');
  L.push('  orange or yellow (signal) to the `PWM` pin through 220 Ω.');
  L.push('- A 1000 µF capacitor across the servo supply, near the servo, takes its current');
  L.push('  spikes.');
  L.push('- Most servos read a 3.3 V signal. If one jitters, add a level shifter (74AHCT125)');
  L.push('  powered from 5 V.');
  L.push('- Some servos take a range wider than 1–2 ms: try 25..125 carefully, and stop');
  L.push('  where the servo buzzes against its end stop.', '');
  L.push('Boards with `PWM` slots: ESP32, ESP32-S3, ESP32-C6, STM32F103 and GD32F303.', '');

  L.push('## Boards', '');
  L.push('Each drawing shows every circuit above on one board. The pin labels are the');
  L.push('slot and the board\'s pin. Use any other slot of the same kind in the same way:');
  L.push('the table under each drawing lists them.', '');
  for (const p of PROFILES) {
    const b = boardByName(p.board);
    L.push(`### ${p.title}`, '');
    L.push(`![${p.title} wiring](wiring/${p.file}.svg)`, '');
    for (const n of p.notes) L.push(`- ${n}`);
    L.push('');
    L.push('| Kind | Slots and pins |', '|---|---|');
    for (const k of ['DI', 'DO', 'AI', 'AO', 'PWM']) {
      const list = b.pins[k].map((pn, i) => `\`${k}${i}\` ${pn}`).join(', ');
      L.push(`| ${k} | ${list || 'none'} |`);
    }
    L.push('');
  }
  return L.join('\n');
}
function slug(t) { return t.toLowerCase().replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-'); }

export function wiringFiles() {
  const files = { 'docs/WIRING.md': wiringDoc(), 'docs/wiring/loop-4-20ma.svg': loopSvg() };
  for (const p of PROFILES) files[`docs/wiring/${p.file}.svg`] = boardSvg(p);
  return files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = wiringFiles();
  if (process.argv.includes('--check')) {
    const stale = Object.entries(files).filter(([f, c]) => { try { return readFileSync(join(root, f), 'utf8') !== c; } catch { return true; } });
    if (stale.length) { console.error(`out of date: ${stale.map(([f]) => f).join(', ')}: node tools/gen-wiring.mjs`); process.exit(1); }
  } else {
    mkdirSync(join(root, 'docs', 'wiring'), { recursive: true });
    for (const [f, c] of Object.entries(files)) writeFileSync(join(root, f), c);
    console.log(`wrote ${Object.keys(files).join(', ')}`);
  }
}
