/* Minimal Arduino API for compiling the TinyScan sketch on the host in tests
 * (tests/c/sketch_retain_test.cpp: an Uno; tests/c/sketch_flash_test.cpp:
 * an ESP8266, with -DARDUINO_ARCH_ESP8266). Not a real core. */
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
#if !defined(ARDUINO_ARCH_ESP8266)
#define ARDUINO_ARCH_AVR 1
#else
/* the ESP8266 core's flash calls, on simulated NOR flash (sketch_flash_test.cpp) */
struct ESPShim {
  static bool flashEraseSector(uint32_t sector);
  static bool flashWrite(uint32_t address, const uint32_t *data, size_t size);
  static bool flashRead(uint32_t address, uint8_t *data, size_t size);
  static uint32_t getSketchSize();
};
extern ESPShim ESP;
#endif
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
