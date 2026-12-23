# TinyScan installation guide

For TinyScan 1.3.0-dev.

Step by step: get the IDE running on your computer, then put the TinyScan
firmware on a board so you can upload programs to it.

Contents

1. [What you need](#1-what-you-need)
2. [Start the IDE](#2-start-the-ide)
3. [Try the simulator](#3-try-the-simulator)
4. [Prepare a board: choose a path](#4-prepare-a-board-choose-a-path) (ESP32, ESP32-S3, ESP32-C6: [flash from the IDE](#esp32-esp32-s3-or-esp32-c6-flash-from-the-ide))
5. [Path A: Arduino boards (Uno, Nano, Mega, ESP8266, ESP32, Pico, Pico 2 …)](#5-path-a-arduino-boards)
6. [Path B: ESP32 / ESP32-S3 / ESP32-C3 / ESP32-C6 with ESP-IDF](#6-path-b-esp32-with-esp-idf)
7. [Connect the IDE to the board and upload](#7-connect-the-ide-to-the-board-and-upload)
8. [Wiring the IO](#8-wiring-the-io)
9. [Troubleshooting](#9-troubleshooting)
10. [Updating](#10-updating)
11. [Optional: command-line tools and tests](#11-optional-command-line-tools-and-tests)

---

## 1. What you need

| Needed for | What |
|---|---|
| The IDE | **Node.js 18 or newer** ([nodejs.org](https://nodejs.org)), or Python 3, to serve the IDE files locally |
| | **Google Chrome or Microsoft Edge** (desktop). Uploading uses the Web Serial API, which Firefox and Safari don't have. The simulator works in any modern browser. |
| | **Git** to download the code, or download a ZIP from GitHub |
| A board | A USB cable that carries data (some cables only charge) |
| | **ESP32, ESP32-S3, ESP32-C6:** nothing more, the IDE installs the firmware |
| | **STM32F103 / GD32F303:** a 3.3 V USB-serial adapter; the IDE installs the firmware through it |
| | **Path A:** the [Arduino IDE 2](https://www.arduino.cc/en/software) |
| | **Path B:** [ESP-IDF 5.x](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/get-started/index.html) (tested with v5.3) |

## 2. Start the IDE

### Easiest: the single-file IDE

`tinyscan-ide.html` is the whole IDE in one file, with the examples and the
firmware for ESP32, ESP32-S3, ESP32-C6, STM32F103, GD32F303, Raspberry Pi Pico and Pico 2 inside. Save it anywhere and double-click it: it opens in
your browser from disk, with no server, no install and no internet (only
the optional AI assistant goes online, to the provider you choose). For
uploading and flashing, open it in **Chrome or Edge** (if another browser is
your default: right-click → *Open with*).

Get it in any of these ways:

- From the repository: open
  [tinyscan-ide.html](https://github.com/hoonchiat/tinyscan/blob/main/tinyscan-ide.html)
  on GitHub and click the **Download raw file** button (↓ at the top right of
  the file view). Save it, then double-click the saved file. (Opening the
  *Raw* link in the browser shows the source text instead of the IDE.)
- From a release: the [Releases](https://github.com/hoonchiat/tinyscan/releases)
  page has `tinyscan-ide.html` as an asset of each release.
- Build it from the code (needs Node.js): `node tools/build-single.mjs`
  writes `dist/tinyscan-ide.html`. Add `--no-firmware` for a smaller file
  (about 700 KB instead of 2.5 MB) without **Flash…** support.

The copy in the repository is rebuilt with each change to the IDE; it is the
same as `dist/tinyscan-ide.html` built from that commit.

Your program is kept in the browser between visits, as with the served IDE.
To change the IDE itself, work on the files in `ide/` with the server below,
then build the single file again.

### From the source, with a local server

**Step 1. Download TinyScan.**

```bash
git clone https://github.com/hoonchiat/tinyscan.git
```

```bash
cd tinyscan
```

(Without Git: on the GitHub page choose **Code → Download ZIP**, unzip it,
and open a terminal in the unzipped folder.)

**Step 2. Start the local web server.**

```bash
node tools/serve.mjs
```

It prints `TinyScan IDE: http://localhost:8080/`. To use another port, run
`node tools/serve.mjs 9000`.

No Node.js? Python works too:

```bash
python3 -m http.server 8080 --directory ide
```

**Step 3. Open the IDE.** In Chrome or Edge, go to
**http://localhost:8080/**.

Keep the terminal open while you use the IDE; press Ctrl+C to stop the
server.

> Why a server? Browsers won't load the IDE's separate module files from a
> `file://` page, so opening `ide/index.html` by double-clicking won't work.
> The single-file IDE above has no separate files, so it doesn't need one.

## 3. Try the simulator

No board needed:

1. The IDE opens with the **heater** example. Other examples are in the
   **Examples…** list.
2. In the **IO** panel on the right, move the **temp** slider down to about
   150.
3. Press **▶ Run**. After the 30 s minimum off-time, the **relay** LED lights.
   Set the speed box to **×20** to skip the wait.
4. Click the line number next to `enabled = not enabled` to set a breakpoint,
   then click **modeBtn**'s switch. The simulator stops on that line.

The [user guide](USER_GUIDE.md) explains the language and every IDE feature.

## 4. Prepare a board: choose a path

A board needs the TinyScan **firmware** once. After that, all your programs
are uploaded from the IDE, with no more compiling or flashing.

| Your board | Use |
|---|---|
| Arduino Uno, Nano, Mega, Leonardo | Path A |
| ESP32 (classic, e.g. DevKitC), ESP32-S3, ESP32-C6 | [Flash from the IDE](#esp32-esp32-s3-or-esp32-c6-flash-from-the-ide) (easiest, no tools), or Path B |
| ESP32-C3 | Path B (recommended), or Path A with the ESP32 Arduino core |
| Raspberry Pi Pico (RP2040), Pico 2 (RP2350), VCC-GND YD-RP2040 | [A file from the IDE](#raspberry-pi-pico-or-pico-2-a-file-from-the-ide) (easiest, no tools), or Path A to change pins |
| ESP8266 (Wemos D1 mini, NodeMCU), SAMD and other Arduino-compatible boards | Path A |
| STM32F103 ("Blue Pill"), GD32F303 and their clones | [The bare-metal port](#stm32f103-or-gd32f303-the-bare-metal-port) |
| Something else | Port the runtime yourself: see [PORTING.md](PORTING.md) |

### ESP32, ESP32-S3 or ESP32-C6: flash from the IDE

The IDE carries ready-made TinyScan firmware for these three chips and
installs it over USB. No compiler or Espressif tools are needed.

1. Start the IDE ([section 2](#2-start-the-ide)) and open it in **Chrome or
   Edge**.
2. Plug the board in with a data USB cable. Either USB port works: the one
   marked *USB* (the chip's own port) or the one marked *UART* / *COM*. A
   classic ESP32 board has only the second, through a CP210x or CH340
   USB-serial chip: on Windows it may need that chip's driver.
3. Click **Flash…** at the right of the toolbar, then **Flash**, and pick the
   board's port in the browser's list.
4. The IDE detects the chip, writes the firmware (about 30 s), checks it, and
   restarts the board. It then connects to the board, and **Upload** is ready.

If it says it can't connect, put the chip into download mode by hand: hold
**BOOT**, press and release **RESET** (*RST* / *EN*), release **BOOT**, then
click **Flash** again. After flashing in this mode, press **RESET** once to
start the firmware.

Leave *Erase the whole flash first* unticked to keep the program stored on the
board. Tick it if the board ran other firmware that misbehaves after flashing.

The default pins are in the [Path B pin table](#6-path-b-esp32-with-esp-idf)
(step 4). To change pins or sizes, build the firmware yourself with Path B.

### STM32F103 or GD32F303: the bare-metal port

The IDE installs the firmware through the chip's built-in serial bootloader.
You need a 3.3 V USB-serial adapter (CP2102, CH340, FT232 …), and no other
tools:

1. Wire the adapter to the board: adapter **TX → PA10**, **RX → PA9**, **GND
   → GND**. This stays: it is also the link to the IDE.
2. In the IDE pick the board **STM32F103 Blue Pill** or **GD32F303**, then
   click **Flash…**. The dialog selects the same chip.
3. Set **BOOT0 to 1** (on a Blue Pill, move the top jumper to 1) and press
   **RESET**.
4. Click **Flash** and pick the adapter's port. The IDE writes the firmware,
   reads it back to check it, starts it and connects.
5. Set **BOOT0 back to 0**, so the board starts TinyScan at the next power-up.
   Continue with [step 7](#7-connect-the-ide-to-the-board-and-upload).

### Raspberry Pi Pico or Pico 2: a file from the IDE

The IDE carries the TinyScan firmware for the Pico (RP2040), the Pico 2
(RP2350, Arm cores) and the VCC-GND YD-RP2040 as UF2 files: the Arduino sketch of Path A with its
default pins, built with the arduino-pico core. The chip's boot ROM shows
up as a USB drive and installs any UF2 file copied onto it. No Arduino IDE
is needed, and any browser can save the file.

1. In the IDE pick the board **RP2040 Pico**, **RP2350 Pico 2** or
   **YD-RP2040**, then click **Flash…**. The dialog selects the same board.
2. Put the board in **BOOTSEL** mode: unplug it, hold its **BOOTSEL** button,
   plug it into the computer, and let go. A drive named **RPI-RP2** (Pico 2:
   **RP2350**) appears. If the board already runs TinyScan, click **Restart
   into BOOTSEL…** instead (Chrome or Edge) and pick its port: the IDE
   restarts it into BOOTSEL.
3. Click **Save firmware**. The IDE checks the file (`tinyscan-pico.uf2`;
   Pico 2: `tinyscan-pico2.uf2`, YD-RP2040: `tinyscan-yd-rp2040.uf2`), then
   Chrome or Edge asks where to save it: choose the **RPI-RP2** drive. The
   board writes the file, restarts with TinyScan and the drive goes away;
   Windows may say it was removed, which is normal. The next time, the
   window opens on the same drive. A web page can't find the drive by
   itself: browsers don't let pages see your drives.
4. In a browser without that window (Firefox, Safari) the file goes to your
   downloads: drag it onto the drive.
5. If you have connected to the board from this browser before, the IDE
   connects by itself when it comes back. Otherwise click **Connect** and
   pick its port ([step 7](#7-connect-the-ide-to-the-board-and-upload)).

The pins are those of the [IO map](IO_MAP.md); programs can be up to
4094 bytes. To change pins, use Path A. On a Pico W the LED is on the Wi-Fi
chip, so `DO7` doesn't light it.

**YD-RP2040** (VCC-GND Studio, a Pico-compatible board with USB-C): the
same header pins as the Pico, plus its USR key as `DI8` (`KEY`), its blue
LED as `DO7` (`LED`) and its WS2812 RGB LED as `AO4`–`AO6` (`LED_R`,
`LED_G`, `LED_B`). For BOOTSEL mode, hold **BOOT** and press **RST**. Its
BOOT button is wired to the flash chip, so programs can't read it. On some
boards the RGB LED is connected only once the pad marked **RGB** is bridged
with solder. The **yd_rgb** example uses the key and both LEDs. In the
Arduino IDE this is the board *VCC-GND YD RP2040*.

To change pins or sizes, build `ports/stm32` yourself (only `arm-none-eabi-gcc`
is needed) and flash it with an ST-Link, OpenOCD or `stm32flash`.

[ports/stm32/README.md](../ports/stm32/README.md) has the details: each way to
flash, the pin map, and the settings in `board.h`.

## 5. Path A: Arduino boards

**Step 1. Install the Arduino IDE 2**, and the support package for your board
if it isn't an AVR board (*Tools → Board → Boards Manager*, e.g. "esp32 by
Espressif Systems" or "Raspberry Pi Pico/RP2040").

**Step 2. Install the TinyScan library.** Copy the repository's `runtime`
folder into your Arduino **libraries** folder and rename the copy to
**`TinyScan`**:

| System | Libraries folder |
|---|---|
| Windows | `Documents\Arduino\libraries\` |
| macOS | `~/Documents/Arduino/libraries/` |
| Linux | `~/Arduino/libraries/` |

For example, on macOS or Linux:

```bash
cp -r runtime ~/Arduino/libraries/TinyScan
```

The result should be `.../libraries/TinyScan/library.properties` and
`.../libraries/TinyScan/src/...`. Restart the Arduino IDE afterwards.

**Step 3. Open the firmware sketch:** *File → Examples → TinyScan →
tinyscan_basic*. Save a copy when the Arduino IDE asks (*File → Save As*).

**Step 4. Set your pins.** Near the top of the sketch. The tables for the
Uno and most boards:

```c
static const uint8_t DI_PINS[] = { 2, 3, 4, 5 };          // DI0..DI3
static const uint8_t DO_PINS[] = { 13, 12, 8, 7 };        // DO0..DO3 (DO0 = LED on pin 13)
static const uint8_t AI_PINS[] = { A0, A1, A2, A3 };      // AI0..AI3
static const uint8_t AO_PINS[] = { 9, 10, 6, 11 };        // AO0..AO3 (must be PWM pins)
```

(The Raspberry Pi Pico and Pico 2 share their own tables just above, under
`#if defined(ARDUINO_ARCH_RP2040)`, and the ESP8266 under
`#elif defined(ARDUINO_ARCH_ESP8266)`: see [IO_MAP.md](IO_MAP.md) and the
[ESP8266 wiring](WIRING.md#esp8266-wemos-d1-mini-nodemcu) for its boot-strap pins.)

List the pins in slot order. Add or remove entries to change how many slots
the board has; the IDE learns the counts when it connects.

Digital inputs use the internal pull-up resistor and are **active low**: an
input reads `true` when its pin is connected to GND (e.g. a button between
the pin and GND).

**Step 5. Upload the sketch.** Choose your board (*Tools → Board*) and port
(*Tools → Port*), then click **Upload**.

**Step 6. Close the Arduino Serial Monitor** if it's open. Only one program
can use the serial port at a time.

Continue with [step 7](#7-connect-the-ide-to-the-board-and-upload).

Memory notes: on AVR boards (Uno, Nano, Mega) the sketch accepts programs up
to 384 bytes with 48 variable slots. Other boards get 4 KB (4094 bytes on
the ESP8266, RP2040 and RP2350, whose emulated EEPROM is one 4 KB sector) and 512 slots.
Change `PROG_MAX` and `VARS_MAX` in the sketch if needed. The program is
kept in EEPROM (or the board's emulated EEPROM), so it survives power-off.

**ESP8266:** install the core with the board manager URL
`https://arduino.esp8266.com/stable/package_esp8266com_index.json`, choose
*LOLIN(WEMOS) D1 R2 & mini* (or *NodeMCU 1.0*) and keep a flash size with a
file system (the default) so the retained values have room. **Pico and
Pico 2:** use Earle Philhower's *Raspberry Pi Pico/RP2040/RP2350* core
(board *Raspberry Pi Pico* or *Raspberry Pi Pico 2*; the Pico 2 builds for
its Arm or RISC-V cores alike), and choose the matching board in the IDE. On both, retained values
live in 8 flash sectors of their own (see the
[user guide](USER_GUIDE.md#15-values-that-survive-a-power-cut-retain)).

## 6. Path B: ESP32 with ESP-IDF

**Step 1. Install ESP-IDF 5.x** by following Espressif's
[Get Started guide](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/get-started/index.html).
On Windows, the ESP-IDF Tools Installer is easiest. On macOS/Linux, the
short version is:

```bash
git clone -b v5.3.2 --recursive https://github.com/espressif/esp-idf.git ~/esp/esp-idf
```

```bash
~/esp/esp-idf/install.sh esp32,esp32s3,esp32c3,esp32c6
```

**Step 2. Open a terminal with ESP-IDF loaded.** On Windows, use the
"ESP-IDF Command Prompt" shortcut. On macOS/Linux:

```bash
. ~/esp/esp-idf/export.sh
```

**Step 3. Go to the port and select your chip** (`esp32`, `esp32s3`,
`esp32c3` or `esp32c6`):

```bash
cd tinyscan/ports/esp-idf
```

```bash
idf.py set-target esp32
```

**Step 4. (Optional) Check the pins** in `main/board.h`. The defaults:

| Slot | ESP32 DevKitC | ESP32-S3 DevKitC-1 | ESP32-C3 DevKitM-1 | ESP32-C6 DevKitC-1 |
|---|---|---|---|---|
| DI0.. | 13, 14, 27, 32 | 4, 5, 6, 7 | 5, 6 | 18, 19, 20, 21 |
| then `BOOT` | DI4 = GPIO0 | DI4 = GPIO0 | DI2 = GPIO9 | DI4 = GPIO9 |
| DO0.. | 2, 4, 16, 17 | 15, 16, 17, 18 | 7, 10 | 22, 23, 10, 11 |
| AI0.. | 36, 39, 34, 35 | 1, 2 | 0, 1, 3 | 0, 1, 2, 3 |
| AO0.. | 18, 19 | 39, 40 | 4 | 6, 7 |
| then `DAC0`, `DAC1` | AO2, AO3: GPIO25, GPIO26 (true DAC outputs) | – | – | – |
| then `LED_R/G/B` | – | AO2..AO4: RGB LED, GPIO38 and GPIO48 | AO1..AO3: RGB LED, GPIO8 | AO2..AO4: RGB LED, GPIO8 |
| PWM0.. | 21, 22 | 10, 11 | – | 4, 5 |

**Step 5. (Optional) Settings:** run `idf.py menuconfig`, then open
**TinyScan**:

- *Host link*: on chips with their own USB port (S3, C3, C6) the default
  **Both** answers on either of the board's USB ports. On the ESP32 the
  default is **UART**, the USB-to-UART chip on the devkit.
- Program size, variable slots and stack depth.

**Step 6. Build and flash.** Replace the port name with yours (see
[finding the port](#finding-the-serial-port)):

```bash
idf.py -p /dev/ttyUSB0 flash
```

Don't leave `idf.py monitor` running afterwards: it holds the serial port,
and the IDE can't open it.

The program is stored in the ESP32's flash (NVS) and survives power-off.

## 7. Connect the IDE to the board and upload

1. Plug in the board and open the IDE in **Chrome or Edge** at
   `http://localhost:8080/`.
2. Click **Device** (next to *Simulator*), then **Connect**.
3. Choose the board's port in the browser's list and click **Connect**.
   The **Device log** tab shows a line such as
   `connected: protocol 2, max program 8192 B, 1024 vars, stack 32, IO DI5 DO4 AI4 AO5 PWM2, state empty`.
   Boards that restart when the port opens (Uno, ESP32) can take a second or
   two; the IDE retries automatically.
4. The **Board** list switches to the board's profile (for example
   *ESP32-C6 (IDF port)*), or to *Connected device* if no profile has the
   same slot counts, so the editor now checks your slots against the real
   board.
5. Press **Upload**. The log shows `upload OK, verified by the device,
   running`.
6. The **Watch** list and **IO** panel now show live values from the board.
   Use **❚❚ Pause**, **▶ Run**, **Step cycle** and **⟲ Reset** to control
   it, and **Force** to override values while testing.

Unplug the board, power it from anything you like, and the program starts on
its own.

### Finding the serial port

| System | Typical name | How to find it |
|---|---|---|
| Windows | `COM3`, `COM4` … | Device Manager → Ports (COM & LPT) |
| macOS | `/dev/cu.usbserial-…`, `/dev/cu.usbmodem…`, `/dev/cu.SLAB_USBtoUART` | `ls /dev/cu.*` before and after plugging in |
| Linux | `/dev/ttyUSB0`, `/dev/ttyACM0` | `ls /dev/ttyUSB* /dev/ttyACM*` |

In the browser's port list, pick the entry that appears when you plug the
board in.

## 8. Wiring the IO

| Slot kind | Wiring (default firmware) |
|---|---|
| DI (digital in) | Switch or button between the pin and **GND**. Pressed = `true`. Don't apply more than the board's logic voltage (3.3 V on ESP32, RP2040, STM32 and GD32; 5 V on Uno). |
| DO (digital out) | LED through a resistor (220–1 kΩ) to GND, or a relay **module** or transistor driver. Don't drive a relay coil or motor straight from a pin. |
| AI (analog in) | 0 V to the board's ADC range: 0–5 V on Uno, 0–3.3 V on Pico, STM32 and GD32, about 0–3.1 V on ESP32. The program reads 0..1000 on every board. Wire a potentiometer as a voltage divider. |
| AO (analog out) | PWM signal: an LED through a resistor, or a MOSFET driver for motors and lamps. 0..1000 in the program = 0..100 % duty. |
| PWM (PWM out) | Like AO, with a frequency the program sets: a 4-pin fan's PWM wire, a buzzer through a transistor, a servo. ESP32 (not C3), STM32F103 and GD32F303 boards. |

Which pin each slot is on every board: [IO map](IO_MAP.md). How to wire
power, buttons, 24 V sensors, relays, 0–10 V signals and servos, with a
schematic for each board: [Wiring](WIRING.md).

Mains voltages and machinery need proper isolation and safety devices.
TinyScan sets outputs to off on a fault, but it isn't a safety controller.

## 9. Troubleshooting

| Problem | Fix |
|---|---|
| Blank page, or the IDE never loads | Open it through the server (`http://localhost:8080/`), not as a file. Check the terminal is still running `serve.mjs`. |
| "Web Serial is not available" | Use desktop Chrome or Edge, from `http://localhost` (not your PC's IP address) or `https://`. |
| The port isn't in the browser's list | Try another USB cable (data, not charge-only) and port. Install the USB-serial driver if your board needs one (CP210x or CH340 boards, especially on Windows). |
| "Failed to open serial port" | Another program has the port: close the Arduino Serial Monitor, `idf.py monitor`, or another browser tab using it. |
| Linux: permission denied | Add yourself to the serial group, then log out and back in: `sudo usermod -aG dialout $USER` (on Arch/Fedora the group may be `uucp`). |
| "device did not answer (timeout)" | The TinyScan firmware isn't on the board, or the link setting differs: ESP-IDF port built with *UART* or *USB Serial/JTAG* only, but plugged into the other port. The baud rate is 115200 on both ports. |
| **Flash…** says "Failed to connect" | Put the chip in download mode: hold BOOT, tap RESET, release BOOT, and click **Flash** again. Close any other program or tab using the port. |
| **Flash…** says "This board is an ESP32-C3" (or another chip) | The IDE carries firmware for the ESP32, ESP32-S3 and ESP32-C6 only. Use Path B for other chips. |
| STM32/GD32: "no answer from the chip's bootloader" | BOOT0 must be 1 while you press RESET. Check the wiring: adapter TX to PA10, RX to PA9, and GND. Some cheap adapters are 5 V: use a 3.3 V one. |
| STM32/GD32: "the chip is read-protected" | Tick *Erase the whole flash first* and flash again: that removes the protection and erases the chip. |
| STM32/GD32: works once, but not after a power cycle | Set BOOT0 back to 0. |
| After flashing, the IDE doesn't reconnect | Press the board's RESET button, then click **Connect**. Boards flashed in manual download mode need this. |
| Upload says "program is … B, device accepts … B" or needs more variables | The program is too big for that firmware. Make it smaller, or raise `PROG_MAX` / `VARS_MAX` (Arduino sketch) or the sizes in `menuconfig` (ESP-IDF) and reflash. |
| "IO map not valid for this board" or "DI5 does not exist" | The program uses a slot the board doesn't have. Add the pin to the firmware's pin table, or use another slot. |
| "device is write-protected" | The firmware was built with a write-protect pin (see [SECURITY.md](../SECURITY.md)). Set the key switch or jumper to unlock, then try again. |
| "nested too deeply" or "expression too long" | The compiler's safety limits: at most 100 nesting levels and 1000 operators in one expression. Split it with a variable. |
| Watch shows "–" in Device mode | Upload from this IDE session first: the IDE only knows the variable layout of programs it uploaded. |
| An input is always `true` / always `false` | Inputs are active low with pull-up: open = `false`, connected to GND = `true`. For active-high sensors, change `DI_ACTIVE_LEVEL` (ESP-IDF) or the sketch's `ts_hal_read`. |
| Analog reads 0 on ESP32 | Use an ADC1 pin (listed in `board.h`); ADC2 pins don't work while Wi-Fi is on. |

## 10. Updating

```bash
git pull
```

Restart `node tools/serve.mjs` and reload the browser page. When the
`runtime/` or `ports/` folders changed, rebuild and reflash the board
firmware too (**Flash…** in the IDE for ESP32, ESP32-S3/C6, STM32F103/GD32F303 and the Pico, Path A step 5, Path B
step 6), then upload your program again.

## 11. Optional: command-line tools and tests

These need a C compiler (`gcc`/`clang`) and `make`.

```bash
node tools/tsc.mjs ide/examples/heater.tsn -l      # compile, print bytecode, write heater.tsb
```

```bash
make -C host                                       # build tsrun and tsdev
```

```bash
./host/tsrun ide/examples/heater.tsb -n 20         # run 20 cycles on the PC, print variables
```

```bash
npm test                                           # full test suite
```

The ESP-IDF and STM32 ports also have no-hardware tests in QEMU: see
[ports/esp-idf/README.md](../ports/esp-idf/README.md#testing-without-a-board)
and [ports/stm32/README.md](../ports/stm32/README.md#test-in-qemu).
