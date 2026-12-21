# Porting the runtime to a board

Add `runtime/src/*.c` to your firmware and implement these functions:

```c
int32_t  ts_hal_read(uint8_t kind, uint8_t chan);            /* DI: 0/1, AI: raw value  */
void     ts_hal_write(uint8_t kind, uint8_t chan, int32_t v); /* DO: 0/1, AO: int value  */
uint32_t ts_hal_millis(void);
uint32_t ts_hal_micros(void);                                 /* only used for scan-time stats */
void     ts_hal_tx(const uint8_t *buf, uint16_t len);         /* send bytes to the host  */
int      ts_hal_store(const uint8_t *img, uint16_t len);      /* persist, 0 = ok         */
uint16_t ts_hal_load(uint8_t *buf, uint16_t max);             /* at boot: length or 0    */
```

Then give the runtime its memory and call it from your main loop:

```c
static uint8_t prog[512];
static int32_t vars[64], stack[16];

ts_rt_config_t cfg = {
    .mem = { .vars = vars, .vars_max = 64, .stack = stack, .stack_max = 16,
             .n_ch = { 8 /*DI*/, 8 /*DO*/, 4 /*AI*/, 2 /*AO*/ } },
    .prog = prog, .prog_max = sizeof prog,
};
/* optional: cfg.unlocked = key_switch_in_prog;  (refuse changes unless it returns 1) */
ts_rt_init(&cfg);
for (;;) {
    while (uart_has_byte()) ts_rt_rx(uart_get_byte());
    ts_rt_poll();      /* runs a scan when one is due */
}
```

Zero the whole `ts_rt_config_t` (an initializer like the one above, or
`memset`) so optional fields you don't use, such as `unlocked`, are NULL.
`unlocked` is a write-protect hook: see [SECURITY.md](../SECURITY.md).

Beyond those buffers the runtime keeps about 260 bytes of static state (the
VM struct, a force table and the link's receive buffer), and the link needs
about 300 bytes of stack while it handles a command. Making the buffers smaller limits the size of
program the device accepts. The IDE reads the limits with INFO and refuses to
upload a program that doesn't fit.

To run a fixed program without the link, compile it with **Export → C header**
in the IDE and call `ts_load()`, `ts_reset()`, then `ts_cycle(&vm, dt_ms)`
from a timer.

For working examples, see `runtime/examples/tinyscan_basic` (Arduino) and
`ports/esp-idf` (ESP-IDF). With ESP-IDF or plain CMake, `runtime/` is a
component/library you can add directly.
