/*
 * TinyScan runtime: fixed-interval scan scheduler and host link.
 *
 * Frame (both directions):  A5 | cmd | len | payload[len] | crc8(cmd,len,payload)
 * Reply cmd = request cmd | 0x80, payload[0] = status (TS_OK or error code).
 *
 */
#include "ts_runtime.h"
#include <string.h>

static ts_rt_config_t cfg;
static ts_vm_t vm;
static uint8_t state = TS_ST_EMPTY;
static uint32_t next_ms, last_ms;
static uint32_t cycles, last_us, max_us;
/* delayed retain saving: see ts_runtime.h */
static uint32_t rt_check_ms, rt_saved_ms, rt_changed_ms, rt_dirty_ms, rt_seen;
static uint8_t rt_dirty;
/* saves asked for by the host (STOP, RESET, upload): a budget of
 * TS_RETAIN_BURST, one back per save interval, so a host that loops on
 * them can't wear the flash faster than the normal schedule does */
static uint8_t rt_tokens = TS_RETAIN_BURST;
static uint32_t rt_token_ms;

/* ---- link receive state ---- */
static uint8_t rx_buf[TS_LINK_MAX + 3]; /* cmd len payload crc */
static uint16_t rx_n;
static uint8_t rx_sync;
static uint32_t rx_last_ms;

static uint8_t crc8(const uint8_t *p, uint16_t n)
{
    uint8_t c = 0;
    while (n--) {
        uint8_t k;
        c ^= *p++;
        for (k = 0; k < 8; k++) c = (uint8_t)((c & 0x80) ? (c << 1) ^ 0x07 : (c << 1));
    }
    return c;
}

static uint16_t rd16(const uint8_t *p) { return (uint16_t)(p[0] | (p[1] << 8)); }
static void wr16(uint8_t *p, uint16_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }
static void wr32(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); p[2] = (uint8_t)(v >> 16); p[3] = (uint8_t)(v >> 24);
}

static void reply(uint8_t cmd, const uint8_t *data, uint8_t n)
{
    uint8_t f[TS_LINK_MAX + 4];
    f[0] = TS_LINK_SYNC;
    f[1] = (uint8_t)(cmd | 0x80);
    f[2] = n;
    if (n) memcpy(f + 3, data, n);
    f[3 + n] = crc8(f + 1, (uint16_t)(n + 2));
    ts_hal_tx(f, (uint16_t)(n + 4));
}

static void reply_status(uint8_t cmd, uint8_t st) { reply(cmd, &st, 1); }

/* Save the retained values now, if they changed and the budget allows;
 * otherwise the normal schedule (retain_tick) saves them. */
static void save_now(void)
{
    uint32_t now = ts_hal_millis(), every = cfg.retain_ms ? cfg.retain_ms : TS_RETAIN_SAVE_MS;
    while (rt_tokens < TS_RETAIN_BURST && now - rt_token_ms >= every) { rt_tokens++; rt_token_ms += every; }
    if (rt_tokens >= TS_RETAIN_BURST) rt_token_ms = now;
    if (rt_tokens && ts_retain_save(&vm)) rt_tokens--; /* only a real write costs one */
}

static void stop(void)
{
    if (state == TS_ST_RUNNING) state = TS_ST_STOPPED;
    save_now();
}

static void start(void)
{
    if (state == TS_ST_STOPPED) {
        state = TS_ST_RUNNING;
        last_ms = ts_hal_millis();
        next_ms = last_ms + vm.cycle_ms;
    }
}

static int load_and_reset(uint16_t len, uint8_t cold)
{
    int r;
    if (!cold) save_now(); /* keep what the running program retained */
    r = ts_load(&vm, &cfg.mem, cfg.prog, len);
    if (r != TS_OK) { state = TS_ST_EMPTY; return r; }
    state = TS_ST_STOPPED;
    cycles = 0; max_us = 0;
    rt_saved_ms = rt_check_ms = ts_hal_millis();
    rt_dirty = 0;
    r = cold ? ts_reset_cold(&vm) : ts_reset(&vm);
    if (r != TS_OK) state = TS_ST_FAULT;
    return r;
}

static void do_cycle(uint16_t dt)
{
    uint32_t t0 = ts_hal_micros(), us;
    int r = ts_cycle(&vm, dt);
    us = ts_hal_micros() - t0;
    last_us = us;
    if (us > max_us) max_us = us;
    cycles++;
    if (r != TS_OK) state = TS_ST_FAULT;
}

