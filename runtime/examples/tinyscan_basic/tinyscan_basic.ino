/*
 * TinyScan runtime for Arduino-compatible boards (AVR, ESP8266, ESP32,
 * RP2040, RP2350, SAMD...).
 *
 * 1. Edit the pin tables below for your board.
 * 2. Flash this sketch once.
 * 3. Open the TinyScan IDE, choose Device, Connect, Upload.
 *
 * The program is kept in EEPROM (or the core's emulated EEPROM) and starts
 * again after power-up. Retained variables ('retain var') are kept in a ring
 * of records: after the program in a real EEPROM (AVR), or on the ESP8266
 * and RP2040/RP2350 in 8 flash sectors of their own (32 KB) just below the core's
 * file system / EEPROM area, so the flash lasts (see RT_FLASH below). The
 * IO follows the TinyScan standard (docs/IO_MAP.md), so a program runs the
 * same on every board:
 * - DI: INPUT_PULLUP, active-low (a button to GND reads as true).
 * - AI: 0..1000 = 0 .. full scale of the ADC.
 * - AO: 0..1000 = 0..100 % PWM duty (analogWrite).
 * - PWM slots (own frequency): none here, as Arduino cores have no portable
 *   way to set a pin's PWM frequency.
 * - DO_INVERT: DO slots wired active-low (an on-board LED lit by LOW).
 * - RGB_PIN: an on-board WS2812 RGB LED (RP2040/RP2350), as three more AO
 *   slots after the AO pins: red, green, blue, 0..1000 each.
 * - XIO_SDA, XIO_SCL (RP2040/RP2350): an I2C bus where the sketch looks for
 *   the TinyScan I/O expander at start-up, an MCP23017 (0x20) and an ADS1115
 *   (0x48). If both answer, it adds 8 DI, 8 DO and 4 AI slots after the
 *   others (XI0..XI7, XO0..XO7, XA0..XA3 in programs; ts_xio.h).
 * The default pin tables are for an Arduino Uno/Nano, a Raspberry Pi Pico or
 * Pico 2, a VCC-GND YD-RP2040 and an ESP8266 (Wemos D1 mini, NodeMCU); if you
 * change them, change the board profile in ide/js/boards.js too.
 */
#include <TinyScanArduino.h>
#include <EEPROM.h>

/* ---- IO map: slot number -> Arduino pin ---- */
#if defined(ARDUINO_YD_RP2040)
/* VCC-GND YD-RP2040 (board "VCC-GND YD RP2040" in the arduino-pico core):
 * the Pico's header pins, plus DI8 = the USR key (GP24), DO7 = the blue LED
 * (GP25) and AO4..AO6 = the WS2812 RGB LED on GP23 (red, green, blue; on
 * some boards it is connected only when the pad marked RGB is bridged).
 * The BOOT button is wired to the flash chip, not to a GPIO. */
static const uint8_t DI_PINS[] = { 2, 3, 4, 5, 6, 7, 8, 9, 24 };
static const uint8_t DO_PINS[] = { 10, 11, 12, 13, 14, 15, 16, 25 };
static const uint8_t AI_PINS[] = { 26, 27, 28 };
static const uint8_t AO_PINS[] = { 18, 19, 20, 21 };
#define RGB_PIN 23
#elif defined(ARDUINO_ARCH_RP2040)
/* Raspberry Pi Pico and Pico 2 (RP2040, RP2350: the arduino-pico core defines
 * ARDUINO_ARCH_RP2040 for both): DO7 = on-board LED (GP25; on a Pico W or
 * Pico 2 W the LED is on the Wi-Fi chip, not GP25) */
static const uint8_t DI_PINS[] = { 2, 3, 4, 5, 6, 7, 8, 9 };
static const uint8_t DO_PINS[] = { 10, 11, 12, 13, 14, 15, 16, 25 };
static const uint8_t AI_PINS[] = { 26, 27, 28 };
static const uint8_t AO_PINS[] = { 18, 19, 20, 21 };
#elif defined(ARDUINO_ARCH_ESP8266)
/* ESP8266 (Wemos D1 mini / NodeMCU labels in brackets). GPIO1/3 are the
 * serial link to the IDE, 6..11 the flash. Boot straps: GPIO0 (DI2, the
 * FLASH button) and GPIO2 (DO3, the blue LED, lit when LOW) must not be
 * pulled low at power-up, GPIO15 (AO0) must not be pulled high. A0 reads
 * 0..1 V on a bare module, 0..3.2 V on a D1 mini or NodeMCU (divider). */
