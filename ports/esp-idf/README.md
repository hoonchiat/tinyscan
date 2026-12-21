# TinyScan on ESP32 (ESP-IDF)

A native ESP-IDF 5.x app that runs TinyScan programs uploaded from the IDE.
Builds for ESP32, ESP32-S3 and ESP32-C3. For another chip, add a pin map to
`main/board.h`.

```bash
cd ports/esp-idf
idf.py set-target esp32          # or esp32s3, esp32c3
idf.py menuconfig                # optional: TinyScan -> link, buffer sizes
idf.py -p /dev/ttyUSB0 flash
```

Then open the IDE, choose **Device → Connect**, pick the board's serial port
and press **Upload**. The program is stored in NVS (flash) and starts again at
power-up.

## Default IO map (`main/board.h`)

| Slot | ESP32 DevKitC | ESP32-S3 DevKitC-1 | ESP32-C3 DevKitM-1 |
|---|---|---|---|
| DI0..   | 13, 14, 27, 26 | 4, 5, 6, 7 | 5, 6 |
| DO0..   | 2, 4, 16, 17 | 15, 16, 17, 18 | 7, 10 |
| AI0..   | 36, 39, 34, 35 | 1, 2 | 0, 1, 3 |
| AO0..   | 18, 19 | 38, 39 | 4 |

- **DI**: internal pull-up, active low: a button to GND reads `true`. Change
  `DI_ACTIVE_LEVEL` to 1 for active-high sensors (pull-down is used then).
- **AI**: raw 12-bit reading, 0..4095, 12 dB attenuation (about 0–3.1 V). Only
  ADC1 pins are listed, because ADC2 can't be read while Wi-Fi is running.
- **AO**: LEDC PWM at 1 kHz, 10-bit. The TinyScan value 0..1000 maps to
  0..100 % duty.

The IDE has matching board profiles ("ESP32 (IDF port)" and so on). Once a
board is connected, the IDE uses the channel counts the device reports.

## Host link

`menuconfig → TinyScan → Host link`:

- **UART** (default): UART0 at 115200 baud, the USB port wired to the board's
  USB-to-UART chip. UART0 is also the console, so `sdkconfig.defaults` turns
  application logging off. Otherwise a log line could land in the middle of a
  link frame. The bootloader's start-up text is harmless: the IDE ignores
  bytes outside frames.
- **USB Serial/JTAG**: the chip's built-in USB port (S3, C3, C6 …). Use this
  on boards with only that port.

## Timing

The FreeRTOS tick is set to 1 ms (`CONFIG_FREERTOS_HZ=1000`). The main task
waits at most one tick for link bytes, then runs any scan that is due, so a
cycle starts within about 1 ms of its deadline. Timers (`ton`, `tof`,
`blink`) use the real elapsed time, so a late cycle doesn't make them drift.

## Memory

Defaults: programs up to 8 KB, 1024 variable slots, stack depth 32 (about 12 KB
of RAM in all). Change these in menuconfig.

## Testing without a board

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
