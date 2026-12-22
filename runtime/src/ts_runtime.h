/*
 * TinyScan runtime: scan scheduler + serial link (download / debug).
 */
#ifndef TS_RUNTIME_H
#define TS_RUNTIME_H

#include "tinyscan.h"

#ifdef __cplusplus
extern "C" {
#endif

#define TS_PROTO_VERSION 2u
#define TS_LINK_SYNC     0xA5u
#define TS_LINK_MAX      128u /* max payload bytes in one frame */

enum { TS_ST_EMPTY = 0, TS_ST_STOPPED = 1, TS_ST_RUNNING = 2, TS_ST_FAULT = 3 };

enum {
    TS_CMD_INFO = 0x01, TS_CMD_STOP = 0x02, TS_CMD_RUN = 0x03, TS_CMD_STEP = 0x04,
    TS_CMD_WRITE = 0x05, TS_CMD_COMMIT = 0x06, TS_CMD_READ = 0x07, TS_CMD_FORCE = 0x08,
    TS_CMD_UNFORCE = 0x09, TS_CMD_STATUS = 0x0A, TS_CMD_SETVAR = 0x0B, TS_CMD_RESET = 0x0C
};

typedef struct {
    ts_mem_t mem;      /* variable slots, stack, channel counts      */
    uint8_t *prog;     /* RAM buffer holding the running image       */
    uint16_t prog_max; /* its size: the largest program accepted     */
    /* Optional write protection, like a PLC's RUN/PROG key switch: when set,
     * commands that change anything (upload, run/stop, step, reset, force,
     * set value) are refused with TS_E_LOCKED unless it returns non-zero.
     * Monitoring (INFO, STATUS, READ) always works. NULL = never locked. */
    int (*unlocked)(void);
    /* Saving retained variables (delayed, to spare the flash), in ms; 0 = default:
     *   retain_ms     at least this long between two saves   (TS_RETAIN_SAVE_MS)
     *   retain_settle a change is saved once the values have not changed
     *                 for this long                          (TS_RETAIN_SETTLE_MS)
     *   retain_wait   ... or once they have been unsaved this long, for values
     *                 that never settle                      (4 x retain_ms)    */
    uint32_t retain_ms;
    uint32_t retain_settle, retain_wait;
} ts_rt_config_t;

/* Retained variables are saved when they have changed and then stayed the
 * same for TS_RETAIN_SETTLE_MS (a setpoint being adjusted is saved once, at
 * its final value), but never twice within TS_RETAIN_SAVE_MS; values that
 * keep changing (a running-hours counter) are saved every 4 x that. They
 * are also saved at once on stop, reset and before a new program is
 * written. Each save is a write to flash/EEPROM: keep the interval long
 * enough for the storage to last. A port sets its own in ts_rt_config_t. */
#ifndef TS_RETAIN_SAVE_MS
#define TS_RETAIN_SAVE_MS 60000u
#endif
#ifndef TS_RETAIN_SETTLE_MS
#define TS_RETAIN_SETTLE_MS 5000u
#endif
#define TS_RETAIN_CHECK_MS 250u /* how often the retained values are looked at */
/* Saves the host asks for (STOP, RESET, upload) happen at once, up to this
 * many in a row; then one per save interval (retain_ms). A host that loops
 * on those commands can't wear the flash faster than the normal schedule;
 * values it skips are saved by the normal schedule. */
#ifndef TS_RETAIN_BURST
#define TS_RETAIN_BURST 8u
#endif
#define TS_LINK_RX_TIMEOUT_MS 100u /* a frame must arrive without gaps longer than this */
#define TS_INFO_PROTECTED 0x01u    /* INFO flags: write protection configured */
#define TS_INFO_LOCKED    0x02u    /*             ... and changes refused now */

/* More port hooks used by the runtime (see tinyscan.h for IO hooks). */
uint32_t ts_hal_millis(void);
uint32_t ts_hal_micros(void);
void ts_hal_tx(const uint8_t *buf, uint16_t len);
/* Persist an image (return 0 on success) / load it at boot (return length, 0 = none). */
int ts_hal_store(const uint8_t *img, uint16_t len);
uint16_t ts_hal_load(uint8_t *buf, uint16_t max);

/* Load the stored program (if any) and start it. */
void ts_rt_init(const ts_rt_config_t *cfg);
/* Call as often as possible from the main loop: runs the scan when due. */
void ts_rt_poll(void);
/* Feed every byte received from the host link. */
void ts_rt_rx(uint8_t byte);

uint8_t ts_rt_state(void);
ts_vm_t *ts_rt_vm(void);

#ifdef __cplusplus
}
#endif
#endif
