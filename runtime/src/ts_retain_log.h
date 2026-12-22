/*
 * Retained variables kept in NOR flash: a log of records in a ring of banks
 * (flash pages or sectors).
 *
 * A save appends a record to the current bank; when the bank is full, the
 * next one is erased and used. The newest valid record wins, so a power cut
 * during a save leaves the one before. Many records per erase, spread over
 * all the banks, make the flash last: with B banks of R records each, a bank
 * is erased once every B x R saves.
 *
 * Record (offsets in bytes): tag u16 (written last), n u16, seq u32, key u32,
 * n cells, crc32 of bytes 2 .. 12 + 4n. All little-endian.
 *
 * The includer defines, before including this file:
 *   RT_BASE   flash address of the first bank   RT_PAGE  bank size (bytes)
 *   RT_PAGES  number of banks (>= 2)            (these may be variables)
 *   int  rt_begin(void)   unlock the flash (0 = ok)    void rt_end(void)  lock
 *   int  rt_prog(uintptr_t addr, const uint8_t *p, uint32_t n)
 *        program n bytes (addr and n even); programming only clears bits.
 *        0 = ok
 *   int  rt_erase(uintptr_t bank_addr)   erase a bank to 0xFF, 0 = ok
 * and either
 *   RT_MAPPED                       the flash can be read as memory, or
 *   void rt_read(uintptr_t addr, void *buf, uint32_t n)   read n bytes.
 * ts_crc32 and TS_RETAIN_MAX come from tinyscan.h.
 */
#ifndef TS_RETAIN_LOG_H
#define TS_RETAIN_LOG_H

#include <string.h>

#define RT_TAG 0x5254u
#define RT_SIZE(n) (16u + 4u * (uint32_t)(n))

typedef struct { uintptr_t addr; uint32_t seq, page, free_off; int found; } rt_best_t;

static uint8_t rt_buf[16u + 4u * TS_RETAIN_MAX]; /* one record */

#ifdef RT_MAPPED
static void rt_read(uintptr_t a, void *buf, uint32_t n) { memcpy(buf, (const void *)a, n); }
#endif
static uint32_t rt_le32(const uint8_t *p) { return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24); }

/* Walk one bank: note its newest valid record; return the offset where
 * nothing is written yet (RT_PAGE when the bank is full or damaged). */
static uint32_t rt_walk(uint32_t page, rt_best_t *b)
{
    uintptr_t base = (uintptr_t)RT_BASE + (uintptr_t)page * RT_PAGE;
    uint32_t o = 0;
    while (o + 16u <= (uint32_t)RT_PAGE) {
        uintptr_t a = base + o;
        uint16_t tag, n;
        rt_read(a, rt_buf, 4u);
        tag = (uint16_t)(rt_buf[0] | (rt_buf[1] << 8));
        n = (uint16_t)(rt_buf[2] | (rt_buf[3] << 8));
        if (tag == 0xFFFFu && n == 0xFFFFu) return o;
        if (n > TS_RETAIN_MAX || o + RT_SIZE(n) > (uint32_t)RT_PAGE) return RT_PAGE;
        if (tag == RT_TAG) {
            rt_read(a, rt_buf, RT_SIZE(n));
            if (ts_crc32(rt_buf + 2, 10u + 4u * n) == rt_le32(rt_buf + 12u + 4u * n)) {
                uint32_t seq = rt_le32(rt_buf + 4);
                if (!b->found || (int32_t)(seq - b->seq) > 0) { b->found = 1; b->seq = seq; b->addr = a; b->page = page; }
            }
        }
        o += RT_SIZE(n);
    }
    return RT_PAGE;
}

/* 1 if n bytes at a are all erased (0xFF). A power cut while a record was
 * programmed (a whole page at once on some chips) or a bank was erased can
 * leave bytes written behind a header that still reads erased: writing a
 * record over them would fail at that same place on every later save. */
static int rt_blank(uintptr_t a, uint32_t n)
{
    uint32_t i;
    rt_read(a, rt_buf, n);
    for (i = 0; i < n; i++) if (rt_buf[i] != 0xFF) return 0;
    return 1;
}

/* The newest record, and where the next one goes in its bank. */
static rt_best_t rt_scan(void)
{
    rt_best_t b;
    uint32_t p, f;
    memset(&b, 0, sizeof b);
    for (p = 0; p < (uint32_t)RT_PAGES; p++) {
        f = rt_walk(p, &b);
        if (b.found && b.page == p) b.free_off = f;
    }
    if (!b.found) b.free_off = rt_walk(0, &b); /* nothing valid: start in bank 0 */
    return b;
}

static int rt_load(int32_t *cells, uint16_t n, uint32_t key)
{
    rt_best_t b;
    uint16_t i;
    if ((uint32_t)RT_PAGES < 2u) return 0;
    b = rt_scan();
    if (!b.found) return 0;
    rt_read(b.addr, rt_buf, 12u);
    if ((uint16_t)(rt_buf[2] | (rt_buf[3] << 8)) != n || rt_le32(rt_buf + 8) != key || n > TS_RETAIN_MAX) return 0;
    rt_read(b.addr, rt_buf, RT_SIZE(n));
    for (i = 0; i < n; i++) cells[i] = (int32_t)rt_le32(rt_buf + 12u + 4u * i);
    return 1;
}

static int rt_save(const int32_t *cells, uint16_t n, uint32_t key)
{
    static const uint8_t tag[2] = { (uint8_t)RT_TAG, (uint8_t)(RT_TAG >> 8) };
    rt_best_t b;
    uintptr_t a;
    uint32_t page, off, i, size = RT_SIZE(n), c;
    int r;
    if (n > TS_RETAIN_MAX || (uint32_t)RT_PAGES < 2u) return -1;
    b = rt_scan();
    page = b.page;
    off = b.free_off;
    if ((r = rt_begin()) != 0) return r;
    if (off + size > (uint32_t)RT_PAGE ||
        !rt_blank((uintptr_t)RT_BASE + (uintptr_t)page * RT_PAGE + off, size)) {
        /* bank full (or its free space damaged): erase the next one and go on there */
        page = (page + 1u) % (uint32_t)RT_PAGES;
        off = 0;
        r = rt_erase((uintptr_t)RT_BASE + (uintptr_t)page * RT_PAGE);
    }
    rt_buf[0] = 0xFF; rt_buf[1] = 0xFF;
    rt_buf[2] = (uint8_t)n; rt_buf[3] = (uint8_t)(n >> 8);
    c = b.found ? b.seq + 1u : 1u;
    for (i = 0; i < 4u; i++) { rt_buf[4 + i] = (uint8_t)(c >> (8u * i)); rt_buf[8 + i] = (uint8_t)(key >> (8u * i)); }
    for (i = 0; i < 4u * n; i++) rt_buf[12 + i] = (uint8_t)((uint32_t)cells[i / 4u] >> (8u * (i % 4u)));
    c = ts_crc32(rt_buf + 2, 10u + 4u * n);
    for (i = 0; i < 4u; i++) rt_buf[12 + 4u * n + i] = (uint8_t)(c >> (8u * i));
    a = (uintptr_t)RT_BASE + (uintptr_t)page * RT_PAGE + off;
    if (!r) r = rt_prog(a + 2u, rt_buf + 2, size - 2u);
    if (!r) r = rt_prog(a, tag, 2u); /* the record counts from now on */
    rt_end();
    return r;
}

#endif
