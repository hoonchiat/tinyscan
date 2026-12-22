# TinyScan on ESP32 (ESP-IDF)

A native ESP-IDF 5.x app that runs TinyScan programs uploaded from the IDE.
Builds for ESP32, ESP32-S3, ESP32-C3 and ESP32-C6. For another chip, add a pin
map to `main/board.h`.

**ESP32, ESP32-S3 and ESP32-C6 need no toolchain:** the IDE carries prebuilt firmware
for them and installs it over USB with **Flash…** (see
[Flashing from the IDE](#flashing-from-the-ide)). Build it yourself for the ESP32-C3,
or to change pins or settings:

```bash
cd ports/esp-idf
idf.py set-target esp32          # or esp32s3, esp32c3, esp32c6
idf.py menuconfig                # optional: TinyScan -> link, buffer sizes
idf.py -p /dev/ttyUSB0 flash
```

Then open the IDE, choose **Device → Connect**, pick the board's serial port
and press **Upload**. The program is stored in NVS (flash) and starts again at
power-up.

Retained variables (`retain var`) are kept in NVS too, as the blob `retain`.
They are saved when they changed, once a minute, and when the program is
stopped, reset or replaced. NVS spreads its writes over its flash pages, so
this lasts for many years. Up to 64 cells are retained.

## Default IO map (`main/board.h`)

| Slot | ESP32 DevKitC | ESP32-S3 DevKitC-1 | ESP32-C3 DevKitM-1 | ESP32-C6 DevKitC-1 |
|---|---|---|---|---|
| DI0..   | 13, 14, 27, 26 | 4, 5, 6, 7 | 5, 6 | 18, 19, 20, 21 |
| then `BOOT` | DI4 = GPIO0 | DI4 = GPIO0 | DI2 = GPIO9 | DI4 = GPIO9 |
| DO0..   | 2, 4, 16, 17 | 15, 16, 17, 18 | 7, 10 | 22, 23, 10, 11 |
| AI0..   | 36, 39, 34, 35 | 1, 2 | 0, 1, 3 | 0, 1, 2, 3 |
| AO0..   | 18, 19 | 39, 40 | 4 | 6, 7 |
| then `LED_R/G/B` | – | AO2..AO4: RGB LED, GPIO38 and GPIO48 | AO1..AO3: RGB LED, GPIO8 | AO2..AO4: RGB LED, GPIO8 |
| PWM0.. | 21, 22 | 10, 11 | – | 4, 5 |

[docs/IO_MAP.md](../../docs/IO_MAP.md) has the same map slot by slot, next to
the other boards'.

- **DI**: internal pull-up, active low: a button to GND reads `true`. Change
  `DI_ACTIVE_LEVEL` to 1 for active-high sensors (pull-down is used then).
- **AI**: 0..1000 (the 12-bit reading scaled, as on every TinyScan board),
  12 dB attenuation (about 0–3.1 V). Only
  ADC1 pins are listed, because ADC2 can't be read while Wi-Fi is running.
- **AO**: LEDC PWM at 1 kHz, 10-bit. The TinyScan value 0..1000 maps to
  0..100 % duty.
- **PWM**: LEDC, 10-bit, each on its own timer (1..3), so each has its own
  frequency: set by the program with `pwm_freq` (1 Hz .. 40 kHz; 0 =
  `PWM_FREQ_HZ`, 1 kHz). List the pins in `PWM_PIN_LIST`, at most 3. The
  ESP32-C6 uses GPIO4/5, which are strapping pins: fine as outputs, but don't
  pull them to a level with external parts.
- **BOOT button**: the last DI slot, named `BOOT` in the IDE. It reads `true`
  while pressed. Holding it while the board resets still starts the ROM
  download mode, as usual.
- **RGB LED** (WS2812, driven by the RMT peripheral): the three AO slots after
  the PWM ones, named `LED_R`, `LED_G`, `LED_B` in the IDE, 0..1000 per
  colour (sent as 0..255). The colour is sent once per scan, only when it
  changed, and goes dark on a fault like every other output. The
  ESP32-S3-DevKitC-1 has the LED on GPIO48 (board v1.0) or GPIO38 (v1.1): the
  firmware drives both, so don't wire anything else to those two pins.
  (Before this, AO0/AO1 on the S3 were GPIO38/39; they are now GPIO39/40.)

The IDE has matching board profiles ("ESP32 (IDF port)" and so on), with the
named slots, in `ide/js/boards.js`; a test checks they match `board.h`. When a
board is connected, the IDE picks the profile whose slot counts match it.

## Host link

`menuconfig → TinyScan → Host link`:

- **Both** (default on chips with a built-in USB port: S3, C3, C6): the IDE can
  use either USB port of the board. Replies go back on the port the request
  came in on.
- **UART** (default on the ESP32): UART0 at 115200 baud, the USB port wired to
  the board's USB-to-UART chip. UART0 is also the console, so `sdkconfig.defaults` turns
  application logging off. Otherwise a log line could land in the middle of a
  link frame. The bootloader's start-up text is harmless: the IDE ignores
  bytes outside frames.
- **USB Serial/JTAG**: only the chip's built-in USB port.

## Write protection

`menuconfig → TinyScan → Write-protect pin` (default -1 = off) names a GPIO
that must be at the **Level that unlocks** (default 0, pin to GND) before the
device accepts an upload or any other change from the IDE. Otherwise it
answers *device is write-protected* (error 12); reading values still works.
Use a key switch or jumper on a pin that `board.h` doesn't use. The build also
turns on stack canaries and makes the task watchdog reboot the chip. See
[SECURITY.md](../../SECURITY.md) for Secure Boot and flash encryption.

## Flashing from the IDE

The IDE's **Flash…** button installs the firmware in `ide/firmware/` with
Espressif's [esptool-js](https://github.com/espressif/esptool-js) over Web
Serial (Chrome or Edge). It reads the chip type and picks the matching images
from `ide/firmware/manifest.json`. Flash settings stay as the bootloader has
them (`dio`, 80 MHz, 2 MB, so the image fits any ESP32, S3 or C6 module). The stored
TinyScan program survives a firmware update unless **Erase the whole flash**
is ticked. Each image is checked against the SHA-256 in the manifest before
anything is written.

Rebuild the bundled firmware after changing the port (ESP-IDF must be on PATH):

```bash
node tools/build-firmware.mjs esp32s3 esp32c6   # into ide/firmware/
node tools/build-firmware.mjs --out /tmp/fw esp32   # another chip, elsewhere
```

## Timing

The FreeRTOS tick is set to 1 ms (`CONFIG_FREERTOS_HZ=1000`). The main task
waits at most one tick for link bytes, then runs any scan that is due, so a
cycle starts within about 1 ms of its deadline. Timers (`ton`, `tof`,
`blink`) use the real elapsed time, so a late cycle doesn't make them drift.

## Memory

Defaults: programs up to 8 KB, 1024 variable slots, stack depth 32 (about 12 KB
of RAM in all). Change these in menuconfig.

## Testing without a board

QEMU has no ESP32-C6 model, and Espressif's QEMU doesn't answer in S3 download
mode, so both tests use the original ESP32 as a stand-in.

`qemu_test.mjs` boots the ESP32 firmware in Espressif's QEMU and drives it
over UART0 with the IDE's own link code. It checks that the board answers,
accepts an upload, runs at the programmed cycle, and reloads the program from
NVS after a power cycle. QEMU doesn't model the GPIO/ADC pins, so pin behaviour
still needs a real board.

```bash
python $IDF_PATH/tools/idf_tools.py install qemu-xtensa && . $IDF_PATH/export.sh
idf.py set-target esp32 build
(cd build && esptool.py --chip esp32 merge_bin --fill-flash-size 4MB -o flash.bin @flash_args)
node qemu_test.mjs build/flash.bin
```

`qemu_flash_test.mjs` runs the IDE's flasher (`ide/js/flasher.js` with
esptool-js) against a blank ESP32 in QEMU download mode through a fake Web
Serial port. It flashes all three images, checks their MD5, boots the result,
uploads a program and checks it runs. Under QEMU, esptool-js's flasher stub
doesn't start, so the test talks to the ROM loader directly, patching three
ROM-mode quirks of esptool-js for the ESP32. On a real board the stub is used,
so that part is only tested on hardware.

```bash
node ../../tools/build-firmware.mjs --out /tmp/fw-esp32 esp32
node qemu_flash_test.mjs /tmp/fw-esp32      # QEMU from idf_tools, or set QEMU=
```