void ts_rt_init(const ts_rt_config_t *c)
{
    uint16_t len;
    cfg = *c;
    state = TS_ST_EMPTY;
    len = ts_hal_load(cfg.prog, cfg.prog_max);
    if (len && load_and_reset(len, 0) == TS_OK) start();
}

static void retain_tick(uint32_t now)
{
    uint32_t every = cfg.retain_ms ? cfg.retain_ms : TS_RETAIN_SAVE_MS;
    uint32_t settle = cfg.retain_settle ? cfg.retain_settle : TS_RETAIN_SETTLE_MS;
    uint32_t wait = cfg.retain_wait ? cfg.retain_wait : 4u * every;
    uint32_t c;
    if (!vm.loaded || !vm.retain_n || now - rt_check_ms < TS_RETAIN_CHECK_MS) return;
    rt_check_ms = now;
    c = ts_retain_crc(&vm);
    if (vm.retain_valid && c == vm.retain_crc) { rt_dirty = 0; return; } /* storage holds these */
    if (!rt_dirty) { rt_dirty = 1; rt_dirty_ms = rt_changed_ms = now; rt_seen = c; }
    else if (c != rt_seen) { rt_seen = c; rt_changed_ms = now; }
    if (now - rt_saved_ms < every) return;
    if (now - rt_changed_ms >= settle || now - rt_dirty_ms >= wait) {
        rt_saved_ms = now; /* a failed save is tried again after the interval */
        if (ts_retain_save(&vm)) rt_dirty = 0;
    }
}

void ts_rt_poll(void)
{
    uint32_t now = ts_hal_millis();
    retain_tick(now);
    if (state != TS_ST_RUNNING) return;
    if ((int32_t)(now - next_ms) < 0) return;
    {
        uint32_t dt = now - last_ms;
        if (dt > 0xFFFFu) dt = 0xFFFFu;
        last_ms = now;
        next_ms += vm.cycle_ms;
        /* Overrun: we fell more than a cycle behind, resynchronise. */
        if ((int32_t)(now - next_ms) >= 0) next_ms = now + vm.cycle_ms;
        do_cycle((uint16_t)dt);
    }
}

uint8_t ts_rt_state(void) { return state; }
ts_vm_t *ts_rt_vm(void) { return &vm; }

static int locked(void) { return cfg.unlocked && !cfg.unlocked(); }

