/*
 * Fuzz the runtime's host link (ts_rt_rx -> command handler) together with
 * the scheduler: an attacker with the serial port sends any frames.
 *
 * Input: a sequence of records [cmd][len][payload...]. Most are sent as valid
 * frames (CRC added) so the handlers are reached; records with cmd 0xFF are
 * sent as raw bytes to exercise resync, cmd 0xFE toggles the write-protect
 * switch, cmd 0xFD pauses past the receive timeout. Time advances between
 * records. The first input byte, bit 0, installs the write-protect hook.
 */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "tinyscan.h"
#include "ts_runtime.h"

#define CHECK(c) do { if (!(c)) __builtin_trap(); } while (0)
#define PROG_MAX 600
#define VARS 48
#define STACK 8
static const uint8_t N_CH[TS_IO_KINDS] = { 3, 3, 2, 2, 2 };

static uint8_t *prog, *store_buf;
static uint16_t store_len;
static int32_t *vars, *stack;
static uint32_t now_ms;
static int unlock_state;
static int unlocked(void) { return unlock_state; }

int32_t ts_hal_read(uint8_t kind, uint8_t ch) { CHECK((kind == TS_IO_DI || kind == TS_IO_AI) && ch < N_CH[kind]); return ch; }
void ts_hal_write(uint8_t kind, uint8_t ch, int32_t v) { CHECK((kind == TS_IO_DO || kind == TS_IO_AO) && ch < N_CH[kind]); (void)v; }
void ts_hal_pwm(uint8_t ch, int32_t duty, int32_t freq) { CHECK(ch < N_CH[TS_IO_PWM]); (void)duty; (void)freq; }
uint32_t ts_hal_millis(void) { return now_ms; }
uint32_t ts_hal_micros(void) { return now_ms * 1000u; }
void ts_hal_tx(const uint8_t *buf, uint16_t len)
{
    /* replies must be well formed and fit the link limit */
    CHECK(len >= 5 && len <= TS_LINK_MAX + 4 && buf[0] == TS_LINK_SYNC && buf[2] == len - 4);
}
int ts_hal_store(const uint8_t *img, uint16_t len) { CHECK(len <= PROG_MAX); memcpy(store_buf, img, len); store_len = len; return 0; }
static int32_t kept[TS_RETAIN_MAX];
static uint16_t kept_n;
static uint32_t kept_key;
int ts_hal_retain_load(int32_t *cells, uint16_t n, uint32_t key)
{
    CHECK(n <= TS_RETAIN_MAX);
    if (n != kept_n || key != kept_key) return 0;
    memcpy(cells, kept, 4u * n);
    return 1;
}
int ts_hal_retain_save(const int32_t *cells, uint16_t n, uint32_t key)
{
    CHECK(n <= TS_RETAIN_MAX);
    memcpy(kept, cells, 4u * n);
    kept_n = n; kept_key = key;
    return 0;
}
uint16_t ts_hal_load(uint8_t *buf, uint16_t max) { if (store_len > max) return 0; memcpy(buf, store_buf, store_len); return store_len; }

static uint8_t crc8(const uint8_t *p, size_t n)
{
    uint8_t c = 0;
    while (n--) { c ^= *p++; for (int k = 0; k < 8; k++) c = (uint8_t)(c & 0x80 ? (c << 1) ^ 0x07 : c << 1); }
    return c;
}

int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size)
{
    if (!prog) {
        prog = malloc(PROG_MAX); store_buf = malloc(PROG_MAX);
        vars = malloc(sizeof(int32_t) * VARS); stack = malloc(sizeof(int32_t) * STACK);
    }
    store_len = 0;
    kept_n = 0;
    now_ms = 1000;
    ts_rt_config_t cfg;
    memset(&cfg, 0, sizeof cfg);
    cfg.mem = (ts_mem_t){ vars, VARS, stack, STACK, { N_CH[0], N_CH[1], N_CH[2], N_CH[3], N_CH[4] } };
    cfg.prog = prog;
    cfg.prog_max = PROG_MAX;
    if (size && (data[0] & 1)) cfg.unlocked = unlocked;
    unlock_state = 0;
    ts_rt_init(&cfg);
    /* flush any partial frame left by the previous input */
    for (int i = 0; i < TS_LINK_MAX + 4; i++) ts_rt_rx(0);

    size_t i = 0;
    while (i + 2 <= size) {
        uint8_t cmd = data[i], len = data[i + 1];
        i += 2;
        if (cmd == 0xFE || cmd == 0xFD) { /* 1-byte records */
            i -= 1;
            if (cmd == 0xFE) unlock_state = !unlock_state;
            else now_ms += TS_LINK_RX_TIMEOUT_MS + 1;
            continue;
        }
        /* while locked, no frame may change the program or the stored copy */
        int locked = cfg.unlocked && !unlock_state;
        uint32_t prog_crc = 0, store_crc = 0;
        uint16_t slen = store_len;
        if (locked) { prog_crc = ts_crc32(prog, PROG_MAX); store_crc = ts_crc32(store_buf, PROG_MAX); }
        if (len > size - i) len = (uint8_t)(size - i);
        if (cmd == 0xFF) {
            for (uint8_t k = 0; k < len; k++) ts_rt_rx(data[i + k]);
        } else {
            if (len > TS_LINK_MAX) len = TS_LINK_MAX;
            uint8_t f[TS_LINK_MAX + 4];
            f[0] = TS_LINK_SYNC; f[1] = cmd; f[2] = len;
            memcpy(f + 3, data + i, len);
            f[3 + len] = crc8(f + 1, (size_t)len + 2);
            for (int k = 0; k < len + 4; k++) ts_rt_rx(f[k]);
        }
        if (locked) CHECK(prog_crc == ts_crc32(prog, PROG_MAX) && store_crc == ts_crc32(store_buf, PROG_MAX) && slen == store_len);
        i += len;
        now_ms += 7;
        ts_rt_poll();
        now_ms += 50;
        ts_rt_poll();
        if ((cmd & 7) == 3) { now_ms += TS_RETAIN_SAVE_MS; ts_rt_poll(); } /* reach the retain save */
    }
    /* a stored program must reload cleanly after a "power cycle" */
    ts_rt_init(&cfg);
    for (int k = 0; k < 5; k++) { now_ms += 100; ts_rt_poll(); }
    return 0;
}
