/* TinyScan I/O expander: MCP23017 + ADS1115 on I2C. See ts_xio.h. */
#include "ts_xio.h"

/* MCP23017 registers (IOCON.BANK = 0, the power-on default) */
#define MCP_IODIRA 0x00 /* then IODIRB at 0x01 */
#define MCP_IPOLA 0x02  /* then IPOLB */
#define MCP_GPPUA 0x0C
#define MCP_GPIOA 0x12
#define MCP_OLATB 0x15

/* ADS1115 registers and configuration */
#define ADS_CONV 0x00
#define ADS_CONFIG 0x01
#define ADS_OS 0x8000u /* write: start a conversion; read: 1 = idle (done) */
/* single-ended AINch vs GND, +/-2.048 V, single shot, 860 samples/s,
 * comparator off */
#define ADS_CFG(ch) ((uint16_t)(((4u + (ch)) << 12) | (2u << 9) | (1u << 8) | (7u << 5) | 3u))
#define ADS_TIMEOUT_MS 50u /* a conversion takes 1.2 ms */

static const ts_xio_bus_t *bus;
static uint8_t mcp_good, ads_good;
static uint8_t di_bits, do_bits, do_dirty;
static int32_t ai_val[TS_XIO_AI];
static uint8_t ads_ch, ads_busy;
static uint32_t last_ms, ads_start_ms;
static uint8_t started_poll;

static int wr8(uint8_t addr, uint8_t reg, uint8_t v)
{
    uint8_t b[2] = { reg, v };
    return bus->write(addr, b, 2);
}

static int wr16(uint8_t addr, uint8_t reg, uint16_t v)
{
    uint8_t b[3] = { reg, (uint8_t)(v >> 8), (uint8_t)v };
    return bus->write(addr, b, 3);
}

static int rd16(uint8_t addr, uint8_t reg, uint16_t *v)
{
    uint8_t b[2];
    if (bus->read(addr, reg, b, 2)) return -1;
    *v = (uint16_t)((b[0] << 8) | b[1]);
    return 0;
}

/* Port A inputs with pull-ups, port B outputs. The output latch is written
 * before the direction, so outputs come up in their wanted state (off at
 * start-up), never briefly on. */
static int mcp_setup(void)
{
    uint8_t dir[3] = { MCP_IODIRA, 0xFF, 0x00 }, pol[3] = { MCP_IPOLA, 0x00, 0x00 }, chk[2];
    if (wr8(TS_XIO_MCP_ADDR, MCP_OLATB, do_bits)) return -1;
    if (bus->write(TS_XIO_MCP_ADDR, dir, 3)) return -1;
    if (bus->write(TS_XIO_MCP_ADDR, pol, 3)) return -1;
    if (wr8(TS_XIO_MCP_ADDR, MCP_GPPUA, 0xFF)) return -1;
    if (bus->read(TS_XIO_MCP_ADDR, MCP_IODIRA, chk, 2) || chk[0] != 0xFF || chk[1] != 0x00) return -1;
    do_dirty = 0;
    return 0;
}

/* Read the inputs; set the chip up again if it lost its setup (it was
 * reset or lost power). */
static int mcp_read(void)
{
    uint8_t dir[2], a;
    if (bus->read(TS_XIO_MCP_ADDR, MCP_IODIRA, dir, 2)) return -1;
    if ((dir[0] != 0xFF || dir[1] != 0x00) && mcp_setup()) return -1;
    if (bus->read(TS_XIO_MCP_ADDR, MCP_GPIOA, &a, 1)) return -1;
    di_bits = (uint8_t)~a; /* active low */
    return 0;
}

static int32_t ads_scale(uint16_t raw)
{
    int32_t v = (int16_t)raw;
    if (v < 0) v = 0;
    return (v * 1000 + 16383) / 32767;
}

static int ads_start(uint8_t ch)
{
    return wr16(TS_XIO_ADS_ADDR, ADS_CONFIG, (uint16_t)(ADS_OS | ADS_CFG(ch)));
}

/* 1 = the conversion is done, 0 = not yet, -1 = error */
static int ads_done(void)
{
    uint16_t c;
    if (rd16(TS_XIO_ADS_ADDR, ADS_CONFIG, &c)) return -1;
    return (c & ADS_OS) ? 1 : 0;
}

