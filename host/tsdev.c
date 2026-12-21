/*
 * tsdev - a TinyScan "device" on the host. Speaks the serial link protocol
 * on stdin/stdout, so the IDE protocol code can be tested end to end.
 * IO is simulated: AI channels read 0, DI channels read 0, outputs are
 * reported on stderr.
 */
#define _POSIX_C_SOURCE 200809L
#include "ts_runtime.h"
#include <stdio.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <poll.h>

static uint8_t prog[4096];
static uint8_t stored[4096];
static uint16_t stored_len;
static int32_t vars[256];
static int32_t stack[32];

int32_t ts_hal_read(uint8_t kind, uint8_t chan) { (void)kind; (void)chan; return 0; }
void ts_hal_write(uint8_t kind, uint8_t chan, int32_t value) { (void)kind; (void)chan; (void)value; }
void ts_hal_pwm(uint8_t chan, int32_t duty, int32_t freq) { (void)chan; (void)duty; (void)freq; }

static uint64_t now_us(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (uint64_t)t.tv_sec * 1000000u + (uint64_t)t.tv_nsec / 1000u;
}
uint32_t ts_hal_millis(void) { return (uint32_t)(now_us() / 1000u); }
uint32_t ts_hal_micros(void) { return (uint32_t)now_us(); }
void ts_hal_tx(const uint8_t *buf, uint16_t len)
{
    if (write(1, buf, len) != (ssize_t)len) _exit(1);
}
int ts_hal_store(const uint8_t *img, uint16_t len) { memcpy(stored, img, len); stored_len = len; return 0; }
uint16_t ts_hal_load(uint8_t *buf, uint16_t max)
{
    if (!stored_len || stored_len > max) return 0;
    memcpy(buf, stored, stored_len);
    return stored_len;
}

/* Retained variables: kept in memory while tsdev runs. */
static int32_t kept[TS_RETAIN_MAX];
static uint16_t kept_n;
static uint32_t kept_key;
int ts_hal_retain_load(int32_t *cells, uint16_t n, uint32_t key)
{
    if (!kept_n || n != kept_n || key != kept_key) return 0;
    memcpy(cells, kept, 4u * n);
    return 1;
}
int ts_hal_retain_save(const int32_t *cells, uint16_t n, uint32_t key)
{
    if (n > TS_RETAIN_MAX) return -1;
    memcpy(kept, cells, 4u * n);
    kept_n = n;
    kept_key = key;
    return 0;
}

int main(void)
{
    ts_rt_config_t cfg;
    memset(&cfg, 0, sizeof cfg);
    cfg.mem.vars = vars; cfg.mem.vars_max = 256;
    cfg.mem.stack = stack; cfg.mem.stack_max = 32;
    cfg.mem.n_ch[TS_IO_DI] = 8; cfg.mem.n_ch[TS_IO_DO] = 8;
    cfg.mem.n_ch[TS_IO_AI] = 4; cfg.mem.n_ch[TS_IO_AO] = 4; cfg.mem.n_ch[TS_IO_PWM] = 2;
    cfg.prog = prog; cfg.prog_max = sizeof prog;
    ts_rt_init(&cfg);
    for (;;) {
        struct pollfd p = { 0, POLLIN, 0 };
        if (poll(&p, 1, 1) > 0) {
            uint8_t b[256];
            ssize_t n = read(0, b, sizeof b), i;
            if (n <= 0) return 0;
            for (i = 0; i < n; i++) ts_rt_rx(b[i]);
        }
        ts_rt_poll();
    }
}