static const uint8_t DI_PINS[] = { 5, 4, 0 };          /* D1, D2, D3 (FLASH button) */
static const uint8_t DO_PINS[] = { 14, 12, 13, 2 };    /* D5, D6, D7, D4 (LED)      */
static const uint8_t AI_PINS[] = { A0 };
static const uint8_t AO_PINS[] = { 15 };               /* D8 */
#define DO_INVERT 0x8u                                 /* DO3: the LED, active-low */
#else
/* Arduino Uno/Nano: DO0 = on-board LED (D13); AO pins are PWM capable */
static const uint8_t DI_PINS[] = { 2, 3, 4, 5 };
static const uint8_t DO_PINS[] = { 13, 12, 8, 7 };
static const uint8_t AI_PINS[] = { A0, A1, A2, A3 };
static const uint8_t AO_PINS[] = { 9, 10, 6, 11 };
#endif
#if defined(ARDUINO_ARCH_RP2040) && !defined(XIO_SDA)
/* I/O expander on I2C0: GP0 = SDA, GP1 = SCL (header pins 1 and 2) */
#define XIO_SDA 0
#define XIO_SCL 1
#endif
/* highest analogRead() value: 1023 for the 10-bit default of most cores */
#if defined(ARDUINO_ARCH_ESP32)
#define AI_FULL_SCALE 4095L
#else
#define AI_FULL_SCALE 1023L
#endif
#ifndef DO_INVERT
#define DO_INVERT 0u /* bit i set: DO slot i is on when its pin is LOW */
#endif

/* ---- optional write protection (a key switch or jumper to GND) ----
 * Set to a pin number to refuse uploads and other changes from the IDE
 * unless that pin is pulled LOW. -1 = off. See SECURITY.md. */
#define PROTECT_PIN -1

/* ---- memory given to the VM (this is all the RAM it uses) ---- */
#if defined(ARDUINO_ARCH_AVR)
#define PROG_MAX 384
#define VARS_MAX 48
#elif defined(ARDUINO_ARCH_ESP8266) || defined(ARDUINO_ARCH_RP2040)
#define PROG_MAX 4094 /* + 2 length bytes = the core's 4096-byte emulated EEPROM */
#define VARS_MAX 512
#else
#define PROG_MAX 4096
#define VARS_MAX 512
#endif
#define STACK_MAX 16
#define EEPROM_SIZE (PROG_MAX + 2)

/* ---- retained variables ----
 * Saved when they changed and then stayed the same for RETAIN_SETTLE_MS (a
 * setpoint being turned is saved once, at its final value), but at most once
 * per RETAIN_SAVE_MS; values that never settle (a running-hours counter) are
 * saved every 4 x RETAIN_SAVE_MS. Also at once on stop, reset and upload. */
#define RETAIN_SETTLE_MS 10000UL

#if defined(ARDUINO_ARCH_ESP8266) || defined(ARDUINO_ARCH_RP2040)
/* RT_FLASH: a log of records in RT_BANKS flash sectors of 4 KB (ts_retain_log.h):
 * a save appends a record, and a sector is erased only when the log moves on
 * to it, so with 64 cells (272-byte records) a sector is erased once every
 * 8 x 15 = 120 saves. Flash lasts ~100 000 erases: with a save a minute,
 * that is over 20 years. The sectors sit just below the core's file system
 * (FS) / EEPROM sector, in flash no upload writes while the sketch stays
 * below them; with OTA updates, choose a flash layout whose OTA area ends
 * below them, or set RT_BANKS 0 (no retained values). */