static int ads_result(uint8_t ch)
{
    uint16_t raw;
    if (rd16(TS_XIO_ADS_ADDR, ADS_CONV, &raw)) return -1;
    ai_val[ch] = ads_scale(raw);
    return 0;
}

/* Find the chip (its configuration register keeps what was written) and
 * convert every channel once, so the first scan has real values. */
static int ads_setup(void)
{
    uint16_t c;
    uint8_t ch;
    unsigned tries;
    ads_busy = 0;
    if (wr16(TS_XIO_ADS_ADDR, ADS_CONFIG, ADS_CFG(0))) return -1;
    if (rd16(TS_XIO_ADS_ADDR, ADS_CONFIG, &c) || (c & 0x7FFFu) != ADS_CFG(0)) return -1;
    for (ch = 0; ch < TS_XIO_AI; ch++) {
        int d = 0;
        if (ads_start(ch)) return -1;
        /* about 0.1 ms a read at 400 kHz: plenty for a 1.2 ms conversion */
        for (tries = 0; tries < 400 && (d = ads_done()) == 0; tries++) {}
        if (d != 1 || ads_result(ch)) return -1;
    }
    ads_ch = 0;
    return 0;
}

static void mcp_fail(void) { mcp_good = 0; di_bits = 0; }

static void ads_fail(void)
{
    uint8_t i;
    ads_good = 0;
    ads_busy = 0;
    for (i = 0; i < TS_XIO_AI; i++) ai_val[i] = 0;
}

int ts_xio_begin(const ts_xio_bus_t *b)
{
    bus = b;
    do_bits = 0;
    do_dirty = 0;
    started_poll = 0;
    mcp_good = mcp_setup() == 0 && mcp_read() == 0;
    ads_good = mcp_good && ads_setup() == 0;
    if (!mcp_good || !ads_good) {
        mcp_fail();
        ads_fail();
        bus = 0;
        return 0;
    }
    return 1;
}

void ts_xio_poll(uint32_t now_ms)
{
    if (!bus) return;
    if (do_dirty && mcp_good) {
        if (wr8(TS_XIO_MCP_ADDR, MCP_OLATB, do_bits)) mcp_fail();
        else do_dirty = 0;
    }
    if (started_poll && (uint32_t)(now_ms - last_ms) < TS_XIO_POLL_MS) return;
    started_poll = 1;
    last_ms = now_ms;

    /* digital: read the inputs, or try to set the chip up again */
    if (!mcp_good) {
        if (mcp_setup() == 0 && mcp_read() == 0) mcp_good = 1;
        else mcp_fail();
    } else if (mcp_read()) {
        mcp_fail();
    }

    /* analog: one channel at a time, round robin */
    if (!ads_good) {
        if (ads_setup() == 0) ads_good = 1;
        else ads_fail();
        return;
    }
    if (ads_busy) {
        int d = ads_done();
        if (d < 0) { ads_fail(); return; }
        if (!d) {
            if ((uint32_t)(now_ms - ads_start_ms) > ADS_TIMEOUT_MS) ads_fail();
            return;
        }
        if (ads_result(ads_ch)) { ads_fail(); return; }
        ads_ch = (uint8_t)((ads_ch + 1) % TS_XIO_AI);
        ads_busy = 0;
    }
    if (ads_start(ads_ch)) { ads_fail(); return; }
    ads_busy = 1;
    ads_start_ms = now_ms;
}

int32_t ts_xio_di(uint8_t ch)
{
    return ch < TS_XIO_DI && mcp_good ? (di_bits >> ch) & 1 : 0;
}

int32_t ts_xio_ai(uint8_t ch)
{
    return ch < TS_XIO_AI && ads_good ? ai_val[ch] : 0;
}

void ts_xio_do(uint8_t ch, int32_t on)
{
    uint8_t bit, next;
    if (ch >= TS_XIO_DO) return;
    bit = (uint8_t)(1u << ch);
    next = on ? (uint8_t)(do_bits | bit) : (uint8_t)(do_bits & ~bit);
    if (next != do_bits) { do_bits = next; do_dirty = 1; }
}

int ts_xio_ok(void) { return bus && mcp_good && ads_good; }
