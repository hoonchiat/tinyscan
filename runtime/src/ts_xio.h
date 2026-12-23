/*
 * TinyScan I/O expander: more slots for boards with few pins.
 *
 * Two chips on one I2C bus:
 *   MCP23017 at 0x20: port A = 8 digital inputs  (XI0..XI7, active low:
 *                     a contact or optocoupler pulling the pin to GND
 *                     reads as true, the same as the board's own inputs)
 *                     port B = 8 digital outputs (XO0..XO7, true = high)
 *   ADS1115  at 0x48: 4 analog inputs (XA0..XA3), single-ended,
 *                     0..1000 = 0..2.048 V (gain +/-2.048 V)
 *
 * The port finds both chips at start-up (ts_xio_begin) and then adds the
 * slots after its own: DI n.. = XI0.., DO n.. = XO0.., AI n.. = XA0...
 * It calls ts_xio_poll from its main loop: every TS_XIO_POLL_MS that reads
 * the inputs and converts one analog channel; outputs that changed are
 * written at once.
 *
 * Faults: if a chip stops answering, its inputs read as failed (contacts
 * open, analog 0: below any 4-20 mA fault limit) until it answers again;
 * then it is set up again and the outputs written. A chip that lost power
 * comes back with its pins as inputs: the outputs are off (the relay
 * driver's pull-downs) until the poll finds that and sets it up again.
 *
 * Portable C99: the port gives the I2C transfers. Not thread-safe: call
 * everything from one task.
 */
#ifndef TS_XIO_H
#define TS_XIO_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define TS_XIO_DI 8
#define TS_XIO_DO 8
#define TS_XIO_AI 4
#define TS_XIO_MCP_ADDR 0x20
#define TS_XIO_ADS_ADDR 0x48
#define TS_XIO_POLL_MS 5u

typedef struct {
    /* Write n bytes (the register address first) to the device at addr
     * (7-bit). Return 0 if the device acknowledged everything. */
    int (*write)(uint8_t addr, const uint8_t *buf, uint8_t n);
    /* Write the register address, then read n bytes (a repeated start or
     * a stop in between: both chips accept either). Return 0 if done. */
    int (*read)(uint8_t addr, uint8_t reg, uint8_t *buf, uint8_t n);
} ts_xio_bus_t;

/* Find and set up both chips: outputs off, inputs and analog values read
 * once. Returns 1 if both answered (the slots exist), else 0 (the port then
 * adds no slots and never calls the others). */
int ts_xio_begin(const ts_xio_bus_t *bus);

/* Call often (every loop): reads inputs every TS_XIO_POLL_MS, writes
 * outputs that changed. now_ms: a free-running millisecond counter. */
void ts_xio_poll(uint32_t now_ms);

/* Slot values, as ts_hal_read gives them: 0/1, and 0..1000. */
int32_t ts_xio_di(uint8_t ch);
int32_t ts_xio_ai(uint8_t ch);
/* Set an output (written at the next poll). */
void ts_xio_do(uint8_t ch, int32_t on);

/* 1 while both chips answer. */
int ts_xio_ok(void);

#ifdef __cplusplus
}
#endif

#endif
