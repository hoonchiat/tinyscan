/*
 * TinyScan runtime for Arduino-compatible boards (AVR, ESP32, RP2040, SAMD...).
 *
 * 1. Edit the pin tables below for your board.
 * 2. Flash this sketch once.
 * 3. Open the TinyScan IDE, choose Device, Connect, Upload.
 *
 * The program is kept in EEPROM (or the core's emulated EEPROM) and starts
 * again after power-up. The IO follows the TinyScan standard (docs/IO_MAP.md),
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

} /* extern "C" */

#if PROTECT_PIN >= 0
static int unlocked(void) { return digitalRead(PROTECT_PIN) == LOW; }
#endif

void setup()
{
    Serial.begin(115200);
#if !defined(ARDUINO_ARCH_AVR)
    EEPROM.begin(EEPROM_SIZE);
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
