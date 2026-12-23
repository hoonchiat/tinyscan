# TinyScan

A small, non-object-oriented scripting language for microcontrollers, plus a
browser IDE to write, simulate, debug and download programs.

**Version 1.3.0-dev** (in development; latest release: 1.2.1) · [what's in it](CHANGELOG.md)

Programs work like a PLC **scan cycle**. You choose a fixed interval
(`cycle 50ms`), and every interval the device:

1. reads every **input** pin into its mapped variable,
2. runs your `loop ... end` block once, top to bottom,
3. writes every **output** variable to its pin.

The language has `bool`, 32- and 64-bit signed and unsigned integers,
`float` and `double`, arrays, functions, `if`/`switch`, bounded `for`
loops, PLC timers and edge detection, retained variables that survive a
power cut, and a math library. IO uses standard slot names (`DI0`, `AI0`,
`PWM0` …) that every board maps to its own pins, so a program runs
unchanged on any board: see the [IO map](docs/IO_MAP.md), and [Wiring](docs/WIRING.md)
for how to connect power, inputs, relays, 0–10 V signals and servos to each board.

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
| Runtime (device) | `runtime/src` | C99 bytecode VM + scan scheduler + serial link. No heap, no recursion. 64-bit, float, double and math support can each be left out of a build. Also an Arduino library (`runtime/`). |
| Compiler | `ide/js/compiler.js` | Source → bytecode image, in the browser (and in Node for the CLI). Comes with an HVAC library (`ide/js/hvac.js`): PID, staging, lead/lag, anti-short-cycle, reset schedules, trim & respond, economizer, psychrometrics, pulse and wave generators, random numbers. |
| Simulator | `ide/js/vm.js` | The same VM in JavaScript, step by step. A test checks it gives exactly the same results as the C VM. |
| IDE | `ide/` | Editor with syntax highlighting, autocomplete, undo/redo and live errors, simulated IO panel, watch/force (all value types), breakpoints (also in functions), trace plot, bytecode view, Web Serial upload and live debugging, firmware flashing for ESP32, ESP32-S3/C6 and STM32F103/GD32F303, and an AI assistant (Claude, Gemini or ChatGPT, with your own key). Plain static files, no build step. |
| AI tools | `tools/mcp-server.mjs` | An MCP server that lets Claude Code, Claude Desktop, Gemini CLI, ChatGPT and other AI apps read the language reference and compile and simulate TinyScan programs. See [AI.md](docs/AI.md). |
| ESP32 port | `ports/esp-idf` | Native ESP-IDF 5.x app for ESP32 / S3 / C3 / C6: GPIO, ADC, analog out (and the ESP32's DAC) and PWM with per-channel frequency, program kept in NVS, link over UART or built-in USB. |
| STM32 / GD32 port | `ports/stm32` | Bare-metal firmware for STM32F103 ("Blue Pill") and GD32F303, register-level C with no vendor library: GPIO, ADC, analog out and PWM on timers, program kept in flash, link over USART1. Tested in QEMU in CI. |
| Host tools | `host/`, `tools/` | `tsrun` (run an image on the PC), `tsdev` (a fake device on stdin/stdout), `tsc` (CLI compiler). |

## Quick start

```bash
node tools/serve.mjs            # then open http://localhost:8080/
```

Or use the IDE as one self-contained HTML file (scripts, examples and
firmware inside) that opens from disk with a double-click:
[tinyscan-ide.html](tinyscan-ide.html) (on GitHub: **Download raw file**,
then open the saved file). It is also attached to each
[release](https://github.com/hoonchiat/tinyscan/releases). To build it:

```bash
node tools/build-single.mjs     # writes dist/tinyscan-ide.html
```

Use Chrome or Edge to upload to a board (the Web Serial API needs `https://`
or `http://localhost`). The simulator works in any modern browser.

For ESP32, ESP32-S3 and ESP32-C6 boards, click **Flash…** in the IDE: it carries
prebuilt firmware (`ide/firmware/`) and installs it over USB with Espressif's
esptool-js. For the ESP32-C3, build and flash the ESP-IDF port: see
[ports/esp-idf](ports/esp-idf/README.md). **Flash…** also installs the
STM32F103 and GD32F303 firmware, through the chip's serial bootloader and a
USB-serial adapter: see [ports/stm32](ports/stm32/README.md). For a
Raspberry Pi Pico or Pico 2 it saves the firmware as a UF2 file to drag onto
the board's USB drive (BOOTSEL mode).

For Arduino-compatible boards (Uno, Nano, Mega, ESP8266, Raspberry Pi Pico and Pico 2 …),
flash `runtime/examples/tinyscan_basic/tinyscan_basic.ino`
once (copy the `runtime` folder into your Arduino `libraries` folder as
`TinyScan`; the pin tables in the sketch are ready for the Uno, Pico, Pico 2 and
ESP8266 D1 mini, edit them for other boards). Then in the IDE choose
**Device → Connect → Upload**. The program is stored in EEPROM and runs again
after power-up.

Command line:

```bash
node tools/tsc.mjs ide/examples/heater.tsn -l     # compile + list bytecode
make -C host && ./host/tsrun ide/examples/heater.tsb -n 20
npm test                                          # build host tools + all tests
```

## Size

VM + runtime + serial link, `-Os`, with what it pulls from libgcc/libm:

| | Cortex-M4F (e.g. GD32F303) | ATmega328P (Arduino Uno) |
|---|---|---|
| all types and math | 42.8 KB flash | 19.9 KB flash (no `double`) |
| without `double` | 22.4 KB | – |
| 32-bit ints only | 6.9 KB | 11.1 KB |
| RAM | the buffers you give it + under 1 KB, e.g. 13 KB for 8 KB of program and 1024 variables | ~0.9 KB with a 384 B program buffer, 48 variables, stack of 16 |

Leave out what you don't need with the `TS_CFG_*` build options: see
[porting](docs/PORTING.md#build-options-and-size).

A program uses 4 bytes of RAM per variable (timers use 2 slots, each
`rise`/`fall` call uses 1) plus 4 bytes per stack level. The compiler shows
these numbers as you type. The example programs compile to 44–490 bytes;
the HVAC ones to 1.1–2.6 KB with 60–155 variables (`ahu`, `chiller`, and
the optimised `ahu_opt`, `rtu`, `fcu` and `chiller2`, explained in the
[HVAC examples guide](docs/HVAC_EXAMPLES.md)), which fits every board but an
Arduino Uno.

## Design choices

- **Every scan finishes.** The language has no `while` and no recursion; a
  `for` loop runs a number of passes fixed when it compiles. The device's
  verifier accepts calls to earlier functions only, and caps each scan at
  1,000,000 instructions. A runaway loop can't happen.
- **Untrusted bytecode is checked before it runs**: CRC, sizes, opcodes,
  operands, variable indexes, jump and call targets, and the stack depth. At
  run time the VM still counts instructions and call depth. A fault drives
  every output to 0/false.
- **Same VM everywhere.** The simulator is a line-for-line port of the C VM,
  and the test suite compares them bit for bit on 900 random programs
  (including floats, 64-bit values, functions, `switch`, arrays, `for` loops
  and retained variables through power cycles).
- **No surprises in arithmetic.** Integers wrap on overflow and `x / 0` is 0.
  Types only mix where nothing is lost; elsewhere you write `int(x)`,
  `float(x)` … Float to int saturates instead of being undefined.
- **Security.** The link has no password; an optional write-protect input
  makes changes need a physical switch. See [SECURITY.md](SECURITY.md) for
  the threat model, the last review and how to harden a deployed board.

**New here?** Start with the [installation guide](docs/INSTALL.md), then the
[user guide](docs/USER_GUIDE.md).

Further reading: [changelog](CHANGELOG.md) · [language reference](docs/LANGUAGE.md) ·
[IO map](docs/IO_MAP.md) · [wiring](docs/WIRING.md) · [HVAC examples](docs/HVAC_EXAMPLES.md) · [bytecode and link protocol](docs/INTERNALS.md) · [porting to a new board](docs/PORTING.md) · [security](SECURITY.md).
