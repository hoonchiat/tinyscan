# Changelog

## 1.6.0

2026-12-31. The IDE's AI uses about half the tokens per request, and
Claude requests use prompt caching. The language, the image format and the
firmware are the same as in 1.5.0: programs and boards need no change.

**AI: fewer tokens**
- `get_language_reference` gives the core of the reference by default
  (half the size: everything but the detailed function reference, with
  the psychrometric and unit-conversion tables cut to their names), and
  any section in full with `topic` (`pid`, `Timers`, `Structs`, `all` …).
  `list_boards` gives the current board's pins, and one line for each other
  board; `board` asks for another. The MCP server's tools do the same.
- The model is told that `simulate` and `write_editor` compile too, to test
  several cases in one simulation, to use few steps, and not to repeat a
  program it has put in the editor.
- Requests to Claude, directly or through OpenRouter, mark the tools, the
  system prompt and the newest message for Anthropic's prompt cache.
- Measured on an air-handler request: DeepSeek sent 136,000 and 156,000
  tokens instead of 326,000 and 262,000, in 7 requests instead of 9;
  Claude Haiku through OpenRouter 97,000 instead of 267,000, 69% of them
  from the cache, at $0.011 instead of $0.037. Every program compiled.

## 1.5.0

2026-12-30. OpenRouter in the IDE's AI tab, a waiting line with a seconds
counter while the AI works, and the AI keeps its drafts out of the editor.
The language, the image format and the firmware are the same as in 1.4.0:
programs and boards need no change.

**IDE**
- The **✦ AI** tab supports **OpenRouter**: one key from openrouter.ai for
  models from many companies. **↻** lists the ones that call tools and
  answer in text (about 300); the default is `deepseek/deepseek-v4.1-flash`.
  A thinking model's reasoning (`reasoning`, `reasoning_details`, which
  carry Gemini's thought signatures and Claude's signed thinking) is sent
  back while it calls tools for one message, and dropped at the next. It
  works from `tinyscan-ide.html` opened from disk: OpenRouter accepts
  requests from web pages. Tested against the live API with DeepSeek,
  Claude and Gemini models. The IDE's security policy adds `openrouter.ai`.
- While the AI works, a line under the conversation shows a spinner and a
  seconds counter (*Waiting for DeepSeek · deepseek-flash… 12 s*), with the
  step and the total time once it has called tools, so a slow answer is
  not mistaken for a frozen page.
- The AI is told to keep its drafts and test programs out of the editor:
  it checks them with `compile` and `simulate` and writes only the
  finished program, once, at the end. In a test, a model had left a
  10-line probe in the editor over the program it was asked for.


## 1.4.0

2026-12-30. DeepSeek in the IDE's AI tab. The language, the image format
and the firmware are the same as in 1.3.0: programs and boards need no
change.

**IDE**
- The **✦ AI** tab supports **DeepSeek**: `deepseek-flash` (the default)
  and `deepseek-v4-pro`, with your own key from platform.deepseek.com.
  **↻** lists the models your key can use, and a refused model is replaced
  as for the other providers. DeepSeek's models think first: while one
  calls tools to answer a message, its reasoning is sent back with each
  turn, and dropped once the message is answered, as DeepSeek's API asks.
  Tested against the live API. The IDE's security policy adds
  `api.deepseek.com`.

## 1.3.0

2026-12-23. An I/O expander for the ESP32-C6, ESP32-S3 and RP2040/RP2350
boards, four HVAC examples with their guide and interface-board hardware,
Flash… for the Raspberry Pi Pico and Pico 2, the YD-RP2040 board, and
CodeQL scanning. The language and the image format are the same as in
1.2: programs need no change. Install the new firmware (**Flash…**) on
the ESP32-C6, ESP32-S3 and RP2040/RP2350 boards to use the expander.

