// Board profiles. Every board has the same standard slots, numbered from 0:
//   DI  digital inputs   bool  true = active (button to GND pressed)
//   DO  digital outputs  bool  true = on
//   AI  analog inputs    int   0..1000 = 0 .. full scale of the ADC
//   AO  analog outputs   int   0..1000 = 0..100 % (PWM at a fixed frequency)
//   PWM PWM outputs      pwm   duty 0..1000, frequency set by the program
// so a program written for one board runs on another that has the slots it
// uses. A profile says how many of each a board has, which pin each one is
// (`pins`, for docs/IO_MAP.md), and named slots for on-board parts
// (`input b : bool @ BOOT`).
//
// The counts and pins must match the firmware's tables
// (ports/esp-idf/main/board.h, ports/stm32/board.h,
// runtime/examples/tinyscan_basic): the tests
// check that. docs/IO_MAP.md is generated from this file
// (node tools/gen-io-doc.mjs).
import { DEFAULT_BOARD } from './compiler.js';

export const KINDS = ['DI', 'DO', 'AI', 'AO', 'PWM'];

const ESP_RGB = (boot, r) => ({ BOOT: boot, LED_R: `AO${r}`, LED_G: `AO${r + 1}`, LED_B: `AO${r + 2}` });
const gpio = (...n) => n.map((x) => `GPIO${x}`);
const gp = (...n) => n.map((x) => `GP${x}`);
const rgb = (pins) => Array(3).fill(`RGB LED (${pins})`);
const count = (p) => Object.fromEntries(KINDS.map((k) => [k, p[k].length]));
const board = (name, pins, extra = {}) => ({ name, ...count(pins), pins, ...extra });
const SKETCH = 'Arduino sketch (runtime/examples/tinyscan_basic)';
const IDF = 'ESP-IDF port (ports/esp-idf)';
const STM = 'bare-metal port (ports/stm32)';
// STM32F103 and GD32F303 share one pin map (ports/stm32/board.h)
const STM_PINS = {
  DI: ['PB12', 'PB13', 'PB14', 'PB15'], DO: ['PC13', 'PB5', 'PB8', 'PB9'],
  AI: ['PA0', 'PA1', 'PA4', 'PA5'], AO: ['PA6', 'PA7', 'PB0', 'PB1'], PWM: ['PB6', 'PA8', 'PA2'],
};

export const BOARDS = [
  DEFAULT_BOARD,
  board('Arduino Uno', {
    DI: ['D2', 'D3', 'D4', 'D5'], DO: ['D13', 'D12', 'D8', 'D7'],
    AI: ['A0', 'A1', 'A2', 'A3'], AO: ['D9', 'D10', 'D6', 'D11'], PWM: [],
  }, { aliases: { LED: 'DO0' }, firmware: SKETCH }),
  board('RP2040 Pico', {
    DI: gp(2, 3, 4, 5, 6, 7, 8, 9), DO: gp(10, 11, 12, 13, 14, 15, 16, 25),
    AI: gp(26, 27, 28), AO: gp(18, 19, 20, 21), PWM: [],
  }, { aliases: { LED: 'DO7' }, firmware: SKETCH }),
  // Pico 2: the same header and the same sketch tables (ARDUINO_ARCH_RP2040)
  board('RP2350 Pico 2', {
    DI: gp(2, 3, 4, 5, 6, 7, 8, 9), DO: gp(10, 11, 12, 13, 14, 15, 16, 25),
    AI: gp(26, 27, 28), AO: gp(18, 19, 20, 21), PWM: [],
  }, { aliases: { LED: 'DO7' }, firmware: SKETCH }),
  // VCC-GND YD-RP2040: the Pico's header, plus the USR key (GP24) and the
  // WS2812 RGB LED (GP23) as AO4..AO6
  board('YD-RP2040', {
    DI: gp(2, 3, 4, 5, 6, 7, 8, 9, 24), DO: gp(10, 11, 12, 13, 14, 15, 16, 25),
    AI: gp(26, 27, 28), AO: [...gp(18, 19, 20, 21), ...rgb('GP23')], PWM: [],
  }, { aliases: { KEY: 'DI8', LED: 'DO7', LED_R: 'AO4', LED_G: 'AO5', LED_B: 'AO6' }, firmware: SKETCH }),
  // Wemos D1 mini / NodeMCU: GPIO5 D1, 4 D2, 0 D3 · 14 D5, 12 D6, 13 D7, 2 D4 · 15 D8
  board('ESP8266 (D1 mini)', {
    DI: gpio(5, 4, 0), DO: gpio(14, 12, 13, 2), AI: ['A0'], AO: gpio(15), PWM: [],
  }, { aliases: { BOOT: 'DI2', LED: 'DO3' }, firmware: SKETCH }),
  board('ESP32 (IDF port)', {
    DI: gpio(13, 14, 27, 32, 0), DO: gpio(2, 4, 16, 17), AI: gpio(36, 39, 34, 35),
    AO: [...gpio(18, 19), 'GPIO25 (DAC)', 'GPIO26 (DAC)'], PWM: gpio(21, 22),
  }, { aliases: { BOOT: 'DI4', DAC0: 'AO2', DAC1: 'AO3' }, firmware: IDF }),
  board('ESP32-S3 (IDF port)', {
    DI: gpio(4, 5, 6, 7, 0), DO: gpio(15, 16, 17, 18), AI: gpio(1, 2),
    AO: [...gpio(39, 40), ...rgb('GPIO38 or 48')], PWM: gpio(10, 11),
  }, { aliases: ESP_RGB('DI4', 2), firmware: IDF }),
  board('ESP32-C3 (IDF port)', {
    DI: gpio(5, 6, 9), DO: gpio(7, 10), AI: gpio(0, 1, 3),
    AO: [...gpio(4), ...rgb('GPIO8')], PWM: [],
  }, { aliases: ESP_RGB('DI2', 1), firmware: IDF }),
  board('ESP32-C6 (IDF port)', {
    DI: gpio(18, 19, 20, 21, 9), DO: gpio(22, 23, 10, 11), AI: gpio(0, 1, 2, 3),
    AO: [...gpio(6, 7), ...rgb('GPIO8')], PWM: gpio(4, 5),
  }, { aliases: ESP_RGB('DI4', 2), firmware: IDF }),
  board('STM32F103 Blue Pill', STM_PINS, { aliases: { LED: 'DO0' }, firmware: STM }),
  board('GD32F303', STM_PINS, { aliases: { LED: 'DO0' }, firmware: STM }),
  { name: 'Tiny (ATtiny85)', DI: 2, DO: 2, AI: 1, AO: 1, PWM: 0 },
];

// What a named slot is, for labels in the IO panel.
export const ALIAS_LABELS = {
  BOOT: 'BOOT button', KEY: 'USR key', LED: 'on-board LED', DAC0: 'true analog output (DAC)', DAC1: 'true analog output (DAC)', LED_R: 'RGB LED red', LED_G: 'RGB LED green', LED_B: 'RGB LED blue',
};

export const boardByName = (name) => BOARDS.find((b) => b.name === name);

// The profile that matches a connected device's channel counts (DI DO AI AO
// PWM; firmware before protocol 2 reports no PWM). Several boards can share
// counts: prefer `preferred` (the one selected), then the first match.
export function matchBoard(ch, preferred) {
  const fits = (b) => b && KINDS.every((k, i) => (b[k] ?? 0) === (ch[i] ?? 0));
  if (fits(preferred) && preferred.aliases) return preferred;
  return BOARDS.find((b) => b.aliases && fits(b)) ?? null;
}
