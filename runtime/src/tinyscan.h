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

/* Version 3 (TinyScan 1.1) adds arrays, for loops and retained variables;
 * version 2 images (1.0) still load. */
#define TS_IMAGE_VERSION 3u
#define TS_IMAGE_VERSION_MIN 2u
#define TS_HEADER_SIZE   16u
#define TS_EXT_SIZE      12u /* v3, after the header: retain base, count, skip, 0 (u16 each), key (u32) */
#define TS_IO_ENTRY_SIZE 4u
#define TS_CRC_SIZE      4u

/*
 * Build options. Turn off what a small chip doesn't need: the loader then
 * refuses programs that use it (TS_E_FEATURE), and the code is left out.
 *   TS_CFG_INT64  int64 / uint64 values
 *   TS_CFG_FLOAT  float (32-bit IEEE) values
 *   TS_CFG_DOUBLE double (64-bit IEEE) values; off on AVR, whose double is 32-bit
 *   TS_CFG_MATH   sqrt, sin, pow … (needs FLOAT or DOUBLE; uses libm)
 */
#ifndef TS_CFG_INT64
#define TS_CFG_INT64 1
#endif
#ifndef TS_CFG_FLOAT
#define TS_CFG_FLOAT 1
#endif
#ifndef TS_CFG_DOUBLE
#if defined(__AVR__)
#define TS_CFG_DOUBLE 0
#else
#define TS_CFG_DOUBLE 1
#endif
#endif
#ifndef TS_CFG_MATH
#define TS_CFG_MATH (TS_CFG_FLOAT || TS_CFG_DOUBLE)
#endif

/* Deepest chain of function calls (each level costs 6 bytes of C stack). */
#ifndef TS_CALL_MAX
#define TS_CALL_MAX 8
#endif
/* Most instructions one section may execute, calls included. The compiler
 * keeps programs far below this; it stops a crafted image from stalling the
 * scan. The simulator uses the same limit. */
#ifndef TS_STEP_MAX
#define TS_STEP_MAX 1000000ul
#endif

/* Most retained cells a program may have (32-bit cells; int64/double take
 * two). The port's ts_hal_retain_* hooks must hold this many. */
#ifndef TS_RETAIN_MAX
#if defined(__AVR__)
#define TS_RETAIN_MAX 16u
#else
#define TS_RETAIN_MAX 64u
#endif
#endif

/* Feature bits: image header byte 13 (what the program needs) and INFO. */
#define TS_F_INT64  0x01u
#define TS_F_FLOAT  0x02u
#define TS_F_DOUBLE 0x04u
#define TS_F_MATH   0x08u
#define TS_FEATURES ((TS_CFG_INT64 ? TS_F_INT64 : 0u) | (TS_CFG_FLOAT ? TS_F_FLOAT : 0u) | \
                     (TS_CFG_DOUBLE ? TS_F_DOUBLE : 0u) | (TS_CFG_MATH ? TS_F_MATH : 0u))

/* IO slot kinds (also used in the image's IO map). */
enum {
    TS_IO_DI = 0, /* digital input  -> bool input  */
    TS_IO_DO = 1, /* digital output <- bool output */
    TS_IO_AI = 2, /* analog input   -> int input   */
    TS_IO_AO = 3, /* analog output  <- int output  */
    TS_IO_PWM = 4, /* PWM output    <- pwm output: slots duty (0..1000), frequency (Hz) */
    TS_IO_KINDS = 5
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
    TS_E_LOCKED = 12,  /* changes refused: device is protected */
    TS_E_FEATURE = 13, /* program needs a feature built out    */
    TS_E_RETAIN = 14   /* more retained cells than TS_RETAIN_MAX */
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
    OP_PUSH64 = 0x0A, /* 8 bytes -> 2 cells (low word first, high word on top) */
    OP_LOAD2 = 0x0B,  /* u16 slot: 64-bit value in slot, slot+1 */
    OP_STORE2 = 0x0C, /* u16 slot */
    OP_DROP = 0x0D,   /* u8 n: discard n cells */

    OP_ADD = 0x10, OP_SUB = 0x11, OP_MUL = 0x12, OP_DIV = 0x13,
    OP_MOD = 0x14, OP_NEG = 0x15, OP_BAND = 0x16, OP_BOR = 0x17,
    OP_BXOR = 0x18, OP_BNOT = 0x19, OP_SHL = 0x1A, OP_SHR = 0x1B,
    OP_NOT = 0x1C,

    OP_EQ = 0x20, OP_NE = 0x21, OP_LT = 0x22, OP_LE = 0x23,
    OP_GT = 0x24, OP_GE = 0x25,

    OP_JMP = 0x28, /* i16, relative to next instruction, must be >= 0 */
    OP_JZ = 0x29,  /* i16, pops condition                             */
    OP_JBACK = 0x2A, /* u16 distance back from the next instruction (for loops) */

    OP_MIN = 0x30, OP_MAX = 0x31, OP_ABS = 0x32, OP_CLAMP = 0x33,