**Boards**
- I/O expander: an MCP23017 (8 digital inputs, 8 digital outputs) and an
  ADS1115 (4 analog inputs, 16 bits) on I2C. The ESP32-C6, ESP32-S3,
  Pico, Pico 2 and YD-RP2040 firmware look for both chips at start-up
  and, when they find them, add 8 DI, 8 DO and 4 AI slots after their own,
  named `XI0`…`XI7`, `XO0`…`XO7` and `XA0`…`XA3` (I2C on GPIO15/GPIO9 on
  the C6, GPIO8/GPIO9 on the S3, GP0/GP1 on the RP2040 boards). Without
  them, nothing changes. A chip that stops answering reads as failed and
  is set up again when it answers. New board profiles "… + I/O expander";
  on Connect the IDE picks the right one from the slot counts. The driver
  (`runtime/src/ts_xio.c`) is portable and tested against simulated chips
  with bus faults, power resets and a stuck converter; the Arduino sketch
  is tested with it on the host. See [IO_MAP.md](docs/IO_MAP.md#io-expander).

**Examples**
- Four optimised HVAC examples: `ahu_opt` (VAV air handler with static
  pressure and supply air trim & respond, demand-controlled ventilation and
  economizer), `rtu` (rooftop unit: DX and gas stages, economizer first,
  lockouts, two-speed fan, dehumidification, lead/lag by run hours), `fcu`
  (four-pipe fan coil with occupied, standby, unoccupied and window modes)
  and `chiller2` (two chillers: chilled water reset, load-based staging,
  lead by run hours, fault standby, condenser water reset, pump sequencing).
  The tests run each through scenarios, check safety rules on every scan
  (no heating with cooling, no stage without its fan, no chiller without its
  pumps), and compare the C and JS VMs on them with power cuts.
- The four follow ASHRAE Guideline 36, 90.1 and 62.1, ISO 52120-1 and
  Singapore's SS 553 / SS 554, NEA and BCA guidance where a controller
  can: each starts with its sequence of operation, comments every input and
  output with its signal, range and units, and keeps the site settings in
  one block with metric and imperial values (`IMPERIAL`). Inputs are
  4–20 mA with wire-break detection and a fallback per sensor; safety
  contacts are normally closed; alarms are critical or maintenance. The
  rooftop unit and fan coil keep a 2.8 K (5 °F) dead band; the rooftop unit
  has optimum start; the chiller plant outputs its load and keeps an idle
  cooling tower circulating.
- `tools/hvac-units.mjs` converts one of them between metric and imperial
  settings, or checks that the two values of every setting agree. The tests
  run every scenario in both unit systems.
- New [HVAC examples guide](docs/HVAC_EXAMPLES.md): how each example works,
  its sequence of operation and I/O, simulator walk-throughs, the automated
  tests, commissioning, site customization, and a standards checklist that
  says what is and isn't covered (no GMP validation, no certification).
- Hardware for the examples on the ESP32-C6, ESP32-S3, Raspberry Pi Pico
  and Pico 2 (guide section 11): a board matrix (the Pico runs all four,
  the ESP32 boards run `ahu_opt` and `fcu`), the I/O allocation of each
  example on each board, twelve schematic sheets of an I/O interface board
  (24 V power, optocoupled contact inputs, relay outputs, current-limited
  4–20 mA inputs, 0–10 V outputs, board connections, field wiring), a bill
  of materials per example and board, and CE, FCC and UL design
  considerations. `tools/hvac-boards.mjs` makes the program for a board
  (`node tools/hvac-boards.mjs fcu pico`); the tests compile and run every
  variant on its board. `tools/gen-hvac-schematics.mjs` draws the sheets.
- With the I/O expander every example runs in full on every one of these
  boards: board variants `esp32c6x`, `esp32s3x` and `picox`, the
  expander's schematic (sheet 13), and its parts in the bills of materials.
- The examples' analog inputs have a `RAW_FULL` constant (the count at
  20 mA), so a shunt that doesn't reach the ADC's full scale is supported.

**Security**
- CodeQL static analysis (GitHub code scanning, `security-extended`
  queries) of the C runtime and ports, the IDE and tools, and the CI
  workflows: on every push to `main`, on pull requests and weekly. Results
  are on the repository's *Security* tab. The action is pinned to a commit
  like the others. Its first run's four alerts are dealt with: the AI
  tools look a tool up in a `Map`, so no name can reach an inherited
  method such as `constructor`; the three `fopen()` alerts in the host
  tools and a C test are not reachable by an attacker, so that rule is
  turned off, with the reason in the config.
- SECURITY.md covers the Raspberry Pi Pico, Pico 2 and YD-RP2040: anyone
  with their USB port can reflash them or read their flash out, even with
  the write-protect input on (BOOTSEL button, or the core's 1200-baud reset
  with no button at all), so on these boards the USB port must stay inside
  the enclosure. Also: the RP2350's secure boot, the UF2 checks, and the
  1.2 code review's findings.