#define RT_FLASH 1
#define RT_BANKS 8u
#define RETAIN_SAVE_MS 60000UL
#define EEPROM_TOTAL EEPROM_SIZE
#else
/* A ring of records after the program in the EEPROM.
 * Record: seq u32, key u32, n u16, 0 u16, crc32 of the record (with crc 0),
 * then n cells. A save writes the slot after the newest record: a power cut
 * keeps the one before, and the writes are spread over all the slots. */
#define RT_SLOT (16u + 4u * TS_RETAIN_MAX)
#if defined(ARDUINO_ARCH_AVR)
#define RT_SLOTS ((E2END + 1u - EEPROM_SIZE) / RT_SLOT) /* all the EEPROM left (7 on an Uno) */
/* at most one save per 5 min: EEPROM cells last ~100 000 writes, and each
 * save writes one of the slots */
#define RETAIN_SAVE_MS 300000UL
#else
#define RT_SLOTS 2u
/* other cores' emulated EEPROM may rewrite a whole flash sector per commit */
#define RETAIN_SAVE_MS 300000UL
#endif
#define EEPROM_TOTAL (EEPROM_SIZE + RT_SLOTS * RT_SLOT)
#endif
#if (defined(ARDUINO_ARCH_ESP8266) || defined(ARDUINO_ARCH_RP2040)) && EEPROM_TOTAL > 4096
#error "the core's emulated EEPROM holds 4096 bytes: reads and writes past them are lost"
#endif

static uint8_t prog[PROG_MAX];
static int32_t vars[VARS_MAX];
static int32_t stack_mem[STACK_MAX];

#define COUNT(a) (uint8_t)(sizeof(a) / sizeof((a)[0]))

/* ---- on-board WS2812 RGB LED (RP2040/RP2350) ---- */
#if defined(RGB_PIN) && defined(ARDUINO_ARCH_RP2040)
#include <hardware/pio.h>
#include <hardware/clocks.h>
/* The usual WS2812 program for the PIO (pico-examples ws2812.pio, side-set
 * 1 pin, 10 cycles a bit at 800 kHz: a 0 is 2 cycles high, a 1 is 7):
 *   out x, 1 side 0 [2] / jmp !x 3 side 1 [1] / jmp 0 side 1 [4] / nop side 0 [4]
 * 24 bits, GRB, MSB first. The line idles low between scans (at least 1 ms
 * apart), which latches the colour. The PIO keeps the timing exact while
 * interrupts run, and isn't disturbed by the flash writes. */
static const uint16_t ws2812_code[] = { 0x6221, 0x1123, 0x1400, 0xa442 };
#define N_RGB 3
static PIO rgb_pio;
static int rgb_sm = -1;
static int32_t rgb_val[N_RGB];
static uint8_t rgb_dirty = 1; /* start dark, whatever the LED powered up as */

static void rgb_setup(void)
{
    pio_program_t prog = {};
    prog.instructions = ws2812_code;
    prog.length = COUNT(ws2812_code);
    prog.origin = -1;
    PIO pios[2] = { pio0, pio1 };
    for (uint8_t i = 0; i < 2 && rgb_sm < 0; i++) {
        if (!pio_can_add_program(pios[i], &prog)) continue;
        int sm = pio_claim_unused_sm(pios[i], false);
        if (sm < 0) continue;
        rgb_pio = pios[i];
        rgb_sm = sm;
    }
    if (rgb_sm < 0) return; /* no free PIO: the RGB slots do nothing */
    uint off = pio_add_program(rgb_pio, &prog);
    pio_sm_config c = pio_get_default_sm_config();
    sm_config_set_wrap(&c, off, off + COUNT(ws2812_code) - 1u);
    sm_config_set_sideset(&c, 1, false, false);
    sm_config_set_sideset_pins(&c, RGB_PIN);
    sm_config_set_out_shift(&c, false, true, 24); /* MSB first, a pull every 24 bits */
    sm_config_set_fifo_join(&c, PIO_FIFO_JOIN_TX);
    sm_config_set_clkdiv(&c, (float)clock_get_hz(clk_sys) / (800000.0f * 10.0f));
    pio_gpio_init(rgb_pio, RGB_PIN);
    pio_sm_set_consecutive_pindirs(rgb_pio, (uint)rgb_sm, RGB_PIN, 1, true);
    pio_sm_init(rgb_pio, (uint)rgb_sm, off, &c);
    pio_sm_set_enabled(rgb_pio, (uint)rgb_sm, true);
}