static void handle(uint8_t cmd, const uint8_t *p, uint8_t n)
{
    uint8_t out[TS_LINK_MAX];
    if (cmd != TS_CMD_INFO && cmd != TS_CMD_STATUS && cmd != TS_CMD_READ && locked()) {
        reply_status(cmd, TS_E_LOCKED);
        return;
    }
    switch (cmd) {
    case TS_CMD_INFO:
        out[0] = TS_OK;
        out[1] = TS_PROTO_VERSION;
        out[2] = TS_IMAGE_VERSION;
        wr16(out + 3, cfg.prog_max);
        wr16(out + 5, cfg.mem.vars_max);
        out[7] = cfg.mem.stack_max;
        memcpy(out + 8, cfg.mem.n_ch, 4); /* DI DO AI AO */
        out[12] = state;
        out[13] = (uint8_t)((cfg.unlocked ? TS_INFO_PROTECTED : 0u) | (locked() ? TS_INFO_LOCKED : 0u));
        out[14] = cfg.mem.n_ch[TS_IO_PWM];
        out[15] = TS_FEATURES;
        out[16] = TS_CALL_MAX;
        out[17] = TS_RETAIN_MAX;
        reply(cmd, out, 18);
        return;
    case TS_CMD_STATUS:
        out[0] = TS_OK;
        out[1] = state;
        out[2] = vm.fault;
        wr32(out + 3, cycles);
        wr32(out + 7, last_us);
        wr32(out + 11, max_us);
        wr16(out + 15, vm.loaded ? vm.cycle_ms : 0);
        reply(cmd, out, 17);
        return;
    case TS_CMD_STOP:
        stop();
        reply_status(cmd, TS_OK);
        return;
    case TS_CMD_RUN:
        if (state == TS_ST_EMPTY) { reply_status(cmd, TS_E_NOPROG); return; }
        if (state == TS_ST_FAULT) {
            int r = load_and_reset(vm.img_len, 0); /* restart from init */
            if (r != TS_OK) { reply_status(cmd, (uint8_t)r); return; }
        }
        start();
        reply_status(cmd, TS_OK);
        return;
    case TS_CMD_STEP:
        if (state != TS_ST_STOPPED) { reply_status(cmd, TS_E_ARG); return; }
        do_cycle(vm.cycle_ms);
        reply_status(cmd, vm.fault);
        return;
    case TS_CMD_RESET: /* [cold8]: 1 = retained variables back to their initial values too */
        if (state == TS_ST_EMPTY) { reply_status(cmd, TS_E_NOPROG); return; }
        {
            uint8_t was_running = state == TS_ST_RUNNING;
            int r = load_and_reset(vm.img_len, (uint8_t)(n >= 1 && p[0] == 1));
            if (r == TS_OK && n >= 1 && p[0] == 1) save_now();
            if (r == TS_OK && was_running) start();
            reply_status(cmd, (uint8_t)r);
        }
        return;
    case TS_CMD_WRITE: { /* off16 data... : stops and invalidates the program */
        uint16_t off;
        if (n < 2) { reply_status(cmd, TS_E_ARG); return; }
        off = rd16(p);
        if ((uint32_t)off + (n - 2u) > cfg.prog_max) { reply_status(cmd, TS_E_SIZE); return; }
        if (state != TS_ST_EMPTY) {
            ts_safe_outputs(&vm);
            save_now(); /* before the program's image is overwritten */
        }
        state = TS_ST_EMPTY;
        vm.loaded = 0;
        memcpy(cfg.prog + off, p + 2, n - 2u);
        reply_status(cmd, TS_OK);
        return;
    }
    case TS_CMD_COMMIT: { /* len16 run8 */
        uint16_t len;
        int r;
        if (n < 3) { reply_status(cmd, TS_E_ARG); return; }
        len = rd16(p);
        if (len > cfg.prog_max) { reply_status(cmd, TS_E_SIZE); return; }
        r = load_and_reset(len, 0);
        if (r == TS_OK && ts_hal_store(cfg.prog, len) != 0) r = TS_E_SIZE;
        if (r == TS_OK && p[2]) start();
        reply_status(cmd, (uint8_t)r);
        return;
    }
    case TS_CMD_READ: { /* start16 count8 -> i32 * count */
        uint16_t s, i;
        uint8_t cnt;
        if (n < 3 || !vm.loaded) { reply_status(cmd, TS_E_ARG); return; }
        s = rd16(p); cnt = p[2];
        if (cnt > (TS_LINK_MAX - 1) / 4 || (uint32_t)s + cnt > vm.n_vars) { reply_status(cmd, TS_E_ARG); return; }
        out[0] = TS_OK;
        for (i = 0; i < cnt; i++) wr32(out + 1 + 4 * i, (uint32_t)cfg.mem.vars[s + i]);
        reply(cmd, out, (uint8_t)(1 + 4 * cnt));
        return;
    }
    case TS_CMD_FORCE: case TS_CMD_SETVAR: { /* var16 val32 */
        uint16_t var;
        int32_t val;
        if (n < 6 || !vm.loaded) { reply_status(cmd, TS_E_ARG); return; }
        var = rd16(p);
        val = (int32_t)((uint32_t)p[2] | ((uint32_t)p[3] << 8) | ((uint32_t)p[4] << 16) | ((uint32_t)p[5] << 24));
        if (cmd == TS_CMD_FORCE) { reply_status(cmd, (uint8_t)ts_force(&vm, var, val)); return; }
        if (var >= vm.n_vars) { reply_status(cmd, TS_E_ARG); return; }
        cfg.mem.vars[var] = val;
        reply_status(cmd, TS_OK);
        return;
    }
    case TS_CMD_UNFORCE:
        if (n < 2) { reply_status(cmd, TS_E_ARG); return; }
        reply_status(cmd, (uint8_t)ts_unforce(&vm, rd16(p)));
        return;
    default:
        reply_status(cmd, TS_E_ARG);
        return;
    }
}

void ts_rt_rx(uint8_t b)
{
    uint32_t now = ts_hal_millis();
    /* A gap inside a frame means the rest was lost: drop it, so a stray
     * sync byte can't swallow the next real frame. */
    if (rx_sync && now - rx_last_ms > TS_LINK_RX_TIMEOUT_MS) rx_sync = 0;
    rx_last_ms = now;
    if (!rx_sync) {
        if (b == TS_LINK_SYNC) { rx_sync = 1; rx_n = 0; }
        return;
    }
    rx_buf[rx_n++] = b;
    if (rx_n == 2 && rx_buf[1] > TS_LINK_MAX) { rx_sync = 0; return; }
    if (rx_n >= 2 && rx_n == (uint16_t)rx_buf[1] + 3u) {
        rx_sync = 0;
        if (crc8(rx_buf, (uint16_t)(rx_n - 1)) == rx_buf[rx_n - 1])
            handle(rx_buf[0], rx_buf + 2, rx_buf[1]);
    }
}
