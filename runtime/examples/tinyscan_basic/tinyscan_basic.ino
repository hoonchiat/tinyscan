/*
 * TinyScan runtime for Arduino-compatible boards (AVR, ESP32, RP2040, SAMD...).
 *
 * 1. Edit the pin tables below for your board.
 * 2. Flash this sketch once.
 * 3. Open the TinyScan IDE, choose Device, Connect, Upload.
 *
 * The program is kept in EEPROM (or the core's emulated EEPROM) and starts
 * again after power-up. Retained variables ('retain var') are kept there
 * too, after the program. The IO follows the TinyScan standard (docs/IO_MAP.md),
 * so a program runs the same on every board:
 * - DI: INPUT_PULLUP, active-low (a button to GND reads as true).
 * - AI: 0..1000 = 0 .. full scale of the ADC.
 * - AO: 0..1000 = 0..100 % PWM duty (analogWrite).
 * - PWM slots (own frequency): none here, as Arduino cores have no portable
 *   way to set a pin's PWM frequency.
 * The default pin tables are for an Arduino Uno/Nano and a Raspberry Pi Pico;
 * if you change them, change the board profile in ide/js/boards.js too.
 */
#include <TinyScanArduino.h>
#include <EEPROM.h>

/* ---- IO map: slot number -> Arduino pin ---- */
#if defined(ARDUINO_ARCH_RP2040)
/* Raspberry Pi Pico: DO7 = on-board LED (GP25) */
static const uint8_t DI_PINS[] = { 2, 3, 4, 5, 6, 7, 8, 9 };
static const uint8_t DO_PINS[] = { 10, 11, 12, 13, 14, 15, 16, 25 };
static const uint8_t AI_PINS[] = { 26, 27, 28 };
static const uint8_t AO_PINS[] = { 18, 19, 20, 21 };
#else
/* Arduino Uno/Nano: DO0 = on-board LED (D13); AO pins are PWM capable */
static const uint8_t DI_PINS[] = { 2, 3, 4, 5 };
static const uint8_t DO_PINS[] = { 13, 12, 8, 7 };
static const uint8_t AI_PINS[] = { A0, A1, A2, A3 };
static const uint8_t AO_PINS[] = { 9, 10, 6, 11 };
#endif
/* highest analogRead() value: 1023 for the 10-bit default of most cores */
#if defined(ARDUINO_ARCH_ESP32)
#define AI_FULL_SCALE 4095L
#else
#define AI_FULL_SCALE 1023L
#endif

/* ---- optional write protection (a key switch or jumper to GND) ----
 * Set to a pin number to refuse uploads and other changes from the IDE
 * unless that pin is pulled LOW. -1 = off. See SECURITY.md. */
#define PROTECT_PIN -1

/* ---- memory given to the VM (this is all the RAM it uses) ---- */
#if defined(ARDUINO_ARCH_AVR)
#define PROG_MAX 384
#define VARS_MAX 48
#else
#define PROG_MAX 4096
#define VARS_MAX 512
#endif
#define STACK_MAX 16
#define EEPROM_SIZE (PROG_MAX + 2)

/* ---- retained variables: a ring of records after the program ----
 * Record: seq u32, key u32, n u16, 0 u16, crc32 of the record (with crc 0),
 * then n cells. A save writes the slot after the newest record: a power cut
 * keeps the one before, and the writes are spread over all the slots. */
#define RT_SLOT (16u + 4u * TS_RETAIN_MAX)
#if defined(ARDUINO_ARCH_AVR)
#define RT_SLOTS ((E2END + 1u - EEPROM_SIZE) / RT_SLOT) /* all the EEPROM left (7 on an Uno) */
/* how often changed retained values are saved: EEPROM cells last ~100 000
 * writes, and each save writes one of the slots */
#define RETAIN_SAVE_MS 600000UL
#else
#define RT_SLOTS 2u
/* emulated EEPROM rewrites a whole flash sector on every commit */
#define RETAIN_SAVE_MS 600000UL
#endif
#define EEPROM_TOTAL (EEPROM_SIZE + RT_SLOTS * RT_SLOT)

static uint8_t prog[PROG_MAX];
static int32_t vars[VARS_MAX];
static int32_t stack_mem[STACK_MAX];

#define COUNT(a) (uint8_t)(sizeof(a) / sizeof((a)[0]))

extern "C" {

int32_t ts_hal_read(uint8_t kind, uint8_t ch)
{
    if (kind == TS_IO_DI) return digitalRead(DI_PINS[ch]) == LOW;
    /* standard range 0..1000, rounded */
    return (int32_t)((analogRead(AI_PINS[ch]) * 1000L + AI_FULL_SCALE / 2) / AI_FULL_SCALE);
}

void ts_hal_pwm(uint8_t ch, int32_t duty, int32_t freq_hz) { (void)ch; (void)duty; (void)freq_hz; }

void ts_hal_write(uint8_t kind, uint8_t ch, int32_t v)
{
    if (kind == TS_IO_DO) {
        digitalWrite(DO_PINS[ch], v ? HIGH : LOW);
    } else {
        if (v < 0) v = 0;
        if (v > 1000) v = 1000;
        analogWrite(AO_PINS[ch], (int)((v * 255L) / 1000L));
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

} /* extern "C" */

#if PROTECT_PIN >= 0
static int unlocked(void) { return digitalRead(PROTECT_PIN) == LOW; }
#endif

void setup()
{
    Serial.begin(115200);
#if !defined(ARDUINO_ARCH_AVR)
    EEPROM.begin(EEPROM_TOTAL);
#endif
    for (uint8_t i = 0; i < COUNT(DI_PINS); i++) pinMode(DI_PINS[i], INPUT_PULLUP);
    for (uint8_t i = 0; i < COUNT(DO_PINS); i++) { pinMode(DO_PINS[i], OUTPUT); digitalWrite(DO_PINS[i], LOW); }
    for (uint8_t i = 0; i < COUNT(AO_PINS); i++) pinMode(AO_PINS[i], OUTPUT);

    ts_rt_config_t cfg = {}; /* zero every field, including the optional hooks */
    cfg.mem.vars = vars;
    cfg.mem.vars_max = VARS_MAX;
    cfg.mem.stack = stack_mem;
    cfg.mem.stack_max = STACK_MAX;
    cfg.mem.n_ch[TS_IO_DI] = COUNT(DI_PINS);
    cfg.mem.n_ch[TS_IO_DO] = COUNT(DO_PINS);
    cfg.mem.n_ch[TS_IO_AI] = COUNT(AI_PINS);
    cfg.mem.n_ch[TS_IO_AO] = COUNT(AO_PINS);
    cfg.prog = prog;
    cfg.prog_max = PROG_MAX;
    cfg.retain_ms = RETAIN_SAVE_MS;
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
}
