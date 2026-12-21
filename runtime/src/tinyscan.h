/*
 * TinyScan VM - a small scan-cycle bytecode interpreter for microcontrollers.
 *
 * The VM never allocates memory: the port hands it the buffers it may use
 * (see ts_mem_t). Bytecode is produced by the TinyScan compiler (ide/js).
 *
 */
#ifndef TINYSCAN_H
#define TINYSCAN_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define TS_IMAGE_VERSION 1u
#define TS_HEADER_SIZE   16u
#define TS_IO_ENTRY_SIZE 4u
#define TS_CRC_SIZE      4u

/* IO slot kinds (also used in the image's IO map). */
enum {
    TS_IO_DI = 0, /* digital input  -> bool input  */
    TS_IO_DO = 1, /* digital output <- bool output */
    TS_IO_AI = 2, /* analog input   -> int input   */
    TS_IO_AO = 3, /* analog output  <- int output  */
    TS_IO_KINDS = 4
};

/* Result / fault codes. Keep in sync with ide/js/opcodes.js. */
enum {
    TS_OK = 0,
    TS_E_MAGIC = 1,    /* not a TinyScan image                 */
    TS_E_VERSION = 2,  /* image version not supported          */
    TS_E_SIZE = 3,     /* lengths inconsistent / too big       */
    TS_E_CRC = 4,      /* checksum mismatch                    */
    TS_E_VARS = 5,     /* needs more variable slots than given */
    TS_E_STACK = 6,    /* needs more stack than given          */
    TS_E_CODE = 7,     /* bytecode failed verification         */
    TS_E_IO = 8,       /* IO map invalid for this board        */
    TS_E_RUNTIME = 9,  /* stack fault while running            */
    TS_E_NOPROG = 10,  /* no valid program loaded              */
    TS_E_ARG = 11,     /* bad argument / request               */
    TS_E_LOCKED = 12   /* changes refused: device is protected */
};

/* Opcodes. Operands follow the opcode, little endian. */
enum {
    OP_END = 0x00,
    OP_PUSH0 = 0x01, OP_PUSH1 = 0x02,
    OP_PUSH8 = 0x03,  /* i8  */
    OP_PUSH16 = 0x04, /* i16 */
    OP_PUSH32 = 0x05, /* i32 */
    OP_LOAD = 0x06,   /* u8 slot  */
    OP_LOADW = 0x07,  /* u16 slot */
    OP_STORE = 0x08,  /* u8 slot  */
    OP_STOREW = 0x09, /* u16 slot */

    OP_ADD = 0x10, OP_SUB = 0x11, OP_MUL = 0x12, OP_DIV = 0x13,
    OP_MOD = 0x14, OP_NEG = 0x15, OP_BAND = 0x16, OP_BOR = 0x17,
    OP_BXOR = 0x18, OP_BNOT = 0x19, OP_SHL = 0x1A, OP_SHR = 0x1B,
    OP_NOT = 0x1C,

    OP_EQ = 0x20, OP_NE = 0x21, OP_LT = 0x22, OP_LE = 0x23,
    OP_GT = 0x24, OP_GE = 0x25,

    OP_JMP = 0x28, /* i16, relative to next instruction, must be >= 0 */
    OP_JZ = 0x29,  /* i16, pops condition                             */

    OP_MIN = 0x30, OP_MAX = 0x31, OP_ABS = 0x32, OP_CLAMP = 0x33,

    OP_RISE = 0x38,  /* u16 slot (1 slot)         */
    OP_FALL = 0x39,  /* u16 slot (1 slot)         */
    OP_TON = 0x3A,   /* u16 slot (2 slots: et, flags) */
    OP_TOF = 0x3B,   /* u16 slot (2 slots)        */
    OP_BLINK = 0x3C  /* u16 slot (2 slots)        */
};

/* Memory the port gives to the VM. */
typedef struct {
    int32_t *vars;
    uint16_t vars_max;
    int32_t *stack;
    uint8_t stack_max;
    uint8_t n_ch[TS_IO_KINDS]; /* channels available per IO kind */
} ts_mem_t;

#ifndef TS_MAX_FORCES
#define TS_MAX_FORCES 8
#endif

typedef struct {
    ts_mem_t mem;
    const uint8_t *img;
    uint16_t img_len;
    uint16_t cycle_ms;
    uint16_t n_vars;
    uint8_t n_io;
    uint8_t loaded;
    uint16_t io_off, init_off, init_len, loop_off, loop_len;
    uint8_t fault;     /* TS_OK or TS_E_RUNTIME */
    uint16_t fault_pc;
    uint8_t n_forces;
    struct { uint16_t var; int32_t val; } forces[TS_MAX_FORCES];
} ts_vm_t;

/*
 * Port hooks, implemented once per board.
 * read : DI must return 0/1 (anything non-zero is treated as 1), AI raw value.
 * write: DO gets 0/1, AO gets the int value.
 */
int32_t ts_hal_read(uint8_t kind, uint8_t chan);
void ts_hal_write(uint8_t kind, uint8_t chan, int32_t value);

/* Verify an image and bind it to the VM. The image must stay valid. */
int ts_load(ts_vm_t *vm, const ts_mem_t *mem, const uint8_t *img, uint16_t len);
/* Clear variables, read inputs, run the init section, write outputs. */
int ts_reset(ts_vm_t *vm);
/* One scan: read inputs, run loop, write outputs. dt_ms = time since last. */
int ts_cycle(ts_vm_t *vm, uint16_t dt_ms);
/* Drive every mapped output to 0 / false. */
void ts_safe_outputs(ts_vm_t *vm);

int ts_force(ts_vm_t *vm, uint16_t var, int32_t val);
int ts_unforce(ts_vm_t *vm, uint16_t var); /* 0xFFFF = all */

uint32_t ts_crc32(const uint8_t *p, uint32_t n);

#ifdef __cplusplus
}
#endif
#endif
