/*
 * tsrun - run a TinyScan image on the host and print a variable trace.
 *
 *   tsrun prog.tsb [-n cycles] [-s stimulus.txt] [-d dt_ms] [-p cycle]...
 *
 * -p c: a power cycle before cycle c: retained variables are saved, then the
 * program restarts (init, printed as cycle c, then c+1 …). Retained values
 * are kept in memory.
 * stimulus lines:  <cycle> <DI|AI> <chan> <value>   (applied before that
 * cycle; cycle 0 is the init section). Output: one line per section run,
 * "<cycle> <status> v0 v1 ...".
 */
#include "tinyscan.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_IMG 65535
static uint8_t img[MAX_IMG];
static int32_t vars[4096];
static int32_t stack[255];
static int32_t in_di[256], in_ai[256];

int32_t ts_hal_read(uint8_t kind, uint8_t chan) { return kind == TS_IO_DI ? in_di[chan] : in_ai[chan]; }
void ts_hal_write(uint8_t kind, uint8_t chan, int32_t value) { (void)kind; (void)chan; (void)value; }
void ts_hal_pwm(uint8_t chan, int32_t duty, int32_t freq) { (void)chan; (void)duty; (void)freq; }

static int32_t kept[TS_RETAIN_MAX];
static uint16_t kept_n;
static uint32_t kept_key;
int ts_hal_retain_load(int32_t *cells, uint16_t n, uint32_t key)
{
    if (!kept_n || n != kept_n || key != kept_key) return 0;
    memcpy(cells, kept, 4u * n);
    return 1;
}
int ts_hal_retain_save(const int32_t *cells, uint16_t n, uint32_t key)
{
    if (n > TS_RETAIN_MAX) return -1;
    memcpy(kept, cells, 4u * n);
    kept_n = n;
    kept_key = key;
    return 0;
}

typedef struct { long cyc; int kind; int chan; long val; } stim_t;

int main(int argc, char **argv)
{
    const char *path = NULL, *spath = NULL;
    long ncyc = 10, dt = -1, i, ns = 0, si, power[16];
    int np = 0, pi;
    stim_t *st = NULL;
    FILE *f;
    size_t len;
    ts_vm_t vm;
    ts_mem_t mem;
    int r;

    for (i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "-n") && i + 1 < argc) ncyc = atol(argv[++i]);
        else if (!strcmp(argv[i], "-s") && i + 1 < argc) spath = argv[++i];
        else if (!strcmp(argv[i], "-d") && i + 1 < argc) dt = atol(argv[++i]);
        else if (!strcmp(argv[i], "-p") && i + 1 < argc && np < 16) power[np++] = atol(argv[++i]);
        else path = argv[i];
    }
    if (!path) { fprintf(stderr, "usage: tsrun prog.tsb [-n cycles] [-s stimulus] [-d dt]\n"); return 2; }
    f = fopen(path, "rb");
    if (!f) { perror(path); return 2; }
    len = fread(img, 1, sizeof img, f);
    fclose(f);

    if (spath) {
        char line[128], k[8];
        f = fopen(spath, "r");
        if (!f) { perror(spath); return 2; }
        while (fgets(line, sizeof line, f)) {
            stim_t s;
            if (sscanf(line, "%ld %7s %d %ld", &s.cyc, k, &s.chan, &s.val) != 4) continue;
            s.kind = !strcmp(k, "DI") ? TS_IO_DI : TS_IO_AI;
            if (s.chan < 0 || s.chan > 255) continue;
            st = realloc(st, sizeof(stim_t) * (size_t)(ns + 1));
            st[ns++] = s;
        }
        fclose(f);
    }

    memset(&mem, 0, sizeof mem);
    mem.vars = vars; mem.vars_max = 4096;
    mem.stack = stack; mem.stack_max = 255;
    memset(mem.n_ch, 255, sizeof mem.n_ch);
    r = ts_load(&vm, &mem, img, (uint16_t)len);
    if (r != TS_OK) { printf("load error %d\n", r); return 1; }
    if (dt < 0) dt = vm.cycle_ms;

    for (i = 0; i <= ncyc; i++) {
        uint16_t v;
        int boot = i == 0;
        for (pi = 0; pi < np; pi++)
            if (power[pi] == i) { ts_retain_save(&vm); boot = 1; }
        for (si = 0; si < ns; si++)
            if (st[si].cyc == i) {
                if (st[si].kind == TS_IO_DI) in_di[st[si].chan] = (int32_t)st[si].val;
                else in_ai[st[si].chan] = (int32_t)st[si].val;
            }
        r = boot ? ts_reset(&vm) : ts_cycle(&vm, (uint16_t)dt);
        printf("%ld %d", i, r);
        for (v = 0; v < vm.n_vars; v++) printf(" %ld", (long)vars[v]);
        printf("\n");
    }
    free(st);
    return 0;
}