static void rgb_set(uint8_t i, int32_t v)
{
    if (rgb_val[i] != v) { rgb_val[i] = v; rgb_dirty = 1; }
}

/* Send the colour once per scan, after the outputs are written. */
static void rgb_flush(void)
{
    if (!rgb_dirty || rgb_sm < 0 || pio_sm_is_tx_fifo_full(rgb_pio, (uint)rgb_sm)) return;
    rgb_dirty = 0;
    uint32_t g = (uint32_t)((rgb_val[1] * 255 + 500) / 1000), r = (uint32_t)((rgb_val[0] * 255 + 500) / 1000),
             b = (uint32_t)((rgb_val[2] * 255 + 500) / 1000);
    pio_sm_put(rgb_pio, (uint)rgb_sm, ((g << 16) | (r << 8) | b) << 8);
}
#else
#define N_RGB 0
static void rgb_setup(void) {}
static void rgb_set(uint8_t i, int32_t v) { (void)i; (void)v; }
static void rgb_flush(void) {}
#endif

/* ---- I/O expander ---- */
#ifdef XIO_SDA
#include <Wire.h>
#include <ts_xio.h>
static bool xio_on;

static int xio_write(uint8_t addr, const uint8_t *buf, uint8_t n)
{
    Wire.beginTransmission(addr);
    Wire.write(buf, n);
    return Wire.endTransmission() == 0 ? 0 : -1;
}

static int xio_read(uint8_t addr, uint8_t reg, uint8_t *buf, uint8_t n)
{
    Wire.beginTransmission(addr);
    Wire.write(reg);
    if (Wire.endTransmission(false) != 0) return -1;
    if (Wire.requestFrom(addr, (size_t)n) != n) return -1;
    for (uint8_t i = 0; i < n; i++) buf[i] = (uint8_t)Wire.read();
    return 0;
}

static const ts_xio_bus_t XIO_BUS = { xio_write, xio_read };

/* Look for the expander; if it isn't there, give the pins back. */
static void xio_setup(void)
{
    Wire.setSDA(XIO_SDA);
    Wire.setSCL(XIO_SCL);
    Wire.setClock(400000);
    Wire.setTimeout(20);
    Wire.begin();
    xio_on = ts_xio_begin(&XIO_BUS) == 1;
    if (!xio_on) Wire.end();
}
#define N_XDI (xio_on ? TS_XIO_DI : 0)
#define N_XDO (xio_on ? TS_XIO_DO : 0)
#define N_XAI (xio_on ? TS_XIO_AI : 0)
#endif

/* The ts_hal_* hooks below have C linkage from their declarations in
 * tinyscan.h and ts_runtime.h. (No extern "C" block here: the Arduino
 * builder's generated prototypes break on static functions inside one.) */

int32_t ts_hal_read(uint8_t kind, uint8_t ch)
{
#ifdef XIO_SDA
    if (kind == TS_IO_DI && ch >= COUNT(DI_PINS)) return ts_xio_di((uint8_t)(ch - COUNT(DI_PINS)));
    if (kind == TS_IO_AI && ch >= COUNT(AI_PINS)) return ts_xio_ai((uint8_t)(ch - COUNT(AI_PINS)));
#endif
    if (kind == TS_IO_DI) return digitalRead(DI_PINS[ch]) == LOW;
    /* standard range 0..1000, rounded */
    return (int32_t)((analogRead(AI_PINS[ch]) * 1000L + AI_FULL_SCALE / 2) / AI_FULL_SCALE);
}

void ts_hal_pwm(uint8_t ch, int32_t duty, int32_t freq_hz) { (void)ch; (void)duty; (void)freq_hz; }

