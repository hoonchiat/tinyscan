# TinyScan on STM32F103 and GD32F303 (bare metal)

Firmware that runs TinyScan programs uploaded from the IDE, for the
STM32F103 ("Blue Pill" and other F103x8/xB boards), the GD32F303, and the
clones that share their registers (CKS32F103, APM32F103, GD32F103 …).

It uses no vendor library and no RTOS: a few hundred lines of register-level C
next to the TinyScan runtime. All it needs is `arm-none-eabi-gcc` (with
newlib) and `make`.

| Target | Chip | Clock | Program buffer | Variables | Flash used | RAM used |
|---|---|---|---|---|---|---|
| `stm32f103` | STM32F103x8/xB (64/128 KB flash, 20 KB RAM) | 64 MHz, internal oscillator | 4 KB | 512 | 46 KB | 7.0 KB + stack |
| `gd32f303` | GD32F303xC and up (256 KB flash, 48 KB RAM or more) | 64 MHz, internal oscillator | 8 KB | 1024 | 45 KB | 13.1 KB + stack |
| `qemu` | QEMU's `stm32vldiscovery` (for the automated test) | 24 MHz | 2 KB | 224 | | |

Every build has every language feature (64-bit integers, `float`, `double`,
the math library). On the F103, `make TARGET=stm32f103 EXTRA=-DTS_CFG_DOUBLE=0`
leaves out `double` and saves 20 KB of flash (see
[build options](../../docs/PORTING.md#build-options-and-size)).

The clock comes from the internal 8 MHz oscillator through the PLL, so no
crystal is needed. 64 MHz is the most both chips reach that way.

## Build

```bash
cd ports/stm32
make TARGET=stm32f103          # or gd32f303
```

The result is `build/<target>/tinyscan.bin` (raw, load at `0x08000000`),
`.hex` and `.elf`. On Debian/Ubuntu the toolchain is
`sudo apt install gcc-arm-none-eabi libnewlib-arm-none-eabi`; on Windows and
macOS, Arm's "GNU Arm Embedded Toolchain" downloads work the same.

## Flash

### From the IDE

The IDE carries both builds (`ide/firmware/stm32f103`, `gd32f303`) and
installs them through the serial bootloader every one of these chips has in
ROM, over the USB-serial adapter you use for the IDE anyway (wiring under
[Connect the IDE](#connect-the-ide)):

1. Click **Flash…** and choose the chip (it follows the board selected in the
   IDE).
2. Set BOOT0 to 1 and press RESET.
3. Click **Flash** and pick the adapter's port. The IDE erases the pages the
   firmware needs (a stored script stays, unless you tick *Erase the whole
   flash first*), writes the image, reads it back and compares, starts it
   with the bootloader's Go command, and connects.
4. Set BOOT0 back to 0.

The IDE refuses a chip with less flash than the build needs (64 KB for the
STM32F103 build, 256 KB for the GD32F303 one). If the chip is read-protected,
tick *Erase the whole flash first*: that removes the protection, which erases
the whole chip.

Pick the right chip: the bootloaders of both report the same IDs, so the
IDE can't always tell them apart. The GD32F303 build uses the FPU, which an
STM32F103 doesn't have: it won't start there (flash the right one over it).

`ide/js/stmflash.js` implements the bootloader protocol (ST AN3155).
`tests/stm32boot-sim.mjs` models the bootloader for the test suite, and CI
checks that model against `stm32flash`. It is not yet tested on hardware.

### With other tools

The first two need a debug probe on the SWD pins (SWDIO PA13, SWCLK PA14,
GND, 3.3 V).

- **ST-Link** (the cheap USB sticks too), with [stlink](https://github.com/stlink-org/stlink):

  ```bash
  st-flash --reset write build/stm32f103/tinyscan.bin 0x08000000
  ```

- **OpenOCD** with an ST-Link, J-Link or CMSIS-DAP probe:

  ```bash
  openocd -f interface/stlink.cfg -f target/stm32f1x.cfg -c "program build/stm32f103/tinyscan.elf verify reset exit"
  ```

  For a GD32F303, J-Link (device `GD32F303VG` etc.), pyOCD with the GD32F30x
  pack, or GigaDevice's GD-Link programmer know the chip.

- **No probe: the serial bootloader in ROM**, over the same USB-serial adapter
  you will use for the IDE. Set the BOOT0 jumper to 1, press reset, then:

  ```bash
  stm32flash -w build/stm32f103/tinyscan.bin -v -g 0x0 /dev/ttyUSB0
  ```

  Set BOOT0 back to 0 and press reset. GD32 chips have the same bootloader;
  GigaDevice's "All-In-One Programmer" also works on Windows.

## Connect the IDE

The link to the IDE is **USART1: PA9 (TX) and PA10 (RX), 115200 baud**. The
F103's USB port is not used. Wire a 3.3 V USB-serial adapter (CP2102, CH340,
FT232 …):

| Adapter | Board |
|---|---|
| RX | PA9 |
| TX | PA10 |
| GND | GND |

In the IDE choose the board (**STM32F103 Blue Pill** or **GD32F303**),
**Device → Connect**, pick the adapter's port, and **Upload**. The program is
kept in the last pages of flash (5 KB at the end of the F103's first 64 KB; 16 KB at the end of the GD32F303's first 256 KB) and
starts again at power-up.

Retained variables (`retain var`) are kept in the flash pages just before the
program: 4 KB on the F103 (`0x0800DC00`), 8 KB on the GD32F303
(`0x0803A000`). Each save appends a record and the pages are erased in turn,
so a power cut during a save keeps the record before. The device saves
changed values once they have stayed the same for 10 s, at most once per 5
minutes (values that never settle: every 20 minutes; `cfg.retain_*` in
`main.c`), and when the program is stopped, reset or replaced. Up to 64 cells are retained.

## IO map (`board.h`)

The same on both chips, on pins every package has (48-pin and up):

| Slot | Pin | |
|---|---|---|
| DI0..DI3 | PB12, PB13, PB14, PB15 | pull-up, active low: a button to GND reads `true` |
| DO0..DO3 | PC13, PB5, PB8, PB9 | DO0 = `LED`, the Blue Pill's LED (inverted, so `true` lights it) |
| AI0..AI3 | PA0, PA1, PA4, PA5 | ADC1 channels 0, 1, 4, 5; 0..3.3 V reads 0..1000 |
| AO0..AO3 | PA6, PA7, PB0, PB1 | TIM3 channels 1..4, 1 kHz PWM, 0..1000 = 0..100 % |
| PWM0 | PB6 | TIM4 channel 1 |
| PWM1 | PA8 | TIM1 channel 1 |
| PWM2 | PA2 | TIM2 channel 3 |

Each PWM slot has a timer of its own, so each can have its own frequency
(`pwm_freq`, 1 Hz to 100 kHz; 1 kHz until a program sets one). At high
frequencies the duty steps get coarser: 640 steps at 100 kHz.

Pins kept free: PA9/PA10 (the link), PA11/PA12 (USB), PA13/PA14 (SWD, so a
probe can always reflash), PB2 (BOOT1), and PA15/PB3/PB4 (JTAG). Most pins
are 5 V tolerant, but PA0..PA7 and PB0/PB1 (the analog ones) are not.

To change the map, edit the tables in `board.h` and the board's profile in
`ide/js/boards.js` to match. `npm test` checks that the two agree, and
`node tools/gen-io-doc.mjs` updates [docs/IO_MAP.md](../../docs/IO_MAP.md).

Other settings in `board.h`:

- `PROTECT_PIN`: a pin that must be pulled to GND before the IDE may change
  anything (a key switch, as on a PLC). Off by default; see
  [SECURITY.md](../../SECURITY.md).
- `WATCHDOG_MS`: the independent watchdog restarts the chip if the main loop
  stops for this long (2 s). 0 turns it off.
- `PROG_MAX`, `VARS_MAX`, `STACK_MAX` per chip. The flash layout (code,
  retained values, program store) is in `ld/<chip>.ld`.

## Test in QEMU

QEMU's `stm32vldiscovery` machine models the USART, SysTick and interrupt
controller (not GPIO, ADC, timers or flash). The test uploads programs over
the emulated USART and checks typed values, functions, the math library and
PWM, arrays, for loops and retained variables (through a reset and a cold
reset) against the IDE's simulator, and that a program runs on its own at
its cycle time. QEMU has no flash, so this build keeps retained values in RAM
and retains up to 16 cells:

```bash
make TARGET=qemu
node qemu_test.mjs             # needs qemu-system-arm (sudo apt install qemu-system-arm)
```

CI runs it on every push.

## Files

| File | |
|---|---|
| `board.h` | IO map and per-chip settings |
| `main.c` | clock, GPIO, ADC, timers, USART, flash store, watchdog; the main loop |
| `../../runtime/src/ts_retain_log.h` | retained values as a power-safe log in flash pages (shared with the Arduino sketch) |
| `startup.c` | vector table and reset |
| `ld/*.ld` | memory map per chip (where code, RAM and the program store are) |
| `Makefile` | `make TARGET=stm32f103 / gd32f303 / qemu` |
| `qemu_test.mjs` | the automated test |
