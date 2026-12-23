/* The I/O expander driver (runtime/src/ts_xio.c) against simulated chips:
 * an MCP23017 and an ADS1115 on an I2C bus, with faults (a chip that stops
 * answering, loses power, or never finishes a conversion). */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "ts_xio.h"

static int failures;
#define CHECK(c, ...) do { if (!(c)) { failures++; printf("FAIL line %d: ", __LINE__); printf(__VA_ARGS__); printf("\n"); } } while (0)

static uint32_t now;

/* ---- MCP23017 (BANK = 0) */
static struct {
    int present;
    uint8_t reg[0x16];
    uint8_t pin_a;   /* levels on port A (inputs), 1 = high */
    int glitch;      /* an output went high while the program had it off */
    uint8_t wanted;  /* what the test expects port B to be */
} mcp;

static void mcp_power_on(void)
{
    memset(mcp.reg, 0, sizeof mcp.reg);
    mcp.reg[0x00] = mcp.reg[0x01] = 0xFF; /* all inputs */
}

/* port B levels: output latch where the pin is an output, else 0 (the relay
 * driver's input pull-downs) */
static uint8_t mcp_pins_b(void) { return (uint8_t)(mcp.reg[0x15] & ~mcp.reg[0x01]); }

static uint8_t mcp_get(uint8_t r)
{
    if (r == 0x12) return (uint8_t)((mcp.pin_a ^ mcp.reg[0x02]) & mcp.reg[0x00]);
    if (r == 0x13) return mcp_pins_b();
    return r < sizeof mcp.reg ? mcp.reg[r] : 0;
}

static void mcp_set(uint8_t r, uint8_t v)
{
    if (r == 0x13) r = 0x15; /* writing GPIOB writes OLATB */
    if (r == 0x12) r = 0x14;
    if (r < sizeof mcp.reg) mcp.reg[r] = v;
    if (mcp_pins_b() & ~mcp.wanted) mcp.glitch = 1;
}

/* ---- ADS1115 */
static struct {
    int present, stuck;
    uint16_t config, conv;
    int busy;       /* converting */
    uint32_t t0;    /* when it started */
    int reads;      /* status reads since */
    double volts[4];
} ads;

static void ads_power_on(void) { ads.config = 0x8583; ads.conv = 0; ads.busy = 0; }

static void ads_convert(void)
{
    unsigned mux = (ads.config >> 12) & 7, pga = (ads.config >> 9) & 7;
    double v = mux >= 4 ? ads.volts[mux - 4] : 0, fs = pga == 2 ? 2.048 : 4.096;
    long raw = (long)(v / fs * 32768.0);
    if (raw > 32767) raw = 32767;
    if (raw < -32768) raw = -32768;
    ads.conv = (uint16_t)raw;
}

static uint16_t ads_get(uint8_t r)
{
    if (r == 0x01) {
        /* a conversion takes 1.2 ms: done 2 ms later, or after 12 status
         * reads (about 0.1 ms each at 400 kHz) when the driver waits for it */
        if (ads.busy && !ads.stuck && (now - ads.t0 >= 2 || ++ads.reads >= 12)) {
            ads.busy = 0;
            ads_convert();
            ads.config |= 0x8000;
        }
        return ads.config;
    }
    return r == 0x00 ? ads.conv : 0;
}

static void ads_set(uint8_t r, uint16_t v)
{
    if (r != 0x01) return;
    ads.config = (uint16_t)(v & 0x7FFF);
    if (v & 0x8000) { ads.busy = 1; ads.t0 = now; ads.reads = 0; } else ads.config |= 0x8000;
}

/* ---- the bus */
static unsigned transfers;

static int bus_write(uint8_t addr, const uint8_t *b, uint8_t n)
{
    transfers++;
    if (addr == TS_XIO_MCP_ADDR && mcp.present) {
        uint8_t r = b[0], i;
        for (i = 1; i < n; i++) mcp_set(r++, b[i]);
        return 0;
    }
    if (addr == TS_XIO_ADS_ADDR && ads.present) {
        if (n == 3) ads_set(b[0], (uint16_t)((b[1] << 8) | b[2]));
        return 0;
    }
    return -1; /* no acknowledge */
}