void ts_hal_write(uint8_t kind, uint8_t ch, int32_t v)
{
    if (kind == TS_IO_DO) {
#ifdef XIO_SDA
        if (ch >= COUNT(DO_PINS)) { ts_xio_do((uint8_t)(ch - COUNT(DO_PINS)), v); return; }
#endif
        digitalWrite(DO_PINS[ch], (v != 0) != ((DO_INVERT >> ch) & 1u) ? HIGH : LOW);
    } else {
        if (v < 0) v = 0;
        if (v > 1000) v = 1000;
        if (ch >= COUNT(AO_PINS)) rgb_set((uint8_t)(ch - COUNT(AO_PINS)), v);
        else analogWrite(AO_PINS[ch], (int)((v * 255L) / 1000L));
    }
}

uint32_t ts_hal_millis(void) { return millis(); }
uint32_t ts_hal_micros(void) { return micros(); }
void ts_hal_tx(const uint8_t *buf, uint16_t len) { Serial.write(buf, len); }

int ts_hal_store(const uint8_t *img, uint16_t len)
{
    if (len + 2u > EEPROM_SIZE) return -1;
    EEPROM.write(0, (uint8_t)len);
    EEPROM.write(1, (uint8_t)(len >> 8));
    for (uint16_t i = 0; i < len; i++) {
        if (EEPROM.read(2 + i) != img[i]) EEPROM.write(2 + i, img[i]);
    }
#if !defined(ARDUINO_ARCH_AVR)
    if (!EEPROM.commit()) return -1;
#endif
    return 0;
}

uint16_t ts_hal_load(uint8_t *buf, uint16_t max)
{
    uint16_t len = (uint16_t)(EEPROM.read(0) | (EEPROM.read(1) << 8));
    if (len == 0 || len == 0xFFFF || len > max || len + 2u > EEPROM_SIZE) return 0;
    for (uint16_t i = 0; i < len; i++) buf[i] = EEPROM.read(2 + i);
    return len; /* the VM checks the CRC before running it */
}

#if RT_FLASH
/* ---- the flash log: the core's flash calls, then ts_retain_log.h ---- */
#if defined(ARDUINO_ARCH_ESP8266)
#include <flash_hal.h>
#define RT_SECTOR 4096u
#define RT_UNIT 4u                /* spi_flash writes whole aligned words */
static uint32_t rt_base, rt_banks; /* flash offset of bank 0; 0 banks = none */
static void rt_setup(void)
{
    rt_base = FS_PHYS_ADDR - RT_BANKS * RT_SECTOR;
    rt_banks = (FS_PHYS_ADDR >= RT_BANKS * RT_SECTOR && ESP.getSketchSize() <= rt_base) ? RT_BANKS : 0;
}
static void rt_read(uintptr_t a, void *buf, uint32_t n) { ESP.flashRead((uint32_t)a, (uint8_t *)buf, n); }
static int rt_erase(uintptr_t a) { return ESP.flashEraseSector((uint32_t)a / RT_SECTOR) ? 0 : -1; }
static int rt_unit(uintptr_t a, const uint8_t *p) /* program one unit */
{
    uint32_t w[RT_UNIT / 4];
    memcpy(w, p, RT_UNIT);
    return ESP.flashWrite((uint32_t)a, w, RT_UNIT) ? 0 : -1;
}
#else /* RP2040/RP2350: flash is read through XIP; writes stop the other core and interrupts */
#include <hardware/flash.h>
#include <hardware/sync.h>
extern "C" uint8_t _FS_start;
extern "C" uint8_t __flash_binary_end;
#define RT_SECTOR FLASH_SECTOR_SIZE
#define RT_UNIT FLASH_PAGE_SIZE   /* flash_range_program writes whole 256-byte pages */
#define RT_MAPPED
static uintptr_t rt_base;
static uint32_t rt_banks;
static void rt_setup(void)
{
    rt_base = (uintptr_t)&_FS_start - RT_BANKS * RT_SECTOR;
    rt_banks = (uintptr_t)&__flash_binary_end <= rt_base ? RT_BANKS : 0;
}
/* as the core's EEPROM library does: under FreeRTOS, idling the other core is enough */
#ifndef __FREERTOS
#define RT_IRQ_OFF() noInterrupts()
#define RT_IRQ_ON() interrupts()
#else
#define RT_IRQ_OFF() do { } while (0)
#define RT_IRQ_ON() do { } while (0)
#endif
static int rt_erase(uintptr_t a)
{
    RT_IRQ_OFF();
    rp2040.idleOtherCore();
    flash_range_erase((uint32_t)(a - XIP_BASE), RT_SECTOR);
    rp2040.resumeOtherCore();
    RT_IRQ_ON();
    return 0;
}
static int rt_unit(uintptr_t a, const uint8_t *p)
{
    RT_IRQ_OFF();
    rp2040.idleOtherCore();
    flash_range_program((uint32_t)(a - XIP_BASE), p, RT_UNIT);
    rp2040.resumeOtherCore();
    RT_IRQ_ON();
    for (uint32_t i = 0; i < RT_UNIT; i++) /* the bytes written read back */
        if (p[i] != 0xFF && ((const volatile uint8_t *)a)[i] != p[i]) return -1;
    return 0;
}
#endif
#define RT_BASE rt_base
#define RT_PAGE RT_SECTOR
#define RT_PAGES rt_banks
static int rt_begin(void) { return 0; }
static void rt_end(void) { }
/* Program n bytes at a: whole units, 0xFF (no change) around the bytes. */
static int rt_prog(uintptr_t a, const uint8_t *p, uint32_t n)
{
    static uint8_t u[RT_UNIT];
    uintptr_t at = a - (a % RT_UNIT);
    while (at < a + n) {
        uint32_t i;
        for (i = 0; i < RT_UNIT; i++) u[i] = (at + i >= a && at + i < a + n) ? p[at + i - a] : 0xFF;
        if (rt_unit(at, u)) return -1;
        at += RT_UNIT;
    }
    return 0;
}
#include "ts_retain_log.h"
int ts_hal_retain_load(int32_t *cells, uint16_t n, uint32_t key) { return rt_load(cells, n, key); }
int ts_hal_retain_save(const int32_t *cells, uint16_t n, uint32_t key) { return rt_save(cells, n, key); }

