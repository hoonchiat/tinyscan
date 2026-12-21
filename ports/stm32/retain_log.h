/*
 * Retained variables kept in NOR flash: a log of records in a ring of pages.
 *
 * A save appends a record; when a page is full, the next page is erased and
 * used. The newest valid record wins, so a power cut during a save leaves the
 * one before. Many records per erase, spread over all the pages, make the
 * flash last.
 *
 * Record (offsets in bytes): tag u16 (written last), n u16, seq u32, key u32,
 * n cells, crc32 of bytes 2 .. 12 + 4n.
 *
 * The includer defines, before including this file:
 *   RT_BASE  address of the first page     RT_PAGE  page size (bytes)
 *   RT_PAGES number of pages (>= 2)
 *   int  rt_begin(void)   unlock the flash (0 = ok)   void rt_end(void)  lock
 *   int  rt_prog16(uintptr_t addr, uint16_t v)  program a half-word, 0 = ok
 *   int  rt_erase(uintptr_t page_addr)          erase a page, 0 = ok
 * and reads the flash as memory. ts_crc32 and TS_RETAIN_MAX come from
 * tinyscan.h.
 */
#ifndef RETAIN_LOG_H
#define RETAIN_LOG_H

#define RT_TAG 0x5254u
#define RT_SIZE(n) (16u + 4u * (uint32_t)(n))

typedef struct { uintptr_t addr; uint32_t seq, page, free_off; int found; } rt_best_t;

static uint16_t rt_rd16(uintptr_t a) { return *(const volatile uint16_t *)a; }
static uint32_t rt_rd32(uintptr_t a) { return (uint32_t)rt_rd16(a) | ((uint32_t)rt_rd16(a + 2u) << 16); }

/* Walk one page: note its newest valid record; return the offset where
 * nothing is written yet (RT_PAGE when the page is full or damaged). */
static uint32_t rt_walk(uint32_t page, rt_best_t *b)
{
    uintptr_t base = RT_BASE + page * RT_PAGE;
    uint32_t o = 0;
    while (o + 16u <= RT_PAGE) {
        uintptr_t a = base + o;
        uint16_t tag = rt_rd16(a), n = rt_rd16(a + 2u);
        if (tag == 0xFFFFu && n == 0xFFFFu) return o;
        if (n > TS_RETAIN_MAX || o + RT_SIZE(n) > RT_PAGE) return RT_PAGE;
        if (tag == RT_TAG && ts_crc32((const uint8_t *)(a + 2u), 10u + 4u * n) == rt_rd32(a + 12u + 4u * n)) {
            uint32_t seq = rt_rd32(a + 4u);
            if (!b->found || (int32_t)(seq - b->seq) > 0) { b->found = 1; b->seq = seq; b->addr = a; b->page = page; }
        }
        o += RT_SIZE(n);
    }
    return RT_PAGE;
}

/* The newest record, and where the next one goes in its page. */
static rt_best_t rt_scan(void)
{
    rt_best_t b;
    uint32_t p, f;
    memset(&b, 0, sizeof b);
    for (p = 0; p < RT_PAGES; p++) {
        f = rt_walk(p, &b);
        if (b.found && b.page == p) b.free_off = f;
    }
    if (!b.found) b.free_off = rt_walk(0, &b); /* nothing valid: start in page 0 */
    return b;
}

static int rt_load(int32_t *cells, uint16_t n, uint32_t key)
{
    rt_best_t b = rt_scan();
    uint16_t i;
    if (!b.found || rt_rd16(b.addr + 2u) != n || rt_rd32(b.addr + 8u) != key) return 0;
    for (i = 0; i < n; i++) cells[i] = (int32_t)rt_rd32(b.addr + 12u + 4u * i);
    return 1;
}

static int rt_save(const int32_t *cells, uint16_t n, uint32_t key)
{
    static uint8_t rec[16u + 4u * TS_RETAIN_MAX];
    rt_best_t b;
    uintptr_t a;
    uint32_t page, off, i, size = RT_SIZE(n), c;
    int r;
    if (n > TS_RETAIN_MAX || RT_PAGES < 2u) return -1;
    b = rt_scan();
    page = b.page;
    off = b.free_off;
    if ((r = rt_begin()) != 0) return r;
    if (off + size > RT_PAGE) { /* page full: erase the next one and go on there */
        page = (page + 1u) % RT_PAGES;
        off = 0;
        r = rt_erase(RT_BASE + page * RT_PAGE);
    }
    rec[0] = 0xFF; rec[1] = 0xFF;
    rec[2] = (uint8_t)n; rec[3] = (uint8_t)(n >> 8);
    c = b.found ? b.seq + 1u : 1u;
    for (i = 0; i < 4u; i++) { rec[4 + i] = (uint8_t)(c >> (8u * i)); rec[8 + i] = (uint8_t)(key >> (8u * i)); }
    for (i = 0; i < 4u * n; i++) rec[12 + i] = (uint8_t)((uint32_t)cells[i / 4u] >> (8u * (i % 4u)));
    c = ts_crc32(rec + 2, 10u + 4u * n);
    for (i = 0; i < 4u; i++) rec[12 + 4u * n + i] = (uint8_t)(c >> (8u * i));
    a = RT_BASE + page * RT_PAGE + off;
    for (i = 2; i < size && !r; i += 2u) r = rt_prog16(a + i, (uint16_t)(rec[i] | (rec[i + 1u] << 8)));
    if (!r) r = rt_prog16(a, RT_TAG); /* the record counts from now on */
    rt_end();
    return r;
}

#endif
