/* Simulated EEPROM for the sketch test: a write budget models a power cut. */
#pragma once
#include <stdint.h>
struct EEPROMShim {
  uint8_t mem[E2END + 1];
  long budget = -1; /* writes left before the power cut; -1 = none */
  long writes = 0;
  uint8_t read(int a) { check(a); return mem[a]; }
  void write(int a, uint8_t v) {
    check(a);
    if (budget == 0) return;          /* power is gone */
    if (budget > 0) budget--;
    mem[a] = v;
    writes++;
  }
  void check(int a);
  void begin(int size) { if (size > E2END + 1) check(size - 1); }
  bool commit() { return true; }
};
extern EEPROMShim EEPROM;