**IDE**
- **Flash…** installs TinyScan on a **Raspberry Pi Pico** (RP2040) or
  **Pico 2** (RP2350, Arm cores) with no Arduino IDE: it saves the firmware
  as a UF2 file (`tinyscan-pico.uf2`, `tinyscan-pico2.uf2`) for the board's
  USB drive in BOOTSEL mode. In Chrome and Edge it asks where to save it, so
  it can go straight onto the drive (the window reopens there next time);
  other browsers download it, to drag onto the drive. A page can't find the
  drive by itself. The IDE checks the file first (SHA-256 from
  the manifest, and every UF2 block: marks, chip family, order, flash
  addresses), can restart a Pico that already runs TinyScan into BOOTSEL
  (**Restart into BOOTSEL…**, Chrome or Edge; the core's 1200-baud reset), and connects when the board
  comes back. Saving the file works in any browser.
- **VCC-GND YD-RP2040** board (Pico-compatible, USB-C): a new board profile
  and its own UF2 in **Flash…**. The Pico's pins, plus its USR key as `DI8`
  (`KEY`), its blue LED as `DO7` (`LED`) and its WS2812 RGB LED as
  `AO4`–`AO6` (`LED_R`, `LED_G`, `LED_B`), as on the ESP32-S3/C6 boards.
  New example **yd_rgb**. The sketch drives the WS2812 with the RP2040's
  PIO, so the timing stays exact while interrupts run; a test simulates
  the PIO program cycle by cycle and checks the waveform. Other RP2040 and
  RP2350 boards with a WS2812 can use it: define `RGB_PIN` in the sketch.
- The firmware is the Arduino sketch with its default pins, built by
  `tools/build-firmware.mjs rp2040 ydrp2040 rp2350` with arduino-cli and the
  arduino-pico core 6.5.0; CI rebuilds it and warns if the bundled files
  differ. The single-file IDE grows by about 500 KB.

## 1.2.1

2026-12-23. A fix for the AI tab's model list. Nothing else changed: the
firmware, the language and the image format are the same as in 1.2.0, so
boards need no update; only the IDE does.

**IDE**
- AI tab: after **↻**, the models your key can use are in a real drop-down
  next to the model box. The box's suggestion list only offered the names
  that matched what it already held, so in practice just the current model.
- The list has only the models that can do the IDE's work, writing code and
  calling its tools: not speech, image or embedding models, not models with
  no tool calling in the API the IDE uses (`chatgpt-*`, `*-chat-latest`,
  OpenAI's `-pro`, `-codex` and `-deep-research` models, `o1-mini`), and
  not old ones (Gemini before 2.5, GPT-3.5 and GPT-4, Claude 3). A model
  that is refused is replaced from this same list.

## 1.2.0

2026-12-22. More boards (ESP8266, Raspberry Pi Pico 2, classic ESP32 from
the IDE), the ESP32's DAC outputs, much less flash wear for retained
values, a fix for retained values on the Pico, light and dark themes, and
a wiring guide with a schematic for every board. The language and the
image format are unchanged: 1.1 programs and firmware work as before.

**Upgrading from 1.1**
- **ESP32 (classic) wiring:** `DI3` moved from GPIO26 to GPIO32 (GPIO26 is
  now the second DAC output). Move that wire when you flash 1.2 firmware.
- **Raspberry Pi Pico:** reflash the sketch to get retained values that
  survive a power cut (1.1 never kept them, see below). Programs are
  limited to 4094 bytes there.
- **STM32/GD32 and Arduino Uno:** changed retained values are saved within
  5 minutes (was 10).

**IDE**
- Light and dark themes: the **◐ Auto** button in the top bar cycles
  Auto (follows the system setting), Dark and Light. The editor, panels,
  trace plot and dialogs all follow it.
- Text size: **A−** and **A+** scale all the IDE's text, the editor
  included, from 80 % to 200 %.
- Both are remembered in the browser (localStorage) across reloads and
  restarts, and applied before the page is drawn, so it opens in the chosen
  theme and size with no flash of the default.
- **Flash…** also installs TinyScan on a classic ESP32 (e.g. DevKitC,
  through its USB-serial chip), as it does for the ESP32-S3 and ESP32-C6:
  the IDE detects the chip and picks the images.
- New board profiles: **ESP8266 (D1 mini)** (with `BOOT` and `LED`) and
  **RP2350 Pico 2**; the **ESP32 (IDF port)** profile has `DAC0`, `DAC1`.

**Boards**
- **ESP8266** in the Arduino sketch (Wemos D1 mini, NodeMCU): 3 DI (D1, D2,
  D3 = FLASH button), 4 DO (D5, D6, D7, D4 = the blue LED, active-low and
  inverted so `true` lights it), AI0 = A0, AO0 = D8, with the boot-strap
  pins kept safe. New `DO_INVERT` mask in the sketch for active-low outputs.
- **Raspberry Pi Pico 2 (RP2350)** in the Arduino sketch, on its Arm or
  RISC-V cores: the same pins as the Pico.
- **DAC outputs on the classic ESP32** (IDF port): `AO2` = GPIO25 and
  `AO3` = GPIO26, its two 8-bit DACs, named `DAC0` and `DAC1`: true
  0–3.3 V outputs with no PWM and no filter. No other supported chip has a
  DAC to use: the ESP8266, ESP32-S3/C3/C6, RP2040/RP2350, STM32F103 and AVR
  have none, and the GD32F303's (PA4, PA5) are its `AI2`, `AI3`.
- CI builds the sketch with the real ESP8266 and RP2040/RP2350 cores
  (Pico, Pico 2 Arm and RISC-V) and fails on any warning in TinyScan's files.

**Fixes**
- **Raspberry Pi Pico: retained values were never kept.** The sketch asked
  for more emulated EEPROM than the core's single 4 KB sector, and the core
  silently drops reads and writes past it, so retained variables always
  started from their initial values after a power cut (a program of exactly
  4096 bytes could not be stored either). The program now fits the sector,
  and retained values have a flash log of their own (below).
- ESP32 boards: `pwm_freq` below about 77 Hz did nothing, because a 10-bit
  LEDC timer can't divide its 80 MHz clock that far. A PWM slot now switches
  to 14-bit duty under 100 Hz, which reaches down to about 5 Hz, so
  `pwm_freq(servo, 50)` drives a hobby servo.
- The sketch no longer wraps its functions in an `extern "C"` block, which
  made the Arduino builder's generated prototypes fail to compile.

**Retained values: less flash wear**
- *Several banks:* on the ESP8266, Pico and Pico 2, retained values are kept
  in a log spread over 8 flash sectors of their own (32 KB below the core's
  file system), instead of rewriting the EEPROM sector on every save. A
  sector is erased only when the log moves on to it: once per 120 saves
  with 64 cells, once per 1024 with 4. The log
  (`runtime/src/ts_retain_log.h`, power-cut safe) is shared with the
  STM32/GD32 port; the on-flash format is unchanged, so values saved by 1.1
  STM32 firmware are kept.
- *Delayed saving:* changed values are saved only after they have stayed
  the same for a few seconds (`retain_settle`), so a setpoint being turned
  is saved once, at its final value, and never twice within the interval
  (`retain_ms`). Values that never settle are saved every 4 × the interval
  (`retain_wait`). Intervals: 1 min on ESP32, ESP8266 and Pico; 5 min (was
  10) on STM32/GD32 and Uno, so a changed setpoint is lost less often while
  a run-time counter wears the flash half as fast.
- The user guide's wear table covers every board.

**Hardening**
- The saves the host asks for (STOP, RESET, upload) were immediate and
  unlimited, so a tool or script looping on STOP/RUN could write the flash
  on every command and wear out the STM32's retain pages in weeks. They now
  have a budget of 8 in a row, then one per save interval; the rest wait for
  the normal schedule. Ordinary debugging is unaffected, and a save of
  unchanged values costs nothing.
- The flash log checks that the space for a new record is really erased
  before writing it: after a power cut during a page write or an erase,
  the next save failed (and that change was lost); now it moves on to the
  next bank. The power-cut test injects such damage.
- Sketch on RP2040/RP2350 under FreeRTOS: flash writes no longer turn off
  interrupts, as in the core's own EEPROM library.
- New host tests: the delayed-save schedule and the STOP/RUN budget with a
  fake clock, and the sketch's flash log on a simulated ESP8266 flash with
  power cuts.

**Firmware in the IDE**
- All bundled firmware (ESP32, ESP32-S3, ESP32-C6, STM32F103, GD32F303) is
  built from this release. The QEMU flash test flashes the IDE's own
  ESP32 images, boots them and runs a program.

**Documentation**
- LANGUAGE.md has a new **Function reference**: every built-in function,
  the math library and every library block, generator, psychrometric,
  plant and conversion function, with its exact behaviour (rounding,
  limits, start-up, edge cases, scan-by-scan results) and a complete example
  program. The tests compile and run every example and check that no
  function is left out.
- New **[WIRING.md](docs/WIRING.md)**: a schematic for each board (Arduino
  Uno, Pico and Pico 2, ESP8266, ESP32, ESP32-S3, ESP32-C3, ESP32-C6,
  STM32F103/GD32F303) with
  its real pins: 24 V power supply and buck converters, a button, a 24 V
  sensor through an optocoupler, a 0–10 V input, a relay driver, a 0–10 V
  output (RC filter and op-amp) and a servo, plus a 4–20 mA input. Each
  circuit is explained with its part values for 5 V and 3.3 V boards, and
  each board's pitfalls (strapping pins, 5 V tolerance, the Blue Pill's
  PC13). Generated from the board profiles by `tools/gen-wiring.mjs`; the
  tests and CI check it is current.
- INSTALL, USER_GUIDE, IO_MAP, PORTING and the port READMEs cover the new
  boards, the DAC outputs and the retained-value schedule.

## 1.1.0

2026-12-22. Arrays, `for` loops, retained values and structs; an HVAC
library with signal generators; an AI assistant in the IDE and an MCP
server. Programs that use none of the new language features still compile
to version 2 images and run on 1.0 firmware.

**Language**
- Arrays: `var t : int[8]`, of any value type, with initial values
  (`= [1, 2, 3]`). Any integer expression can be the index; outside the
  array a read gives 0 and a write does nothing.
- `for i = a to b [step s] … end` with constant bounds, so every scan still
  ends and the compiler still knows the worst-case scan length.
- `retain var`: values that survive a power cut and a reset, saved to
  flash, NVS or EEPROM. **Cold** reset sets them back to their initial
  values. Saved values are only restored into the same layout of retained
  variables.
- Structs: `struct Zone … end` with typed fields, defaults, array fields
  and nested structs; `zones[i].hist[j]` for any mix of fields and
  indexes; whole-struct copies, parameters, results and locals; `inout`
  parameters that copy their value back to the caller's variable. Compiler
  only: no firmware change, and programs without structs compile to the
  same bytes as before.
- New warnings: a `for` loop that never runs, and `rise`/`fall`/timers
  inside a `for` loop.
- Functions that never run at the same time share the memory of their
  parameters and locals (13 % fewer variable slots on average in programs
  with functions). The watch list shows a function's values only while it
  runs.

**HVAC library**
- Signal generators and random numbers: `pulse(en, on, off)` (a
  multivibrator with separate on and off times), `saw`, `triangle` and
  `sinewave` test waves, `random(lo, hi)` and `randomf(lo, hi)`. Each call
  has its own timing or sequence; no timer needed. `pulse` and `random`
  are integer only.
- New example `holiday`: lights that switch at random times while you are
  away, a heartbeat LED and a door alarm.
- Control blocks with their own memory per call: `pid`, `hyst`, `ramp`,
  `lag`, `minrun` (anti-short-cycle), `stage` (sequencer), `trim_respond`
  (ASHRAE Guideline 36) and `econ` (economizer enable).
- Psychrometrics from ASHRAE Fundamentals (Hyland-Wexler), in SI and, with
  an `_ip` suffix, I-P units: `psat`, `dewpoint`, `wetbulb`, `humratio`,
  `enthalpy`, `specvol`, `rh_dp`, `rh_wb`, `rh_w`. Checked against
  PsychroLib.
- Functions: `reset_sched`, `oa_fraction`, `seq_on` (lead/lag), `chw_kw`,
  `chw_tons`, `air_kw`, `air_btuh`.
- Unit conversions in both directions: temperature and temperature
  difference, pressure (Pa, inWC, kPa, psi, bar, ftWC, inHg), air and water
  flow (L/s, m³/h, cfm, gpm), air velocity, power (kW, tons, Btu/h, hp),
  energy, humidity ratio, enthalpy and specific volume.
- Written in TinyScan and compiled in only when used: no firmware change,
  runs on any 1.1 firmware with float and math. A program's own names win,
  so older programs still compile.
- New examples `ahu` (air handler) and `chiller` (chiller plant), checked
  against the C VM through power cuts.
- Small: all calls of a block share one function and its memory is an
  array element per call, all blocks share one clock, and a program only
  gets the psychrometric formulas of the units it uses. The `ahu` example
  went from 110 to 62 variable slots (480 to 288 bytes of RAM) and 1444 to
  1302 bytes, `chiller` from 111 to 61 slots and 1508 to 1093 bytes; a
  further `pid` costs 3 slots instead of 17, `wetbulb` 601 bytes instead of
  1012.
- Hardened: a NaN input (failed sensor) no longer sticks in `pid`, `lag`,
  `ramp` or `trim_respond`; `lag` with a long time constant can't overflow;
  `trim_respond` accepts its limits either way round; `seq_on` with a huge
  lead count. Warning for a block in a `func` called from several places
  (one memory for all of them).

**Runtime**
- Image version 3 (programs using the new features) and instructions JBACK,
  LDX/STX/LDX2/STX2. Programs that don't use them still compile to version 2
  and run on 1.0 firmware.
- New port hooks `ts_hal_retain_load`/`ts_hal_retain_save`,
  `TS_RETAIN_MAX` (64 cells, 16 on AVR), `cfg.retain_ms`, error 14. INFO
  reports the retained cells; RESET takes an optional *cold* byte.
- The VM limits its stack to the depth the image asks for, so a damaged
  header faults the same way on every device and in the simulator.
- About 0.6 KB more flash on Cortex-M, 1.5 KB on AVR.

**AI tools**
- `tools/mcp-server.mjs`: an MCP server (stdio, or HTTP with a token) with
  tools to read the language reference, examples and boards, and to
  compile, simulate and disassemble programs, for Claude Code, Claude
  Desktop, Gemini CLI, ChatGPT and other MCP apps ([AI.md](docs/AI.md)).

**Ports**
- STM32F103/GD32F303: retained values in a power-safe log in 4/8 KB of flash
  before the program store, saved every 10 minutes. The F103's code area is
  now 55 KB.
- ESP-IDF: retained values in NVS, saved every minute.
- Arduino sketch: a ring of EEPROM slots after the program (7 on an Uno),
  saved every 10 minutes.

**IDE**
- Autocomplete in the editor: declared names, built-in functions with their
  arguments, types, the board's IO slots after `@`, and snippets (`if`,
  `for`, `switch`, `func` …). It opens as you type or with Ctrl+Space.
