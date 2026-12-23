/*
 * The Arduino sketch with the I/O expander (as on the Pico: XIO_SDA set), on
 * the host: a simulated MCP23017 and ADS1115 behind a minimal Wire. Checks
 * that the sketch finds the expander, adds its slots after its own (and only
 * when both chips answer), routes reads and writes to them, polls it from
 * loop(), and gives the pins back when it isn't there.
 * Built as an Uno (4 DI, 4 DO, 4 AI) with -DXIO_SDA=0 -DXIO_SCL=1.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "Arduino.h"
#include "EEPROM.h"
#include "Wire.h"
SerialShim Serial;
EEPROMShim EEPROM;
WireShim Wire;
static unsigned long now_ms;
unsigned long millis(void) { return now_ms; }
unsigned long micros(void) { return now_ms * 1000ul; }
void EEPROMShim::check(int a) { if (a < 0 || a > E2END) { printf("FAIL: EEPROM address %d\n", a); exit(1); } }

/* the runtime is not under test: keep what setup() gives it */
#include "ts_runtime.h"
static uint8_t n_ch[TS_IO_KINDS];
#define ts_rt_init(cfg) memcpy(n_ch, (cfg)->mem.n_ch, sizeof n_ch)
#define ts_rt_poll() ((void)0)
#define ts_rt_rx(b) ((void)(b))
#include "../../runtime/examples/tinyscan_basic/tinyscan_basic.ino"

/* ---- the two chips */
static int mcp_here, ads_here, ads_busy;
static uint8_t mcp[0x16], pin_a = 0xFF;
static uint16_t ads_cfg = 0x8583, ads_conv;
static double volts[4] = { 0.4, 2.0, 1.0, 0.0 };

static void chips_power_on(void)
{
    memset(mcp, 0, sizeof mcp);
    mcp[0] = mcp[1] = 0xFF;
    ads_cfg = 0x8583;
    ads_busy = 0;
}

int xio_sim_write(uint8_t addr, const uint8_t *b, size_t n)
{
    if (addr == 0x20 && mcp_here) {
        for (size_t i = 1; i < n; i++) if (b[0] + i - 1 < sizeof mcp) mcp[b[0] + i - 1] = b[i];
        return 0;
    }
    if (addr == 0x48 && ads_here) {
        if (n == 3 && b[0] == 1) {
            uint16_t v = (uint16_t)((b[1] << 8) | b[2]);
            ads_cfg = (uint16_t)(v & 0x7FFF);
            if (v & 0x8000) ads_busy = 1; else ads_cfg |= 0x8000;
        }
        return 0;
    }
    return -1;
}

int xio_sim_read(uint8_t addr, uint8_t reg, uint8_t *b, size_t n)
{
    if (addr == 0x20 && mcp_here) {
        for (size_t i = 0; i < n; i++) {
            uint8_t r = (uint8_t)(reg + i);
            b[i] = r == 0x12 ? (uint8_t)(pin_a & mcp[0]) : r < sizeof mcp ? mcp[r] : 0;
        }
        return 0;
    }
    if (addr == 0x48 && ads_here) {
        uint16_t v = 0;
        if (reg == 1) {
            if (ads_busy) { /* done at the first look */
                unsigned ch = ((ads_cfg >> 12) & 7) - 4;
                ads_conv = (uint16_t)(long)(volts[ch & 3] / 2.048 * 32768.0);
                ads_busy = 0;
                ads_cfg |= 0x8000;
            }
            v = ads_cfg;
        } else if (reg == 0) v = ads_conv;
        b[0] = (uint8_t)(v >> 8);
        if (n > 1) b[1] = (uint8_t)v;
        return 0;
    }
    return -1;
}

static int failures;
#define CHECK(c, ...) do { if (!(c)) { failures++; printf("FAIL line %d: ", __LINE__); printf(__VA_ARGS__); printf("\n"); } } while (0)

static void run_ms(unsigned ms) { while (ms--) { now_ms++; loop(); } }

int main()
{
    /* no expander: the board's own slots, and the bus is let go */
    chips_power_on();
    setup();
    CHECK(n_ch[TS_IO_DI] == 4 && n_ch[TS_IO_DO] == 4 && n_ch[TS_IO_AI] == 4 && n_ch[TS_IO_AO] == 4,
          "plain board %d %d %d %d", n_ch[0], n_ch[1], n_ch[2], n_ch[3]);
    CHECK(!xio_on && !Wire.begun, "bus not given back");
    CHECK(Wire.sda == XIO_SDA && Wire.scl == XIO_SCL, "pins %d %d", Wire.sda, Wire.scl);

    /* only one chip: still the plain board */
    mcp_here = 1;
    setup();
    CHECK(n_ch[TS_IO_DI] == 4 && !xio_on, "MCP23017 alone added slots");

    /* the expander: 8 DI, 8 DO and 4 AI after the board's own */
    ads_here = 1;
    chips_power_on();
    setup();
    CHECK(xio_on && Wire.begun, "expander not found");
    CHECK(n_ch[TS_IO_DI] == 12 && n_ch[TS_IO_DO] == 12 && n_ch[TS_IO_AI] == 8 && n_ch[TS_IO_AO] == 4,
          "with the expander %d %d %d %d", n_ch[0], n_ch[1], n_ch[2], n_ch[3]);
    CHECK(mcp[1] == 0x00 && mcp[0x15] == 0x00, "port B outputs, off");

    /* XI3 = DI7, XA1 = AI5 (2.0 V = 20 mA in 100 ohms), XA2 = AI6 */
    pin_a = (uint8_t)~0x08;
    run_ms(10);
    CHECK(ts_hal_read(TS_IO_DI, 7) == 1 && ts_hal_read(TS_IO_DI, 6) == 0, "XI3 %d", (int)ts_hal_read(TS_IO_DI, 7));
    CHECK(ts_hal_read(TS_IO_AI, 4) == 195 && ts_hal_read(TS_IO_AI, 5) == 977 && ts_hal_read(TS_IO_AI, 6) == 488,
          "XA %d %d %d", (int)ts_hal_read(TS_IO_AI, 4), (int)ts_hal_read(TS_IO_AI, 5), (int)ts_hal_read(TS_IO_AI, 6));

    /* XO2 = DO6: written by loop() */
    ts_hal_write(TS_IO_DO, 6, 1);
    loop();
    CHECK(mcp[0x15] == 0x04, "XO2 %02x", mcp[0x15]);
    ts_hal_write(TS_IO_DO, 0, 1); /* the board's own DO0: not the expander */
    loop();
    CHECK(mcp[0x15] == 0x04, "DO0 reached the expander %02x", mcp[0x15]);
    ts_hal_write(TS_IO_DO, 6, 0);
    loop();
    CHECK(mcp[0x15] == 0x00, "XO2 off %02x", mcp[0x15]);

    /* the expander stops answering: its inputs read failed */
    mcp_here = ads_here = 0;
    run_ms(10);
    CHECK(ts_hal_read(TS_IO_DI, 7) == 0 && ts_hal_read(TS_IO_AI, 5) == 0, "missing expander reads failed");
    mcp_here = ads_here = 1;
    chips_power_on();
    run_ms(10);
    CHECK(ts_hal_read(TS_IO_DI, 7) == 1 && ts_hal_read(TS_IO_AI, 5) == 977, "expander back");

    if (failures) { printf("%d failed\n", failures); return 1; }
    printf("ok: sketch with the I/O expander\n");
    return 0;
}
