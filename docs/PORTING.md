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
/* retained variables (1.1): n cells saved under a layout key */
int      ts_hal_retain_load(int32_t *cells, uint16_t n, uint32_t key); /* 1 = restored */
int      ts_hal_retain_save(const int32_t *cells, uint16_t n, uint32_t key); /* 0 = ok */
```

`ts_hal_retain_load` fills `cells` and returns 1 only if it has a valid
record saved with the same `n` and `key`; otherwise it returns 0 and the
program's initial values are used. `ts_hal_retain_save` must not leave the
old record unreadable if power fails halfway: write the new record next to
the old one and mark it valid last, or keep two copies. The runtime calls
it only when the values changed and then stayed the same for
`cfg.retain_settle` ms (0 = `TS_RETAIN_SETTLE_MS`, 5 s), never twice within
`cfg.retain_ms` ms (0 = `TS_RETAIN_SAVE_MS`, one minute), for values that
never settle every `cfg.retain_wait` ms (0 = 4 × `retain_ms`), and on stop,
reset and upload (up to `TS_RETAIN_BURST`, 8, of those in a row, then one per
`retain_ms`, so a host looping on the commands can't wear the flash faster). Pick an interval the storage can take: see the wear table
in the [user guide](USER_GUIDE.md#15-values-that-survive-a-power-cut-retain).
`runtime/src/ts_retain_log.h` is a power-safe log in a ring of NOR flash
banks (pages or sectors): give it the bank address, size and count and
three flash calls (program, erase, and read unless the flash is memory
mapped). The STM32 port and the Arduino sketch on the ESP8266 and RP2040 use
it; the sketch keeps a ring of EEPROM slots on AVR, and the ESP-IDF port uses NVS.
A port without storage returns 0 from load and 0 from save; the values then
survive a RESET command but not a power cut. `TS_RETAIN_MAX` (64 cells, 16
on AVR) sets how many cells a program may retain and the size of the
buffer a port needs.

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

Beyond those buffers the runtime keeps about 340 bytes of static state (the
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
| everything | 42.8 KB | 44.3 KB | 19.9 KB (no `double` on AVR) |
| no `double` | 22.4 KB | 24.8 KB | same |
| no `double`, no math | 11.8 KB | 12.7 KB | |
| `float` and math, no 64-bit ints | | | 15.7 KB |
| 64-bit ints, no floats | 8.4 KB | 8.3 KB | |
| 32-bit ints only | 6.9 KB | 6.8 KB | 11.1 KB |

Most of the "everything" size is the double-precision math library. RAM
is only the buffers you give the runtime plus under 1 KB: an 8 KB
program buffer with 1024 variables and a 64-cell stack is about 13 KB, so
a part with 64 KB of RAM has plenty left. Numbers measured for 1.1 with
GCC 13 (arm-none-eabi) and avr-gcc 7.3.

To run a fixed program without the link, compile it with **Export → C header**
in the IDE and call `ts_load()`, `ts_reset()`, then `ts_cycle(&vm, dt_ms)`
from a timer.

For working examples, see `runtime/examples/tinyscan_basic` (Arduino),
`ports/esp-idf` (ESP-IDF) and `ports/stm32` (bare metal, register level: a
good starting point for another Cortex-M chip without a vendor SDK). With ESP-IDF or plain CMake, `runtime/` is a
component/library you can add directly.