- The bar between the editor and the bottom tabs can be dragged (or moved
  with the arrow keys); the size is remembered.
- **✦ AI** tab: Claude, Gemini or ChatGPT write and fix programs with your
  own API key. The model reads the language reference and examples,
  compiles, simulates and can replace the editor's program (undoable); it
  cannot upload. The IDE's network access is limited to those three APIs.
  When a provider refuses a model (retired, or not for your key), the IDE
  moves to the model the error suggests, or a current one from your key's
  list, and asks again. A busy provider (429, 5xx) is asked again after 2
  and 6 s; a request ends after 2 minutes.
  Prompts can be used again: ↑/↓ in the input box, a **Recent** list (last
  50, kept in the browser), and **Edit** / **Resend** on each sent message,
  which take the conversation back to that point. A failed message goes
  back into the box.
- **⟲ Cold** button; the watch list opens arrays into their elements and
  structs into their fields (`zones[2].temp`); the simulator keeps retained
  values in the browser.
- Structs in the editor: hovering shows a struct's fields and values,
  autocomplete offers field names after `.` and struct names after `:`,
  and the AI tools report struct layouts. Hovering a name inside a `func`
  shows that function's variable, not another's with the same name.
- An assignment of a constant of the wrong type names the variable
  (`assignment to bool 'x' needs a bool, got an integer constant`).
- The IDE tells you when a board's firmware is too old for a program.
- New example `pump`: an hour meter and start counter that survive power
  cuts, and a moving average over an array.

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