static int bus_read(uint8_t addr, uint8_t reg, uint8_t *b, uint8_t n)
{
    transfers++;
    if (addr == TS_XIO_MCP_ADDR && mcp.present) {
        uint8_t i;
        for (i = 0; i < n; i++) b[i] = mcp_get((uint8_t)(reg + i));
        return 0;
    }
    if (addr == TS_XIO_ADS_ADDR && ads.present) {
        uint16_t v = ads_get(reg);
        b[0] = (uint8_t)(v >> 8);
        if (n > 1) b[1] = (uint8_t)v;
        return 0;
    }
    return -1;
}

static const ts_xio_bus_t BUS = { bus_write, bus_read };

static void run_ms(uint32_t ms) { uint32_t end = now + ms; while (now != end) ts_xio_poll(++now); }

static void fresh(int with_mcp, int with_ads)
{
    memset(&mcp, 0, sizeof mcp);
    memset(&ads, 0, sizeof ads);
    mcp.present = with_mcp;
    ads.present = with_ads;
    mcp_power_on();
    ads_power_on();
    mcp.pin_a = 0xFF; /* all contacts open */
    ads.volts[0] = 0.4; ads.volts[1] = 2.0; ads.volts[2] = 0.36; ads.volts[3] = 3.0;
}

int main(void)
{
    /* no expander, or only one of the chips: no slots */
    fresh(0, 0);
    CHECK(ts_xio_begin(&BUS) == 0, "found chips that are not there");
    CHECK(ts_xio_di(0) == 0 && ts_xio_ai(0) == 0, "values without chips");
    fresh(1, 0);
    CHECK(ts_xio_begin(&BUS) == 0, "MCP23017 alone is not the expander");
    fresh(0, 1);
    CHECK(ts_xio_begin(&BUS) == 0, "ADS1115 alone is not the expander");

    /* both: set up, outputs off, analog values ready for the first scan */
    fresh(1, 1);
    CHECK(ts_xio_begin(&BUS) == 1, "expander not found");
    CHECK(ts_xio_ok(), "not ok");
    CHECK(mcp.reg[0x00] == 0xFF && mcp.reg[0x01] == 0x00 && mcp.reg[0x0C] == 0xFF, "MCP23017 directions and pull-ups");
    CHECK(mcp_pins_b() == 0 && !mcp.glitch, "outputs off at start-up");
    /* 0.4 V (4 mA in 100 ohms) = 195, 2.0 V (20 mA) = 977, 0.36 V (3.6 mA) = 176, over range = 1000 */
    CHECK(ts_xio_ai(0) == 195 && ts_xio_ai(1) == 977 && ts_xio_ai(2) == 176 && ts_xio_ai(3) == 1000,
          "analog %d %d %d %d", ts_xio_ai(0), ts_xio_ai(1), ts_xio_ai(2), ts_xio_ai(3));
    CHECK(ts_xio_di(0) == 0, "open contact reads false");

    /* a closed contact (pin pulled low) reads true after a poll */
    mcp.pin_a = (uint8_t)~0x08;
    run_ms(6);
    CHECK(ts_xio_di(3) == 1 && ts_xio_di(2) == 0, "contact on XI3: %d %d", ts_xio_di(3), ts_xio_di(2));

    /* outputs: written at the next poll, even between input reads */
    mcp.wanted = 0x05;
    ts_xio_do(0, 1);
    ts_xio_do(2, 1);
    ts_xio_poll(now);
    CHECK(mcp_pins_b() == 0x05, "outputs %02x", mcp_pins_b());
    mcp.wanted = 0x04;
    ts_xio_do(0, 0);
    ts_xio_poll(now);
    CHECK(mcp_pins_b() == 0x04 && !mcp.glitch, "output off again %02x", mcp_pins_b());
    ts_xio_do(9, 1); /* out of range: ignored */
    CHECK(ts_xio_di(8) == 0 && ts_xio_ai(4) == 0, "out of range reads 0");

    /* inputs are read every TS_XIO_POLL_MS, not on every call */
    {
        unsigned before = transfers;
        uint32_t i;
        for (i = 0; i < 100; i++) ts_xio_poll(now);
        CHECK(transfers == before, "%u transfers between polls", transfers - before);
        run_ms(100);
        CHECK(transfers - before <= 20 * 5, "%u transfers in 100 ms", transfers - before);
    }

    /* analog values follow: each channel in turn, all within 40 ms */
    ads.volts[1] = 1.2;
    run_ms(40);
    CHECK(ts_xio_ai(1) == 586, "XA1 follows: %d", ts_xio_ai(1));

    /* the MCP23017 stops answering: its inputs read as open contacts */
    mcp.present = 0;
    run_ms(6);
    CHECK(!ts_xio_ok() && ts_xio_di(3) == 0, "inputs of a missing chip read false");
    CHECK(ts_xio_ai(0) == 195, "the ADS1115 still works");
    /* ... and answers again: set up again, the outputs come back as wanted */
    mcp.present = 1;
    run_ms(6);
    CHECK(ts_xio_ok() && ts_xio_di(3) == 1 && mcp_pins_b() == 0x04, "MCP23017 back: ok %d di %d out %02x", ts_xio_ok(), ts_xio_di(3), mcp_pins_b());

    /* the MCP23017 loses power: outputs drop (pins are inputs), then the poll
     * sets it up again */
    mcp_power_on();
    CHECK(mcp_pins_b() == 0, "outputs off after a chip reset");
    run_ms(6);
    CHECK(mcp_pins_b() == 0x04 && mcp.reg[0x01] == 0x00, "set up again after a chip reset: %02x", mcp_pins_b());

    /* an output changed while the chip was missing is written when it is back */
    mcp.present = 0;
    run_ms(6);
    mcp.wanted = 0x84;
    ts_xio_do(7, 1);
    run_ms(6);
    mcp.present = 1;
    run_ms(6);
    CHECK(mcp_pins_b() == 0x84, "output set while missing: %02x", mcp_pins_b());

    /* the ADS1115 stops answering: analog values read 0 (below any 4-20 mA
     * fault limit: the sensor is failed) */
    ads.present = 0;
    run_ms(6);
    CHECK(ts_xio_ai(0) == 0 && ts_xio_ai(1) == 0 && !ts_xio_ok(), "missing ADS1115 reads 0");
    CHECK(ts_xio_di(3) == 1, "the MCP23017 still works");
    ads.present = 1;
    ads_power_on();
    run_ms(6);
    CHECK(ts_xio_ok() && ts_xio_ai(0) == 195 && ts_xio_ai(1) == 586, "ADS1115 back: %d %d", ts_xio_ai(0), ts_xio_ai(1));

    /* a conversion that never finishes: values fail within 50 ms, then recover */
    ads.stuck = 1;
    run_ms(60);
    CHECK(ts_xio_ai(0) == 0 && !ts_xio_ok(), "stuck converter reads 0");
    ads.stuck = 0;
    ads_power_on();
    run_ms(6);
    CHECK(ts_xio_ai(0) == 195, "converter back: %d", ts_xio_ai(0));

    /* the millisecond counter wraps */
    now = 0xFFFFFFF0u;
    ads.volts[2] = 1.0;
    run_ms(60);
    CHECK(ts_xio_ai(2) == 488 && ts_xio_ok(), "across the wrap: %d", ts_xio_ai(2));

    CHECK(!mcp.glitch, "an output went on that the program had off");
    if (failures) { printf("%d failed\n", failures); return 1; }
    printf("xio ok\n");
    return 0;
}
