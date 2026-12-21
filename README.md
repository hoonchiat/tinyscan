# TinyScan

A small, non-object-oriented scripting language for microcontrollers, plus a
browser IDE to write, simulate, debug and download programs.

Programs work like a PLC **scan cycle**. You choose a fixed interval
(`cycle 50ms`), and every interval the device:

1. reads every **input** pin into its mapped variable,
2. runs your `loop ... end` block once, top to bottom,
3. writes every **output** variable to its pin.

```
program heater
cycle 100ms

input  temp   : int  @ AI0     // variables mapped to IO slots
input  button : bool @ DI0
output relay  : bool @ DO0
output led    : bool @ DO1

const  BAND = 5
var    setp = 215
timer  flash

loop
  if temp < setp - BAND then
    relay = true
  elsif temp > setp + BAND then
    relay = false
  end
  if rise(button) then
    setp = setp + 5
  end
  led = blink(flash, 500ms)
end
```

## What's in the box

| Part | Where | What it is |
|---|---|---|
| Runtime (device) | `runtime/src` | C99 bytecode VM + scan scheduler + serial link. No heap, no recursion, no floating point. Also an Arduino library (`runtime/`). |
| Compiler | `ide/js/compiler.js` | Source → bytecode image, in the browser (and in Node for the CLI). |
| Simulator | `ide/js/vm.js` | The same VM in JavaScript, step by step. A test checks it gives exactly the same results as the C VM. |
| IDE | `ide/` | Editor with syntax highlighting and live errors, simulated IO panel, watch/force, breakpoints, trace plot, bytecode view, Web Serial upload and live debugging, firmware flashing for ESP32-S3/C6. Plain static files, no build step. |
| ESP32 port | `ports/esp-idf` | Native ESP-IDF 5.x app for ESP32 / S3 / C3 / C6: GPIO, ADC, PWM, program kept in NVS, link over UART or built-in USB. |
| Host tools | `host/`, `tools/` | `tsrun` (run an image on the PC), `tsdev` (a fake device on stdin/stdout), `tsc` (CLI compiler). |

## Quick start

```bash
node tools/serve.mjs            # then open http://localhost:8080/
```

Or build the IDE as one self-contained HTML file (scripts, examples and
ESP32-S3/C6 firmware inside) that opens from disk with a double-click:

```bash
node tools/build-single.mjs     # writes dist/tinyscan-ide.html
```

Use Chrome or Edge to upload to a board (the Web Serial API needs `https://`
or `http://localhost`). The simulator works in any modern browser.

For ESP32-S3 and ESP32-C6 boards, click **Flash…** in the IDE: it carries
prebuilt firmware (`ide/firmware/`) and installs it over USB with Espressif's
esptool-js. For other ESP32 chips, build and flash the ESP-IDF port: see
[ports/esp-idf](ports/esp-idf/README.md).

For Arduino-compatible boards, flash `runtime/examples/tinyscan_basic/tinyscan_basic.ino`
once (copy the `runtime` folder into your Arduino `libraries` folder as
`TinyScan`, and edit the pin tables in the sketch). Then in the IDE choose
**Device → Connect → Upload**. The program is stored in EEPROM and runs again
after power-up.

Command line:

```bash
node tools/tsc.mjs ide/examples/heater.tsn -l     # compile + list bytecode
make -C host && ./host/tsrun ide/examples/heater.tsb -n 20
npm test                                          # build host tools + all tests
```

## Size

Measured with avr-gcc `-Os` for an ATmega328P (Arduino Uno):

| | Flash | RAM |
|---|---|---|
| VM only (`tinyscan_vm.c`) | ~4.7 KB | none of its own; uses the buffers you give it |
| VM + runtime + serial link | ~7 KB | ~0.9 KB with a 384 B program buffer, 48 variables, stack of 16 |

A program uses 4 bytes of RAM per variable (timers use 2 slots, each
`rise`/`fall` call uses 1) plus 4 bytes per stack level. The compiler shows
these numbers as you type. The example programs compile to 44–146 bytes.

## Design choices

- **Every scan finishes.** The language has no `while`/`for`. The device's
  verifier accepts forward jumps only, so a cycle runs at most as many
  instructions as the program has. A runaway loop can't happen.
- **Untrusted bytecode is checked before it runs**: CRC, sizes, opcodes,
  operands, variable indexes and jump targets. At run time only the stack
  depth is checked. A fault drives every output to 0/false.
- **Same VM everywhere.** The simulator is a line-for-line port of the C VM,
  and the test suite compares them on 300 random programs.
- **Plain integers.** `int` is 32-bit and wraps on overflow, `x / 0` is 0.
  There are no floats, so small chips don't need a soft-float library. Use
  scaled integers, e.g. tenths of a degree.
- **Security.** The link has no password; an optional write-protect input
  makes changes need a physical switch. See [SECURITY.md](SECURITY.md) for
  the threat model, the last review and how to harden a deployed board.

**New here?** Start with the [installation guide](docs/INSTALL.md), then the
[user guide](docs/USER_GUIDE.md).

Further reading: [language reference](docs/LANGUAGE.md) ·
[bytecode and link protocol](docs/INTERNALS.md) · [porting to a new board](docs/PORTING.md) · [security](SECURITY.md).
