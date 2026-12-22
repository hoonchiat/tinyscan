/*
 * Power-cut test of the flash log for retained variables
 * (runtime/src/ts_retain_log.h), on the host with simulated NOR flash:
 * programming can only clear bits, erasing sets a bank to 0xFF, and a power
 * cut can stop a save at any half-word, possibly with a torn last write, or
 * leave a bank half erased. After every cut, the value read back must be the
 * last one saved or the one being saved: never garbage, never an older one.
 *
 * Built twice: -DRT_MAPPED reads the flash as memory (STM32, RP2040), and
 * without it through rt_read (ESP8266), with the banks at a flash offset.
 */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "tinyscan.h"

#ifndef PAGE
#define PAGE 1024u
#endif
#ifndef NPAGES
#define NPAGES 4u
#endif
static uint8_t flash[PAGE * NPAGES];
static long budget = -1; /* half-word writes / erases left before the cut; -1 = no cut */
static unsigned rng = 12345u;
static unsigned rnd(void) { rng = rng * 1103515245u + 12345u; return (rng >> 8) & 0xFFFFFFu; }
static long writes, erases, bank_erases[NPAGES], damaged;

#ifdef RT_MAPPED
#define FL(a) ((uint8_t *)(a))                  /* addresses are pointers into flash[] */
#define RT_BASE ((uintptr_t)flash)
#else
#define OFFSET 0x1F8000u                        /* addresses are flash offsets */
#define FL(a) (flash + ((a) - OFFSET))
#define RT_BASE OFFSET
static void rt_read(uintptr_t a, void *buf, uint32_t n)
{
    if (a < OFFSET || a + n > OFFSET + sizeof flash) { puts("FAIL: read outside the area"); exit(1); }
    memcpy(buf, FL(a), n);
}
#endif
#define RT_PAGE PAGE
#define RT_PAGES NPAGES
static int rt_begin(void) { return 0; }
static void rt_end(void) { }
static int cut(void) { return budget == 0 || (budget > 0 && --budget == 0); }
static int prog16(uintptr_t a, uint16_t v)
{
    uint8_t *p = FL(a);
    uint16_t old = (uint16_t)(p[0] | (p[1] << 8)), nw;
    if (a < RT_BASE || a + 2u > RT_BASE + sizeof flash || (a & 1u)) { puts("FAIL: write outside the area"); exit(1); }
    if (cut()) nw = (uint16_t)(old & (v | rnd()));          /* torn: some bits programmed */
    else if ((old & v) != v) { nw = old & v; p[0] = (uint8_t)nw; p[1] = (uint8_t)(nw >> 8); return -1; } /* not erased */
    else { nw = old & v; writes++; }
    p[0] = (uint8_t)nw; p[1] = (uint8_t)(nw >> 8);
    return budget == 0 ? -1 : 0;
}
static int rt_prog(uintptr_t a, const uint8_t *src, uint32_t n)
{
    uint32_t i;
    if ((a & 1u) || (n & 1u)) { puts("FAIL: odd program"); exit(1); }
    for (i = 0; i < n; i += 2u) if (prog16(a + i, (uint16_t)(src[i] | (src[i + 1u] << 8)))) return -1;
    return 0;
}
static int rt_erase(uintptr_t a)
{
    if ((a - RT_BASE) % PAGE) { puts("FAIL: erase not at a bank"); exit(1); }
    if (cut()) { uint32_t i; for (i = 0; i < PAGE; i++) if (rnd() & 1) FL(a)[i] = 0xFF; return -1; } /* half erased */
    memset(FL(a), 0xFF, PAGE);
    erases++;
    bank_erases[(a - RT_BASE) / PAGE]++;
    return 0;
}
#include "ts_retain_log.h"

/* the VM is linked for ts_crc32 only */
int32_t ts_hal_read(uint8_t k, uint8_t c) { (void)k; (void)c; return 0; }
void ts_hal_write(uint8_t k, uint8_t c, int32_t v) { (void)k; (void)c; (void)v; }
void ts_hal_pwm(uint8_t c, int32_t d, int32_t f) { (void)c; (void)d; (void)f; }
int ts_hal_retain_load(int32_t *c, uint16_t n, uint32_t k) { return rt_load(c, n, k); }
int ts_hal_retain_save(const int32_t *c, uint16_t n, uint32_t k) { return rt_save(c, n, k); }

int main(void)
{
    int32_t cur[TS_RETAIN_MAX], got[TS_RETAIN_MAX], prev[TS_RETAIN_MAX];
    uint16_t n = 5, i;
    uint32_t key = 0xC0FFEEu;
    long round, cuts = 0;
    memset(flash, 0xFF, sizeof flash);
    if (rt_load(got, n, key) != 0) { puts("FAIL: empty flash gave a value"); return 1; }
    memset(prev, 0, sizeof prev);
    int have = 0;
    for (round = 0; round < 20000; round++) {
        if (round % 5000 == 4999) n = (uint16_t)(1 + rnd() % TS_RETAIN_MAX), have = 0, key++; /* a new program */
        for (i = 0; i < n; i++) cur[i] = (int32_t)(round * 7 + i);
        budget = (rnd() % 8 == 0) ? (long)(1 + rnd() % (RT_SIZE(n) / 2 + 2)) : -1;
        int r = rt_save(cur, n, key);
        int was_cut = budget == 0;
        budget = -1;
        int ok = rt_load(got, n, key);
        if (!was_cut) {
            if (r != 0 || !ok || memcmp(got, cur, 4u * n)) { printf("FAIL: round %ld: a complete save did not read back\n", round); return 1; }
        } else {
            cuts++;
            if (ok && memcmp(got, cur, 4u * n) && memcmp(got, prev, 4u * n)) { printf("FAIL: round %ld: garbage after a cut\n", round); return 1; }
            if (!ok && have) { printf("FAIL: round %ld: a cut lost the previous value\n", round); return 1; }
            if (ok && !memcmp(got, cur, 4u * n)) memcpy(prev, cur, sizeof cur);
            continue;
        }
        memcpy(prev, cur, sizeof cur);
        have = 1;
        if (rt_load(got, n, key + 1) != 0) { puts("FAIL: another key gave a value"); return 1; }
        if (n > 1 && rt_load(got, (uint16_t)(n - 1), key) != 0) { puts("FAIL: another size gave a value"); return 1; }
        if (round % 97 == 13) { /* a torn page program: bytes written behind a header that reads erased */
            rt_best_t b = rt_scan();
            if (b.found && b.free_off + 16u <= PAGE) { FL(RT_BASE + b.page * PAGE + b.free_off + 8u)[0] = 0x00; /* the key: never 0 here */ damaged++; }
        }
    }
    { /* the ring wears every bank alike */
        long lo = bank_erases[0], hi = bank_erases[0];
        for (i = 1; i < NPAGES; i++) { if (bank_erases[i] < lo) lo = bank_erases[i]; if (bank_erases[i] > hi) hi = bank_erases[i]; }
        if (hi - lo > 2 + hi / 4) { printf("FAIL: uneven wear: %ld to %ld erases per bank\n", lo, hi); return 1; } /* damaged spots move on early */
    }
    if (damaged < 100) { printf("FAIL: only %ld damaged spots were tried\n", damaged); return 1; }
    printf("ok: %ld saves, %ld power cuts, %ld damaged free spots, %ld half-word writes, %ld erases (%.1f saves per erase, %u banks)\n",
           round, cuts, damaged, writes, erases, (double)round / (double)(erases ? erases : 1), (unsigned)NPAGES);
    return 0;
}
