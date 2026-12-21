/* Minimal Arduino API for compiling the TinyScan sketch on the host in tests
 * (tests/c/sketch_retain_test.cpp). Not a real core. */
#pragma once
#include <stdint.h>
#include <stddef.h>
#if defined(__AVR__)
#include <avr/io.h> /* E2END */
#endif
#define HIGH 1
#define LOW 0
#define INPUT_PULLUP 2
#define OUTPUT 1
#define A0 14
#define A1 15
#define A2 16
#define A3 17
#ifndef E2END
#define E2END 1023 /* an Uno */
#endif
#define ARDUINO_ARCH_AVR 1
static inline int digitalRead(uint8_t) { return HIGH; }
static inline void digitalWrite(uint8_t, int) {}
static inline void pinMode(uint8_t, int) {}
static inline int analogRead(uint8_t) { return 0; }
static inline void analogWrite(uint8_t, int) {}
unsigned long millis(void);
unsigned long micros(void);
struct SerialShim {
  void begin(long) {}
  int available() { return 0; }
  int read() { return -1; }
  size_t write(const uint8_t *, size_t n) { return n; }
};
extern SerialShim Serial;
