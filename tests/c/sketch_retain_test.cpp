/*
 * The Arduino sketch's EEPROM ring for retained variables, on the host with
 * simulated EEPROM and power cuts (any write may be the last). After every
 * cut, the value read back must be the last one saved or the one being
 * saved: never garbage, never an older one. Also checks that the ring stays
 * out of the program's area.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "Arduino.h"
#include "EEPROM.h"
SerialShim Serial;
EEPROMShim EEPROM;
unsigned long millis(void) { return 0; }
unsigned long micros(void) { return 0; }
void EEPROMShim::check(int a) { if (a < 0 || a > E2END) { printf("FAIL: EEPROM address %d\n", a); exit(1); } }
#include "../../runtime/examples/tinyscan_basic/tinyscan_basic.ino"

int main()
{
    int32_t cur[TS_RETAIN_MAX], got[TS_RETAIN_MAX], prev[TS_RETAIN_MAX];
    uint8_t progcopy[EEPROM_SIZE];
    uint16_t n = 3;
    uint32_t key = 0xABCDu;
    long round, cuts = 0;
    unsigned rng = 1;
    int have = 0;
    memset(EEPROM.mem, 0xFF, sizeof EEPROM.mem);
    for (int i = 0; i < EEPROM_SIZE; i++) EEPROM.mem[i] = (uint8_t)(i * 7);
    memcpy(progcopy, EEPROM.mem, EEPROM_SIZE);
    if (RT_SLOTS < 2) { puts("FAIL: no room for retained values"); return 1; }
    if (ts_hal_retain_load(got, n, key) != 0) { puts("FAIL: empty EEPROM gave a value"); return 1; }
    for (round = 0; round < 20000; round++) {
        rng = rng * 1103515245u + 12345u;
        if (round % 4000 == 3999) { n = (uint16_t)(1 + (rng >> 8) % TS_RETAIN_MAX); key++; have = 0; }
        for (uint16_t i = 0; i < n; i++) cur[i] = (int32_t)(round * 13 + i * 1000003);
        EEPROM.budget = ((rng >> 4) % 6 == 0) ? (long)((rng >> 12) % (16 + 4 * n)) : -1;
        int r = ts_hal_retain_save(cur, n, key);
        int was_cut = EEPROM.budget == 0;
        EEPROM.budget = -1;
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
    if (memcmp(progcopy, EEPROM.mem, EEPROM_SIZE)) { puts("FAIL: the program area was written"); return 1; }
    printf("ok: %ld saves, %ld power cuts, %u slots of %u bytes, %ld byte writes (%.1f per save)\n",
           round, cuts, (unsigned)RT_SLOTS, (unsigned)RT_SLOT, EEPROM.writes, (double)EEPROM.writes / (double)round);
    return 0;
}
