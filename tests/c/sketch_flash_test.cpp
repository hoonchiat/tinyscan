/*
 * The Arduino sketch's flash log for retained variables, as built for an
 * ESP8266 (RT_FLASH), on the host with simulated NOR flash behind the core's
 * calls (ESP.flashRead / flashWrite / flashEraseSector): writes are whole
 * aligned words and only clear bits, a power cut can stop a save at any
 * word, leave a word torn or a sector half erased. After every cut, the
 * value read back must be the last one saved or the one being saved. Also:
 * the log stays in its 8 sectors below the file system, wears them evenly,
 * leaves the program's EEPROM alone, and is off when the sketch reaches it.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "Arduino.h"
#include "EEPROM.h"
SerialShim Serial;
EEPROMShim EEPROM;
ESPShim ESP;
unsigned long millis(void) { return 0; }
unsigned long micros(void) { return 0; }
void EEPROMShim::check(int a) { if (a < 0 || a > E2END) { printf("FAIL: EEPROM address %d\n", a); exit(1); } }

#define FS 0x200000u           /* the file system's flash offset (4M2M layout) */
#define AREA (8u * 4096u)      /* the flash just below it */
extern "C" { uint32_t fs_phys_addr = FS; }
static uint8_t flash[AREA];
static uint32_t sketch_size = 300000u;
static long budget = -1, writes, erases, sector_erases[8];
static unsigned rng = 7u;
static unsigned rnd(void) { rng = rng * 1103515245u + 12345u; return (rng >> 8) & 0xFFFFFFu; }
static int cut(void) { return budget == 0 || (budget > 0 && --budget == 0); }
static uint8_t *at(uint32_t a, size_t n)
{
    if (a < FS - AREA || a + n > FS) { printf("FAIL: flash access at 0x%x, outside the log\n", a); exit(1); }
    return flash + (a - (FS - AREA));
}
bool ESPShim::flashRead(uint32_t a, uint8_t *d, size_t n) { memcpy(d, at(a, n), n); return true; }
bool ESPShim::flashEraseSector(uint32_t s)
{
    uint8_t *p = at(s * 4096u, 4096u);
    if (cut()) { for (int i = 0; i < 4096; i++) if (rnd() & 1) p[i] = 0xFF; return false; }
    memset(p, 0xFF, 4096u);
    erases++;
    sector_erases[(s * 4096u - (FS - AREA)) / 4096u]++;
    return true;
}
bool ESPShim::flashWrite(uint32_t a, const uint32_t *d, size_t n)
{
    if ((a & 3u) || (n & 3u)) { puts("FAIL: unaligned flash write"); exit(1); }
    uint8_t *p = at(a, n);
    const uint8_t *s = (const uint8_t *)d;
    for (size_t i = 0; i < n; i += 4) {
        if (cut()) { for (int k = 0; k < 4; k++) p[i + k] &= (uint8_t)(s[i + k] | rnd()); return false; } /* torn */
        for (int k = 0; k < 4; k++) p[i + k] &= s[i + k];
        writes++;
    }
    return true;
}
uint32_t ESPShim::getSketchSize() { return sketch_size; }

#include "../../runtime/examples/tinyscan_basic/tinyscan_basic.ino"

int main()
{
    static int32_t cur[TS_RETAIN_MAX], got[TS_RETAIN_MAX], prev[TS_RETAIN_MAX];
    uint16_t n = 3;
    uint32_t key = 0xABCDu;
    long round, cuts = 0;
    int have = 0;
    memset(flash, 0xFF, sizeof flash);
    for (int i = 0; i <= E2END; i++) EEPROM.mem[i] = (uint8_t)(i * 7);
    if (EEPROM_TOTAL > 4096) { puts("FAIL: more than the core's 4096-byte EEPROM"); return 1; }
    long ew = EEPROM.writes;
    rt_setup();
    if (rt_banks != 8u || rt_base != FS - AREA) { puts("FAIL: the log is not in the 8 sectors below the FS"); return 1; }
    if (ts_hal_retain_load(got, n, key) != 0) { puts("FAIL: empty flash gave a value"); return 1; }
    for (round = 0; round < 20000; round++) {
        if (round % 4000 == 3999) { n = (uint16_t)(1 + rnd() % TS_RETAIN_MAX); key++; have = 0; }
        for (uint16_t i = 0; i < n; i++) cur[i] = (int32_t)(round * 13 + i * 1000003);
        budget = (rnd() % 6 == 0) ? (long)(1 + rnd() % (RT_SIZE(n) / 4 + 2)) : -1;
        int r = ts_hal_retain_save(cur, n, key);
        int was_cut = budget == 0;
        budget = -1;
        int ok = ts_hal_retain_load(got, n, key);
        if (!was_cut) {
            if (r != 0 || !ok || memcmp(got, cur, 4u * n)) { printf("FAIL: round %ld: a save did not read back\n", round); return 1; }
            memcpy(prev, cur, sizeof cur);
            have = 1;
        } else {
            cuts++;
            if (ok && memcmp(got, cur, 4u * n) && memcmp(got, prev, 4u * n)) { printf("FAIL: round %ld: garbage after a cut\n", round); return 1; }
            if (!ok && have) { printf("FAIL: round %ld: a cut lost the previous value\n", round); return 1; }
            if (ok && !memcmp(got, cur, 4u * n)) memcpy(prev, cur, sizeof cur);
        }
        if (ts_hal_retain_load(got, n, key + 1) != 0) { puts("FAIL: another key gave a value"); return 1; }
    }
    if (EEPROM.writes != ew) { puts("FAIL: a retain save wrote the program's EEPROM"); return 1; }
    long lo = sector_erases[0], hi = sector_erases[0];
    for (int i = 1; i < 8; i++) { if (sector_erases[i] < lo) lo = sector_erases[i]; if (sector_erases[i] > hi) hi = sector_erases[i]; }
    if (hi - lo > 2 + hi / 8) { printf("FAIL: uneven wear: %ld to %ld erases per sector\n", lo, hi); return 1; }
    sketch_size = FS - AREA + 1u; /* a sketch that reaches the log: no retained values */
    rt_setup();
    if (rt_banks != 0 || ts_hal_retain_save(cur, n, key) == 0 || ts_hal_retain_load(got, n, key) != 0) { puts("FAIL: log used over the sketch"); return 1; }
    printf("ok: %ld saves, %ld power cuts, %ld erases (%.1f saves per erase, %ld..%ld per sector)\n",
           round, cuts, erases, (double)round / (double)(erases ? erases : 1), lo, hi);
    return 0;
}
