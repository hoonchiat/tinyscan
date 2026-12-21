// Board profiles: how many slots of each kind a board has, and named slots
// for its on-board parts (used as `input b : bool @ BOOT`). They must match the
// firmware's pin tables (ports/esp-idf/main/board.h, the Arduino sketch).
import { DEFAULT_BOARD } from './compiler.js';

const ESP_RGB = (boot, r) => ({ BOOT: boot, LED_R: `AO${r}`, LED_G: `AO${r + 1}`, LED_B: `AO${r + 2}` });

export const BOARDS = [
  DEFAULT_BOARD,
  { name: 'Arduino Uno', DI: 6, DO: 6, AI: 6, AO: 3, aliases: { LED: 'DO0' } },
  { name: 'ESP32 (IDF port)', DI: 5, DO: 4, AI: 4, AO: 2, aliases: { BOOT: 'DI4' } },
  { name: 'ESP32-S3 (IDF port)', DI: 5, DO: 4, AI: 2, AO: 5, aliases: ESP_RGB('DI4', 2) },
  { name: 'ESP32-C3 (IDF port)', DI: 3, DO: 2, AI: 3, AO: 4, aliases: ESP_RGB('DI2', 1) },
  { name: 'ESP32-C6 (IDF port)', DI: 5, DO: 4, AI: 4, AO: 5, aliases: ESP_RGB('DI4', 2) },
  { name: 'RP2040 Pico', DI: 8, DO: 8, AI: 3, AO: 4 },
  { name: 'Tiny (ATtiny85)', DI: 2, DO: 2, AI: 1, AO: 1 },
];

// What a named slot is, for labels in the IO panel.
export const ALIAS_LABELS = {
  BOOT: 'BOOT button', LED: 'on-board LED', LED_R: 'RGB LED red', LED_G: 'RGB LED green', LED_B: 'RGB LED blue',
};

export const boardByName = (name) => BOARDS.find((b) => b.name === name);

// The profile that matches a connected device's channel counts. Several boards
// can share counts: prefer `preferred` (the one selected), then the first match.
export function matchBoard(ch, preferred) {
  const fits = (b) => b && b.DI === ch[0] && b.DO === ch[1] && b.AI === ch[2] && b.AO === ch[3];
  if (fits(preferred) && preferred.aliases) return preferred;
  return BOARDS.find((b) => b.aliases && fits(b)) ?? null;
}
