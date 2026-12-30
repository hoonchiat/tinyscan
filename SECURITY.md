# Security

TinyScan runs user scripts on microcontrollers that switch real outputs, and
its IDE talks to those boards over USB. This page says what the design
protects against, what it doesn't, what the last security review found and
fixed, and how to harden a board you deploy.

> TinyScan is not a safety controller. Emergency stops, interlocks and
> anything that protects people must be wired in hardware, independent of
> the microcontroller and its script.

## Threat model

| Who | Can | TinyScan's answer |
|---|---|---|
| A script author (by mistake or on purpose) | Upload any bytecode | The on-device **verifier** checks every image before it runs: CRC32, header, IO map against the board, every opcode, operand, type code, slot, jump and call target, and the features the program needs. A backward jump (only a `for` loop makes one) must land on an instruction in the same section, a function can only call earlier ones (no recursion, at most 8 deep), and a scan is cut off as a fault after 1,000,000 instructions, so every scan ends; the stack depth is proven at load time, and the VM uses only the depth the header asks for. Array reads and writes outside the array are ignored, so they can't reach other variables. A bad image is refused and the old one keeps running. |
| Anyone with the board's USB/serial port | Stop the program, upload another, force outputs, change variables | **Nothing by default**: the link has no password. Turn on the **write-protect input** (below) so changes need a physical switch. Reading values (INFO, STATUS, READ) is always allowed. |
| The same person, with the ROM bootloader | Flash any firmware, read the flash | ESP32: only eFuse hardening stops this. STM32/GD32: read protection stops reading the flash, but anyone can still erase the chip and flash it again (see *Deploying*). Raspberry Pi Pico, Pico 2 and YD-RP2040: **nothing stops this**, and the write-protect input doesn't help (see below). |
| A malicious or faulty device on the IDE's serial port | Send the IDE any bytes | The IDE checks frame CRC, length and reply size, and only ever shows device data as text. |
| A web page you visit | Reach the IDE or your serial ports | Web Serial only opens a port the user picks in the browser's own dialog, for the page that asked. The IDE's Content-Security-Policy stops it loading or sending anything to other sites. |
| Someone who can change the IDE files you use | Anything the IDE can do, including flashing | Get the IDE from this repository (`tinyscan-ide.html`, or a release). The SHA-256 checks catch damaged or swapped firmware files, but not a changed manifest; ESP32 Secure Boot is the real defence. |

## The write-protect input

With it on, the device refuses every command that changes something (WRITE,
COMMIT, STOP, RUN, STEP, FORCE, UNFORCE, SETVAR, RESET) with error 12,
*device is write-protected*, unless the input is at its unlock level. Wire
it to a key switch or a jumper inside the enclosure. The running program
keeps running either way. The IDE shows *write-protected* or *locked* when it
connects.

- **ESP-IDF port:** `idf.py menuconfig` → **TinyScan** → **Write-protect pin**
  (a free GPIO, default -1 = off) and **Level that unlocks** (default 0: the
  pin pulled to GND unlocks; the firmware turns on the matching pull
  resistor). Pick a pin that isn't in `board.h` and isn't a strapping pin.
- **Arduino sketch:** set `PROTECT_PIN` at the top of `tinyscan_basic.ino`;
  the pin uses `INPUT_PULLUP` and unlocks when pulled LOW.
- **STM32/GD32 port:** set `PROTECT_PIN` in `ports/stm32/board.h` (for
  example `PB(10)`); the pin gets a pull-up and unlocks when pulled to GND.
- **Your own port:** set `cfg.unlocked` to a function that returns 1 when
  changes are allowed (see [PORTING.md](docs/PORTING.md)). Zero the whole
  `ts_rt_config_t` first so unused hooks are NULL.

The firmware bundled with the IDE has it off, because the IDE has to upload
to it.

**Not on the Raspberry Pi Pico, Pico 2 or YD-RP2040.** There the
write-protect input guards the TinyScan link, but not the chip. Anyone with
the USB port can put it in BOOTSEL mode and copy any firmware onto it, or
read the whole flash out (e.g. with `picotool save`), which holds your
program and retained values:
- by holding the BOOTSEL button while plugging it in, or
- **without touching the board**: opening its serial port at 1200 baud and
  dropping DTR restarts it into BOOTSEL. The Arduino-Pico core does this so
  the Arduino IDE can upload; the TinyScan IDE's **Restart into BOOTSEL…**
  uses it too. It works whatever the write-protect input says.

So on these boards, keep the USB port inside the enclosure (*Deploying*,
step 2): that is the only protection.

## Deploying a board

For a board that leaves your desk, in rising order of effort:

1. Turn on the write-protect input.
2. Keep the USB port inside the enclosure.
3. ESP32 only, and **permanent**: each of these burns eFuses and can't be
   undone. A mistake can leave the chip unable to take new firmware. Read
   Espressif's guides first and try it on a spare board.
   - [Secure Boot v2](https://docs.espressif.com/projects/esp-idf/en/v5.3.2/esp32s3/security/secure-boot-v2.html):
     the chip only boots firmware signed with your key.
   - [Flash encryption](https://docs.espressif.com/projects/esp-idf/en/v5.3.2/esp32s3/security/flash-encryption.html)
     (release mode): the firmware and stored script can't be read out.
   - Disable the ROM download mode and USB-JTAG (part of
     the [security features guide](https://docs.espressif.com/projects/esp-idf/en/v5.3.2/esp32s3/security/security.html)).
     After this the IDE's **Flash…** button can't reach the chip any more;
     firmware updates need OTA, which TinyScan doesn't have yet.
4. Raspberry Pi Pico and YD-RP2040 (RP2040): the chip has no way to stop
   reflashing or reading out over USB; physical access to the USB port and
   the BOOTSEL button is all it takes. The RP2350 (Pico 2) has secure boot
   in its one-time-programmable memory, but TinyScan's UF2 files aren't
   signed for it: using it means building and signing your own firmware,
   and a mistake there is permanent.
5. STM32/GD32: turn on read protection (level 1), for example
   `stm32flash -j /dev/ttyUSB0` with BOOT0 at 1. The firmware and the stored
   script can't be read out any more. Anyone can still remove the protection,
   which erases the chip, so it hides your script but doesn't stop someone
   replacing it. The IDE's **Flash…** then needs *Erase the whole flash
   first*. Don't use level 2: it is permanent.

The ESP-IDF build already turns on stack canaries
(`CONFIG_COMPILER_STACK_CHECK_MODE_NORM`). It also reboots, instead of only
logging a warning, when the task watchdog sees a CPU kept busy for 5 s. The
verifier makes a never-ending script impossible, so that means a firmware
bug, and a reboot is the safe answer.

## Running the IDE safely

- Use the single-file IDE (`tinyscan-ide.html` from this repository or a release) or `node tools/serve.mjs`,
  which listens on 127.0.0.1 only. Don't put the IDE folder on a shared web server
  next to other pages: the editor's autosave and the simulator's retained
  variables live in the browser's storage for that site.
- The IDE reaches no network except the four AI APIs
  (`api.anthropic.com`, `generativelanguage.googleapis.com`,
  `api.openai.com`, `api.deepseek.com`, in its `connect-src`), and those only when you send a
  message in the **✦ AI** tab with your own key. Examples and firmware are
  inside the single file.
- OpenCode Zen's API refuses web pages, so `node tools/serve.mjs` relays
  the AI tab's OpenCode requests to `https://opencode.ai`. The relay takes
  only OpenCode's model list and three chat API paths (checked on the path
  as sent, so `..` or `%2e` can't widen it), only same-origin requests that
  carry the IDE's `x-tinyscan-relay` header (another site can't send that
  without a preflight, which the server refuses), passes on only the
  headers those APIs need (no cookies), takes at most 4 MB per request,
  follows no redirects, and logs nothing. The server still listens on
  127.0.0.1 only and refuses other `Host` names.
- An AI key is kept in memory unless you tick *remember*; then it is in the
  browser's storage, readable by anyone using that browser profile. The AI
  sees your program and can replace the editor's text (undoable), and it
  compiles and simulates, but it cannot upload or flash: that stays a
  button you press. Read what it wrote before you upload to a machine.
  Your last 50 AI prompts are kept in the browser's storage too (for
  **Recent** and ↑/↓; not prompts over 8000 characters, so a pasted file
  can't fill the storage); don't put secrets in a prompt.
- The MCP server (`tools/mcp-server.mjs`) only compiles and simulates. Over
  HTTP it listens on 127.0.0.1, refuses requests from non-local web pages
  (DNS rebinding), takes at most 1 MB per request, and can require a token
  (`--token`), which you should set before exposing it through a tunnel.
- Before flashing, the IDE checks each firmware image against the SHA-256 in
  `ide/firmware/manifest.json`. A Pico UF2 file is also checked block by
  block (UF2 marks, chip family, order, flash addresses only) before it is
  saved. STM32/GD32 images must load at the start of
  flash; they are read back and compared after writing, and only then
  started. The vendored esptool-js is checked against
  the published npm package by the test suite.

## Review, December 2026

Methods:
- A read-through of the C runtime, the link protocol, the ESP-IDF and
  Arduino ports, and the IDE.
- libFuzzer with AddressSanitizer and UndefinedBehaviorSanitizer on the
  image verifier and VM, and on the serial link: over 10 million inputs.
  CI repeats both for 60 s on every push.
- Hostile-input tests for the compiler, the link client and the dev server.
- Since then: CodeQL static analysis (`security-extended` queries) of the C
  runtime and ports, the JavaScript IDE and tools, and the CI workflows, on
  every push to `main`, on pull requests and weekly. Findings appear on the
  repository's *Security* tab under *Code scanning*. Its first run found
  four alerts. One was in the AI tools' dispatch (`aitools.js`): a tool
  name was already checked against the list, but the handler was then
  looked up on a plain object, so an inherited name such as `constructor`
  would have reached the wrong function had the list and the handlers ever
  disagreed. It now uses a `Map`, and the test suite tries such names. The
  other three were `fopen()` of a command-line argument in the host tools
  and a C test: they open the file the person running them names, so there
  is no boundary to cross, and the firmware never opens files. That rule
  (`cpp/path-injection`) is turned off in `.github/codeql/codeql-config.yml`,
  with the reason.

| # | Where | Finding | Fix |
|---|---|---|---|
| 1 | VM (C and JS) | `ton`/`tof` with a preset near 2³¹ overflowed the elapsed time. In C that is undefined behaviour; in practice, and in the simulator, the timer wrapped negative and **never switched on**. `blink` had the same problem with huge periods. Found by the fuzzer. | Elapsed time saturates at the preset. C and JS give the same result (differential test). |
| 2 | Link | No authentication: anyone with the USB port can stop the program, upload another or force outputs. | Optional write-protect input (above). The link stays open by default so the IDE works out of the box. |
| 3 | Link | A half-received frame stayed in the buffer until more bytes arrived, so the next command could be misread. | The receiver drops a partial frame after 100 ms of silence. |
| 4 | Arduino example | `ts_rt_config_t cfg;` was not zeroed, so a new optional field would have held garbage and been called. | `cfg = {}`; PORTING.md says to zero it. |
| 5 | ESP-IDF build | No stack canaries; a CPU stuck for 5 s only logged a warning. | Stack check on; the task watchdog now panics, and a panic reboots. |
| 6 | IDE compiler | Deeply nested brackets, `if`s or a very long expression overflowed the JavaScript stack. The source is autosaved, so the IDE then **failed on every start**. | Limits of 100 nesting levels and 1000 operators in a chain, with a clear error. Any stack overflow becomes a compile error. |
| 7 | IDE editor | Error tooltips escaped `<>&` but not quotes inside an HTML attribute. Not reachable with today's messages. | Quotes escaped too. |
| 8 | IDE | Damaged breakpoint data in browser storage stopped the IDE from starting. Opening a huge file froze the tab. | Breakpoints validated; files over 1 MB refused. |
| 9 | IDE | No Content-Security-Policy. | Strict CSP: only the IDE's own files (single file: pinned by hash), no inline code, no other sites. |
| 10 | IDE flasher | Firmware images were checked only by size; the manifest's paths and offsets were not checked. | SHA-256 per image; paths, offsets and hashes validated before anything is written. |
| 11 | IDE link client | A short reply was read as zeros. | Replies shorter than the command needs are refused. |
| 12 | `serve.mjs` | A request for `/%` crashed the server. Requests to any `Host` were answered, so a web page using DNS rebinding could read the IDE's files. No security headers. | Bad URLs give 400; only `localhost`/`127.0.0.1` are answered; path check after resolving; `nosniff`, `no-referrer`, `DENY` framing, GET/HEAD only. |
| 13 | CI | Third-party actions used movable tags; the job token had default permissions. | Actions pinned to commit SHAs; `permissions: contents: read`; fuzz job added. (Added later: `release.yml`, which may write, only to attach the IDE to a published release.) |
| 14 | Vendored esptool-js | — | Verified byte-identical to npm `esptool-js@0.7.1`; the hash is in its README and tested. |

Since the review, the STM32/GD32 port and its flasher were added. They use
the same runtime, which the fuzzing covers; the flasher's protocol code is
tested against a model of the bootloader, which CI checks against
`stm32flash`.

1.2 added the ESP8266, the Pico 2 and the shared flash log for retained
values. Its code review found two problems, both fixed and tested: a power
cut during a flash write could leave a spot that made every later save
fail (the log now checks the space is erased, and the power-cut test
injects such damage), and the saves the link asks for (STOP, RESET,
upload) were unlimited, so a host looping on STOP/RUN could wear out the
flash (now a budget of 8, then one per save interval). 1.3 adds the Pico
UF2 files to **Flash…** (checked as above) and the RP2040 notes on this
page.

1.1 added arrays, `for` loops and retained variables. The fuzzers cover the
new instructions, the version 3 header and the retained-value save and
restore. Retained values are stored with a CRC and the program's layout key:
a damaged record, or one from another program, is ignored and the program
starts from its initial values. Saves to flash and EEPROM are tested against
power cuts at every write. Retained values are plain data in the device's
flash, NVS or EEPROM, so anyone who can read the chip can read them; don't
retain secrets.

Known limits, by design:
- The link is not encrypted or authenticated. The write-protect input is a
  physical control, not a password.
- A locked device still answers READ, so anyone with the port can see
  variable values.
- The CRC32 in an image detects damage, not tampering.

## Fuzzing it yourself

Needs clang with libFuzzer (Debian/Ubuntu: `clang libclang-rt-dev`).

```bash
make -C tests/fuzz run SECONDS=300
```

A crash leaves a `crash-…` file in `tests/fuzz/`; re-run one input with
`./tests/fuzz/fuzz_image crash-…`.

## Reporting a problem

Please don't open a public issue for a security problem. Use **Report a
vulnerability** on the repository's *Security* tab (GitHub private
reporting). If that button isn't there, open an issue that asks for a
private contact and leave out the details.
