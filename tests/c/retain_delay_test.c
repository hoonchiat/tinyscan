/*
 * Delayed saving of retained variables (ts_runtime.c), on the host with a
 * fake clock. The program (tests/run.mjs compiles it) copies AI0 into the
 * retained variable sp, and counts in the retained variable n while DI0 is
 * on:
 *   - a setpoint turned through many values is saved once, at its final
 *     value, after it has settled;
 *   - never two saves within the interval;
 *   - a value that never settles is still saved, every "wait";
 *   - nothing is saved while nothing changes (the initial values once,
 *     when storage holds none).
 *
 *   retain_delay_test prog.tsb
 */
#include "ts_runtime.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint8_t prog[4096];
static int32_t vars[256], stack[32];
static int32_t di, ai;
static uint32_t now;
static long saves;
static uint32_t last_save = 0xFFFFFFFFu;
static int link_phase; /* host-asked saves may come closer together */
static int32_t saved[TS_RETAIN_MAX];
static uint8_t img[4096];
static uint16_t img_len;

int32_t ts_hal_read(uint8_t k, uint8_t c) { (void)c; return k == TS_IO_DI ? di : ai; }
void ts_hal_write(uint8_t k, uint8_t c, int32_t v) { (void)k; (void)c; (void)v; }
void ts_hal_pwm(uint8_t c, int32_t d, int32_t f) { (void)c; (void)d; (void)f; }
uint32_t ts_hal_millis(void) { return now; }
uint32_t ts_hal_micros(void) { return now * 1000u; }
void ts_hal_tx(const uint8_t *b, uint16_t n) { (void)b; (void)n; }
int ts_hal_store(const uint8_t *p, uint16_t n) { (void)p; (void)n; return 0; }
uint16_t ts_hal_load(uint8_t *buf, uint16_t max) { if (img_len > max) return 0; memcpy(buf, img, img_len); return img_len; }
int ts_hal_retain_load(int32_t *c, uint16_t n, uint32_t k) { (void)c; (void)n; (void)k; return 0; }
int ts_hal_retain_save(const int32_t *c, uint16_t n, uint32_t k)
{
    (void)k;
    if (!link_phase && last_save != 0xFFFFFFFFu && now - last_save < 60000u) { printf("FAIL: two saves %u ms apart\n", now - last_save); exit(1); }
    memcpy(saved, c, 4u * n);
    last_save = now;
    saves++;
    return 0;
}

/* one command frame from the host: A5 cmd len payload crc8 */
static void send(uint8_t cmd)
{
    uint8_t f[4] = { 0xA5, cmd, 0, 0 }, c = 0;
    for (int i = 1; i <= 2; i++) {
        c ^= f[i];
        for (int k = 0; k < 8; k++) c = (uint8_t)((c & 0x80) ? (c << 1) ^ 0x07 : (c << 1));
    }
    f[3] = c;
    for (int i = 0; i < 4; i++) ts_rt_rx(f[i]);
}

static void run_for(uint32_t ms) { uint32_t end = now + ms; while (now != end) { now++; ts_rt_poll(); } }
#define CHECK(c, m) do { if (!(c)) { printf("FAIL: %s (t=%u, saves %ld, sp %d)\n", m, now, saves, saved[0]); return 1; } } while (0)

int main(int argc, char **argv)
{
    ts_rt_config_t cfg;
    FILE *f;
    long s0;
    int i;
    if (argc < 2 || !(f = fopen(argv[1], "rb"))) { puts("usage: retain_delay_test prog.tsb"); return 2; }
    img_len = (uint16_t)fread(img, 1, sizeof img, f);
    fclose(f);
    memset(&cfg, 0, sizeof cfg);
    cfg.mem.vars = vars; cfg.mem.vars_max = 256;
    cfg.mem.stack = stack; cfg.mem.stack_max = 32;
    cfg.mem.n_ch[TS_IO_DI] = 1; cfg.mem.n_ch[TS_IO_AI] = 1;
    cfg.prog = prog; cfg.prog_max = sizeof prog;
    cfg.retain_ms = 60000u; cfg.retain_settle = 5000u; /* wait: 4 min */
    now = 1000;
    ts_rt_init(&cfg);
    CHECK(ts_rt_state() == TS_ST_RUNNING, "program did not start");

    run_for(10u * 60000u);                 /* nothing stored yet: the initial values, once */
    CHECK(saves == 1 && saved[0] == 0, "initial values not saved once");
    run_for(10u * 60000u);
    CHECK(saves == 1, "saved with nothing changed");
    saves = 0;

    for (i = 1; i <= 40; i++) { ai = i * 10; run_for(500); } /* turned for 20 s */
    run_for(4000);
    CHECK(saves == 0, "saved while the setpoint was still settling");
    run_for(2000);
    CHECK(saves == 1 && saved[0] == 400, "settled setpoint not saved once, at its final value");

    ai = 123; run_for(10000);               /* changed again soon: waits for the interval */
    CHECK(saves == 1, "saved again within the interval");
    run_for(60000);
    CHECK(saves == 2 && saved[0] == 123, "second change not saved after the interval");

    run_for(30u * 60000u);
    CHECK(saves == 2, "saved again with nothing changed");

    di = 1; s0 = saves;                     /* n counts every cycle: never settles */
    run_for(20u * 60000u);
    CHECK(saves - s0 >= 4 && saves - s0 <= 6, "a value that never settles not saved every 4 min");
    /* a host looping STOP / RUN while n changes: the first TS_RETAIN_BURST
     * stops save at once, then about one per interval */
    run_for(30u * 60000u);
    di = 1; link_phase = 1; s0 = saves;
    send(TS_CMD_STOP);
    CHECK(saves == s0 + 1, "STOP did not save at once");
    send(TS_CMD_RUN);
    for (i = 0; i < 600; i++) { run_for(500); send(TS_CMD_STOP); run_for(500); send(TS_CMD_RUN); } /* 10 min */
    CHECK(saves - s0 >= TS_RETAIN_BURST && saves - s0 <= TS_RETAIN_BURST + 14,
          "a STOP/RUN loop wore the flash faster than the schedule");
    printf("ok: %ld saves (%ld in a 10-minute STOP/RUN loop)\n", saves, saves - s0);
    return 0;
}
