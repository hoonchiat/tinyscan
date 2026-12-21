# Porting the runtime to a board

Add `runtime/src/*.c` to your firmware and implement these functions:

```c
int32_t  ts_hal_read(uint8_t kind, uint8_t chan);            /* DI: 0/1, AI: 0..1000    */
void     ts_hal_write(uint8_t kind, uint8_t chan, int32_t v); /* DO: 0/1, AO: 0..1000    */
void     ts_hal_pwm(uint8_t chan, int32_t duty, int32_t hz);  /* PWM: every scan          */
uint32_t ts_hal_millis(void);
uint32_t ts_hal_micros(void);                                 /* only used for scan-time stats */
void     ts_hal_tx(const uint8_t *buf, uint16_t len);         /* send bytes to the host  */
int      ts_hal_store(const uint8_t *img, uint16_t len);      /* persist, 0 = ok         */
uint16_t ts_hal_load(uint8_t *buf, uint16_t max);             /* at boot: length or 0    */
```

Keep to the standard IO meanings ([IO_MAP.md](IO_MAP.md)) so programs
move between boards unchanged:

- DI: 1 = active. Use a pull-up and active-low wiring (a button to GND).
- AI: scale the ADC reading to 0..1000, e.g. `(raw * 1000 + max / 2) / max`.
- AO: 0..1000 = 0..100 % duty. Clamp, the program can write any int.
- PWM: `ts_hal_pwm` is called at the end of every scan with the duty
  (0..1000, clamp it) and the frequency in Hz (0 = your default; limit it to
  what the hardware can do). Skip the hardware update when nothing changed.
  A port without PWM channels sets `n_ch[TS_IO_PWM] = 0` and leaves the
  function empty.

Then add the board's pins as a profile in `ide/js/boards.js` and run
`node tools/gen-io-doc.mjs` to list them in IO_MAP.md.

Then give the runtime its memory and call it from your main loop:

```c
static uint8_t prog[512];
static int32_t vars[64], stack[16];

ts_rt_config_t cfg = {
    .mem = { .vars = vars, .vars_max = 64, .stack = stack, .stack_max = 16,
             .n_ch = { 8 /*DI*/, 8 /*DO*/, 4 /*AI*/, 2 /*AO*/, 2 /*PWM*/ } },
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

Beyond those buffers the runtime keeps about 320 bytes of static state (the
VM struct, a force table and the link's receive buffer), and the link needs
about 300 bytes of stack while it handles a command. Making the buffers smaller limits the size of
program the device accepts. The IDE reads the limits with INFO and refuses to
upload a program that doesn't fit.

## Build options and size

The value types beyond 32-bit integers can be left out to save flash. Set
these to 0 with `-D` (or before including `tinyscan.h`):

| Option | Default | Adds |
|---|---|---|
| `TS_CFG_INT64` | 1 | `int64`, `uint64` |
| `TS_CFG_FLOAT` | 1 | `float` |
| `TS_CFG_DOUBLE` | 1 (0 on AVR, whose `double` is 32-bit) | `double` |
| `TS_CFG_MATH` | 1 if FLOAT or DOUBLE | `sqrt`, `sin`, `pow` … (links libm) |

A program that needs a type the firmware left out is refused at upload
with error 13, and the IDE warns before uploading (INFO reports the
features). Flash for the VM, runtime and serial link, linked with
`-Os -ffunction-sections -Wl,--gc-sections` and newlib-nano, including what
it pulls from libgcc and libm:

| Build | Cortex-M4F (GD32F303, STM32F4) | Cortex-M3 (STM32F103) | AVR (ATmega328P) |
|---|---|---|---|
| everything | 42 KB | 44 KB | 18.6 KB (no `double` on AVR) |
| no `double` | 21.8 KB | 24.2 KB | same |
| no `double`, no math | 11.3 KB | | |
| `float` and math, no 64-bit ints | | | 14.5 KB |
| 64-bit ints, no floats | 7.9 KB | | |
| 32-bit ints only | 6.3 KB | 6.2 KB | 9.8 KB |

Most of the "everything" size is the double-precision math library. RAM
is only the buffers you give the runtime plus under 1 KB: an 8 KB
program buffer with 1024 variables and a 64-cell stack is about 13 KB, so
a part with 64 KB of RAM has plenty left. Numbers measured with GCC 13
(arm-none-eabi) and avr-gcc 7.3.

To run a fixed program without the link, compile it with **Export → C header**
in the IDE and call `ts_load()`, `ts_reset()`, then `ts_cycle(&vm, dt_ms)`
from a timer.

For working examples, see `runtime/examples/tinyscan_basic` (Arduino),
`ports/esp-idf` (ESP-IDF) and `ports/stm32` (bare metal, register level: a
good starting point for another Cortex-M chip without a vendor SDK). With ESP-IDF or plain CMake, `runtime/` is a
component/library you can add directly.