#else
static uint8_t rt_rec[RT_SLOT];

static uint32_t rt_u32(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

/* Read slot s into rt_rec; 1 if it holds a valid record. */
static int rt_read(uint16_t s)
{
    uint16_t a = (uint16_t)(EEPROM_SIZE + s * RT_SLOT), i, n;
    uint32_t crc;
    for (i = 0; i < 16; i++) rt_rec[i] = EEPROM.read(a + i);
    n = (uint16_t)(rt_rec[8] | (rt_rec[9] << 8));
    if (n > TS_RETAIN_MAX) return 0;
    for (i = 0; i < 4u * n; i++) rt_rec[16 + i] = EEPROM.read(a + 16 + i);
    crc = rt_u32(rt_rec + 12);
    rt_rec[12] = rt_rec[13] = rt_rec[14] = rt_rec[15] = 0;
    return ts_crc32(rt_rec, 16u + 4u * n) == crc;
}

/* The slot holding the newest record, or -1. */
static int rt_newest(uint32_t *seq)
{
    int best = -1;
    for (uint16_t s = 0; s < RT_SLOTS; s++) {
        if (!rt_read(s)) continue;
        uint32_t q = rt_u32(rt_rec);
        if (best < 0 || (int32_t)(q - *seq) > 0) { best = (int)s; *seq = q; }
    }
    return best;
}

int ts_hal_retain_load(int32_t *cells, uint16_t n, uint32_t key)
{
    uint32_t seq = 0;
    int s = rt_newest(&seq);
    if (s < 0 || !rt_read((uint16_t)s)) return 0;
    if (rt_rec[8] != (uint8_t)n || rt_rec[9] != (uint8_t)(n >> 8) || rt_u32(rt_rec + 4) != key) return 0;
    for (uint16_t i = 0; i < n; i++) cells[i] = (int32_t)rt_u32(rt_rec + 16 + 4 * i);
    return 1;
}

int ts_hal_retain_save(const int32_t *cells, uint16_t n, uint32_t key)
{
    uint32_t seq = 0, crc;
    int s;
    uint16_t a, i;
    if (n > TS_RETAIN_MAX || RT_SLOTS < 2) return -1;
    s = rt_newest(&seq);
    seq = s < 0 ? 1u : seq + 1u;
    s = s < 0 ? 0 : (int)((s + 1) % RT_SLOTS);
    for (i = 0; i < 4; i++) {
        rt_rec[i] = (uint8_t)(seq >> (8 * i));
        rt_rec[4 + i] = (uint8_t)(key >> (8 * i));
        rt_rec[12 + i] = 0;
    }
    rt_rec[8] = (uint8_t)n; rt_rec[9] = (uint8_t)(n >> 8); rt_rec[10] = rt_rec[11] = 0;
    for (i = 0; i < 4u * n; i++) rt_rec[16 + i] = (uint8_t)((uint32_t)cells[i / 4] >> (8 * (i % 4)));
    crc = ts_crc32(rt_rec, 16u + 4u * n);
    for (i = 0; i < 4; i++) rt_rec[12 + i] = (uint8_t)(crc >> (8 * i));
    a = (uint16_t)(EEPROM_SIZE + (uint16_t)s * RT_SLOT);
    for (i = 0; i < 16u + 4u * n; i++)
        if (EEPROM.read(a + i) != rt_rec[i]) EEPROM.write(a + i, rt_rec[i]);
#if !defined(ARDUINO_ARCH_AVR)
    if (!EEPROM.commit()) return -1;
#endif
    return 0;
}

#endif /* RT_FLASH */


#if PROTECT_PIN >= 0
static int unlocked(void) { return digitalRead(PROTECT_PIN) == LOW; }
#endif

void setup()
{
    Serial.begin(115200);
#if !defined(ARDUINO_ARCH_AVR)
    EEPROM.begin(EEPROM_TOTAL);
#endif
#if RT_FLASH
    rt_setup();
#endif
    for (uint8_t i = 0; i < COUNT(DI_PINS); i++) pinMode(DI_PINS[i], INPUT_PULLUP);
    for (uint8_t i = 0; i < COUNT(DO_PINS); i++) {
        digitalWrite(DO_PINS[i], ((DO_INVERT >> i) & 1u) ? HIGH : LOW); /* off */
        pinMode(DO_PINS[i], OUTPUT);
    }
    for (uint8_t i = 0; i < COUNT(AO_PINS); i++) pinMode(AO_PINS[i], OUTPUT);
    rgb_setup();
#ifdef XIO_SDA
    xio_setup();
#else
#define N_XDI 0
#define N_XDO 0
#define N_XAI 0
#endif

    ts_rt_config_t cfg = {}; /* zero every field, including the optional hooks */
    cfg.mem.vars = vars;
    cfg.mem.vars_max = VARS_MAX;
    cfg.mem.stack = stack_mem;
    cfg.mem.stack_max = STACK_MAX;
    cfg.mem.n_ch[TS_IO_DI] = (uint8_t)(COUNT(DI_PINS) + N_XDI);
    cfg.mem.n_ch[TS_IO_DO] = (uint8_t)(COUNT(DO_PINS) + N_XDO);
    cfg.mem.n_ch[TS_IO_AI] = (uint8_t)(COUNT(AI_PINS) + N_XAI);
    cfg.mem.n_ch[TS_IO_AO] = COUNT(AO_PINS) + N_RGB;
    cfg.prog = prog;
    cfg.prog_max = PROG_MAX;
    cfg.retain_ms = RETAIN_SAVE_MS;
    cfg.retain_settle = RETAIN_SETTLE_MS;
#if PROTECT_PIN >= 0
    pinMode(PROTECT_PIN, INPUT_PULLUP);
    cfg.unlocked = unlocked;
#endif
    ts_rt_init(&cfg);
}

void loop()
{
    while (Serial.available() > 0) ts_rt_rx((uint8_t)Serial.read());
    ts_rt_poll();
#ifdef XIO_SDA
    if (xio_on) ts_xio_poll(millis());
#endif
    rgb_flush();
}
