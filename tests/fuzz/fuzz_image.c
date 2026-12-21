/*
 * Fuzz the VM with arbitrary bytecode images: ts_load (header checks and
 * verifier), then ts_reset and scan cycles with forces.
 *
 * Invariants checked (beyond ASan/UBSan): the VM only touches the buffers it
 * was given, only reads/writes IO channels that exist, and every cycle ends.
 * Input: 1 byte of options, then the image; the CRC is recomputed so the
 * fuzzer gets past it to the verifier and interpreter.
 */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "tinyscan.h"

#define VARS 64
#define STACK 8
static const uint8_t N_CH[TS_IO_KINDS] = { 3, 3, 2, 2, 2 };

#define CHECK(c) do { if (!(c)) __builtin_trap(); } while (0)

int32_t ts_hal_read(uint8_t kind, uint8_t ch)
{
    CHECK((kind == TS_IO_DI || kind == TS_IO_AI) && ch < N_CH[kind]);
    return kind == TS_IO_DI ? (int32_t)(ch & 1) : (int32_t)(ch * 1000 - 7);
}

void ts_hal_pwm(uint8_t ch, int32_t duty, int32_t freq)
{
    CHECK(ch < N_CH[TS_IO_PWM]);
    (void)duty; (void)freq;
}

void ts_hal_write(uint8_t kind, uint8_t ch, int32_t v)
{
    CHECK((kind == TS_IO_DO || kind == TS_IO_AO) && ch < N_CH[kind]);
    if (kind == TS_IO_DO) CHECK(v == 0 || v == 1);
}

int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size)
{
    if (size < 1 || size > 4096) return 0;
    uint8_t opt = data[0];
    size_t len = size - 1;
    /* exact-size heap buffers: any overrun is caught by ASan */
    uint8_t *img = malloc(len ? len : 1);
    int32_t *vars = malloc(sizeof(int32_t) * VARS);
    int32_t *stack = malloc(sizeof(int32_t) * STACK);
    memcpy(img, data + 1, len);
    if (len >= TS_HEADER_SIZE + TS_CRC_SIZE && (opt & 1)) {
        img[0] = 'T'; img[1] = 'S'; img[2] = TS_IMAGE_VERSION;
        uint32_t c = ts_crc32(img, (uint32_t)(len - TS_CRC_SIZE));
        memcpy(img + len - TS_CRC_SIZE, &c, 4); /* little endian host */
    }
    ts_mem_t mem = { vars, VARS, stack, STACK, { N_CH[0], N_CH[1], N_CH[2], N_CH[3], N_CH[4] } };
    ts_vm_t vm;
    if (ts_load(&vm, &mem, img, (uint16_t)len) == TS_OK) {
        CHECK(vm.n_vars <= VARS);
        ts_reset(&vm);
        for (int i = 0; i < 64; i++) {
            if (i == 5) ts_force(&vm, (uint16_t)(opt % VARS), 0x7fffffff);
            if (i == 9) ts_force(&vm, (uint16_t)((opt >> 2) % VARS), (int32_t)0x80000000);
            if (i == 30) ts_unforce(&vm, 0xFFFF);
            /* dt includes the largest step the scheduler can pass */
            ts_cycle(&vm, (uint16_t)(i % 7 == 0 ? 0xFFFF : (opt & 0x80 ? 1000 : 10)));
        }
        ts_safe_outputs(&vm);
    }
    free(img); free(vars); free(stack);
    return 0;
}
