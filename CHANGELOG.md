# Changelog

## 1.1.0-dev

In development; not released yet. The latest release is 1.0.0.

## 1.0.0

The first release.

**Language** ([reference](docs/LANGUAGE.md))
- Scan-cycle programs: `cycle`, `init`, `loop`, inputs and outputs mapped
  to standard IO slots (`DI`, `DO`, `AI`, `AO`, `PWM`) and named slots
  (`BOOT`, `LED`, `LED_R/G/B`).
- Types `bool`, `int`, `uint`, `int64`, `uint64`, `float`, `double`, with
  automatic conversion only where nothing is lost and conversion functions
  for the rest.
- `if`/`elsif`/`else`, `switch` with lists and ranges, functions with
  parameters, results and locals (no recursion, 8 calls deep).
- PLC timers (`ton`, `tof`, `blink`, `elapsed`), edges (`rise`, `fall`),
  `min`/`max`/`abs`/`clamp`, `map`/`mapf`, `pwm_freq`, and a math library
  for `float` and `double`.

**Runtime** (`runtime/`)
- C99 bytecode VM, scan scheduler and serial link (protocol 2). No heap, no
  recursion; every image is verified before it runs, and every scan ends.
- 64-bit integers, `float`, `double` and the math library can each be left
  out of a build (`TS_CFG_*`). 6.3 KB of flash with 32-bit ints only, 42 KB
  with everything on a Cortex-M4F.
- Optional write-protect input.

**IDE** (`ide/`, or the single file `tinyscan-ide.html`)
- Editor with syntax highlighting, live errors and undo/redo; simulator with
  breakpoints (also in functions), stepping, watch, force and trace plot;
  bytecode view.
- Upload and live debugging over Web Serial (Chrome, Edge).
- Firmware flashing: ESP32-S3 and ESP32-C6 (esptool-js), STM32F103 and
  GD32F303 (the chip's ROM serial bootloader).

**Ports**
- ESP-IDF: ESP32, ESP32-S3, ESP32-C3, ESP32-C6, with the BOOT button and the
  RGB LED as named slots.
- Bare metal: STM32F103 ("Blue Pill") and GD32F303.
- Arduino library and sketch: Uno and other AVR boards, RP2040 Pico, and
  other Arduino cores.
- [IO map](docs/IO_MAP.md) of every board's pins.

**Tools and checks**
- `tsc` command-line compiler, `tsrun` and `tsdev` host tools.
- Tests compare the simulator with the C VM on 600 random programs; fuzzing
  with sanitizers; QEMU tests of the ESP32 and STM32 firmware; CI on every
  push. See [SECURITY.md](SECURITY.md) for the security review.
