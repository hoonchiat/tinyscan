/* A minimal Wire (I2C) for tests/c/sketch_xio_test.cpp: the bus has the
 * TinyScan I/O expander's two chips, simulated in that test (xio_sim_*). */
#pragma once
#include <stdint.h>
#include <stddef.h>
int xio_sim_write(uint8_t addr, const uint8_t *buf, size_t n);       /* 0 = acknowledged */
int xio_sim_read(uint8_t addr, uint8_t reg, uint8_t *buf, size_t n); /* from the last register */
struct WireShim {
  uint8_t addr = 0, tx[8] = {}, rx[8] = {};
  size_t ntx = 0, nrx = 0, pos = 0;
  int begun = 0, sda = -1, scl = -1;
  bool setSDA(int p) { sda = p; return true; }
  bool setSCL(int p) { scl = p; return true; }
  void setClock(uint32_t) {}
  void setTimeout(uint32_t) {}
  void begin() { begun = 1; }
  void end() { begun = 0; }
  void beginTransmission(uint8_t a) { addr = a; ntx = 0; }
  size_t write(uint8_t b) { if (ntx < sizeof tx) tx[ntx++] = b; return 1; }
  size_t write(const uint8_t *b, size_t n) { for (size_t i = 0; i < n; i++) write(b[i]); return n; }
  /* stop = false: keep tx[0] as the register for requestFrom */
  uint8_t endTransmission(bool stop = true) {
    if (!begun) return 4;
    if (!stop && ntx == 1) return xio_sim_write(addr, tx, 0) ? 2 : 0;
    return xio_sim_write(addr, tx, ntx) ? 2 : 0;
  }
  size_t requestFrom(uint8_t a, size_t n) {
    nrx = pos = 0;
    if (!begun || n > sizeof rx || xio_sim_read(a, tx[0], rx, n)) return 0;
    return nrx = n;
  }
  int read() { return pos < nrx ? rx[pos++] : -1; }
};
extern WireShim Wire;