    OP_RISE = 0x38,  /* u16 slot (1 slot)         */
    OP_FALL = 0x39,  /* u16 slot (1 slot)         */
    OP_TON = 0x3A,   /* u16 slot (2 slots: et, flags) */
    OP_TOF = 0x3B,   /* u16 slot (2 slots)        */
    OP_BLINK = 0x3C, /* u16 slot (2 slots)        */

    OP_XBIN = 0x40, /* u8 type<<5 | op (TS_X*): a b -> r                 */
    OP_XUN = 0x41,  /* u8 type<<5 | op (TS_U*): a -> r                   */
    OP_CVT = 0x42,  /* u8 from<<4 | to: convert between value types      */
    OP_CALL = 0x43, /* u8 function index; a function may only call lower ones */
    /* Arrays: u16 base slot, u16 element count. The index (int) is popped
     * first for LDX, below the value for STX. Out of range: LDX gives 0,
     * STX does nothing. ...2: elements of two cells. */
    OP_LDX = 0x44, OP_STX = 0x45, OP_LDX2 = 0x46, OP_STX2 = 0x47
};

/* Value types of XBIN/XUN/CVT. 64-bit types use two cells / slots. */
enum { TS_T_I32 = 0, TS_T_U32 = 1, TS_T_I64 = 2, TS_T_U64 = 3, TS_T_F32 = 4, TS_T_F64 = 5, TS_T_N = 6 };
#define TS_T_CELLS(t) ((t) == TS_T_I64 || (t) == TS_T_U64 || (t) == TS_T_F64 ? 2u : 1u)

/* XBIN operations. EQ..GE give a bool (one cell). */
enum {
    TS_XADD, TS_XSUB, TS_XMUL, TS_XDIV, TS_XMOD, TS_XBAND, TS_XBOR, TS_XBXOR, TS_XSHL, TS_XSHR,
    TS_XEQ, TS_XNE, TS_XLT, TS_XLE, TS_XGT, TS_XGE, TS_XMIN, TS_XMAX, TS_XPOW, TS_XATAN2, TS_XN
};
/* XUN operations. */
enum {
    TS_UNEG, TS_UABS, TS_UBNOT, TS_USQRT, TS_USIN, TS_UCOS, TS_UTAN, TS_UASIN, TS_UACOS, TS_UATAN,
    TS_UEXP, TS_ULN, TS_ULOG10, TS_UFLOOR, TS_UCEIL, TS_UROUND, TS_UTRUNC, TS_UN
};

/* Memory the port gives to the VM. */
typedef struct {
    int32_t *vars;
    uint16_t vars_max;
    int32_t *stack;
    uint8_t stack_max;
    uint8_t n_ch[TS_IO_KINDS]; /* channels available per IO kind (DI DO AI AO PWM) */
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
    uint16_t ftab_off, func_off; /* function length table, first function's code */
    uint8_t n_funcs;
    uint8_t stack_n;   /* stack cells the program may use: its header's need (at least 2) */
    uint8_t fault;     /* TS_OK or TS_E_RUNTIME */
    uint16_t fault_pc;
    uint16_t retain_base, retain_n, retain_skip; /* retained slots; init code skipped when restored */
    uint32_t retain_key, retain_crc;              /* layout key; CRC of the cells last saved */
    uint8_t retain_valid;                         /* retain_crc is what storage holds */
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
/* PWM output: duty 0..1000 (0.1 % steps, clamp other values), frequency in
 * Hz (0 = the port's default). Called at the end of every scan; reconfigure
 * the timer only when the frequency changes. Ports without PWM channels
 * define it empty. */
void ts_hal_pwm(uint8_t chan, int32_t duty, int32_t freq_hz);

/*
 * Retained variables. load: copy the n cells saved under `key` into cells and
 * return 1, or return 0 (nothing saved, or saved for another key: the
 * program's initial values are used). save: keep n cells under key, return
 * 0 on success. n <= TS_RETAIN_MAX. Ports without storage: load returns 0,
 * save does nothing.
 */
int ts_hal_retain_load(int32_t *cells, uint16_t n, uint32_t key);
int ts_hal_retain_save(const int32_t *cells, uint16_t n, uint32_t key);

/* Verify an image and bind it to the VM. The image must stay valid. */
int ts_load(ts_vm_t *vm, const ts_mem_t *mem, const uint8_t *img, uint16_t len);
/* Clear variables, restore retained ones, read inputs, run the init
 * section, write outputs. */
int ts_reset(ts_vm_t *vm);
/* The same, but retained variables start at their initial values too. */
int ts_reset_cold(ts_vm_t *vm);
/* Save the retained variables if they changed since the last save (or load).
 * Returns 1 if it saved. Call it now and then, and before a stop. */
int ts_retain_save(ts_vm_t *vm);
/* CRC-32 of the retained cells as they are now. */
uint32_t ts_retain_crc(const ts_vm_t *vm);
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
