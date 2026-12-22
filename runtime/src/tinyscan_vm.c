/*
 * TinyScan VM core. C99, no heap, no recursion.
 *
 * Values live in 32-bit cells. int64, uint64 and double take two cells (low
 * word first); float is stored as its IEEE bit pattern. Floating point and
 * 64-bit code is only compiled in when the TS_CFG_* options ask for it.
 */
#include "tinyscan.h"
#include <string.h>
#if TS_CFG_FLOAT || TS_CFG_DOUBLE
#include <math.h>
#endif

static uint16_t rd16(const uint8_t *p) { return (uint16_t)(p[0] | (p[1] << 8)); }
static uint32_t rd32(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

uint32_t ts_crc32(const uint8_t *p, uint32_t n)
{
    uint32_t c = 0xFFFFFFFFu;
    while (n--) {
        uint8_t k;
        c ^= *p++;
        for (k = 0; k < 8; k++)
            c = (c >> 1) ^ (0xEDB88320u & (0u - (c & 1u)));
    }
    return ~c;
}

/* Operand size of each opcode, or -1 if the opcode is unknown. */
static int8_t op_size(uint8_t op)
{
    switch (op) {
    case OP_END: case OP_PUSH0: case OP_PUSH1:
    case OP_ADD: case OP_SUB: case OP_MUL: case OP_DIV: case OP_MOD: case OP_NEG:
    case OP_BAND: case OP_BOR: case OP_BXOR: case OP_BNOT: case OP_SHL: case OP_SHR:
    case OP_NOT: case OP_EQ: case OP_NE: case OP_LT: case OP_LE: case OP_GT: case OP_GE:
    case OP_MIN: case OP_MAX: case OP_ABS: case OP_CLAMP:
        return 0;
    case OP_PUSH8: case OP_LOAD: case OP_STORE: case OP_DROP:
    case OP_XBIN: case OP_XUN: case OP_CVT: case OP_CALL:
        return 1;
    case OP_PUSH16: case OP_LOADW: case OP_STOREW: case OP_JMP: case OP_JZ: case OP_JBACK:
    case OP_RISE: case OP_FALL: case OP_TON: case OP_TOF: case OP_BLINK:
    case OP_LOAD2: case OP_STORE2:
        return 2;
    case OP_PUSH32: case OP_LDX: case OP_STX: case OP_LDX2: case OP_STX2:
        return 4;
    case OP_PUSH64:
        return 8;
    default:
        return -1;
    }
}

/* Feature a value type needs, or 0xFF if the type doesn't exist. */
static uint8_t type_feature(uint8_t t)
{
    switch (t) {
    case TS_T_I32: case TS_T_U32: return 0;
    case TS_T_I64: case TS_T_U64: return TS_F_INT64;
    case TS_T_F32: return TS_F_FLOAT;
    case TS_T_F64: return TS_F_DOUBLE;
    default: return 0xFF;
    }
}
#define IS_FLOAT(t) ((t) >= TS_T_F32)

/* Is this XBIN / XUN / CVT operand valid on this build? 0, TS_E_CODE or
 * TS_E_FEATURE. */
static int check_typed(uint8_t op, uint8_t arg)
{
    uint8_t t, o, need;
    if (op == OP_CVT) {
        uint8_t f = arg >> 4, to = arg & 15u;
        uint8_t nf = type_feature(f), nt = type_feature(to);
        if (nf == 0xFF || nt == 0xFF) return TS_E_CODE;
        need = (uint8_t)(nf | nt);
    } else {
        t = arg >> 5;
        o = arg & 31u;
        need = type_feature(t);
        if (need == 0xFF) return TS_E_CODE;
        if (op == OP_XBIN) {
            if (o >= TS_XN) return TS_E_CODE;
            if (IS_FLOAT(t)) {
                if (o >= TS_XBAND && o <= TS_XSHR) return TS_E_CODE;
                if (o >= TS_XPOW) need |= TS_F_MATH;
            } else if (o >= TS_XPOW) return TS_E_CODE;
        } else {
            if (o >= TS_UN) return TS_E_CODE;
            if (IS_FLOAT(t)) {
                if (o == TS_UBNOT) return TS_E_CODE;
                if (o >= TS_USQRT) need |= TS_F_MATH;
            } else if (o >= TS_USQRT) return TS_E_CODE;
        }
    }
    return (need & ~TS_FEATURES) ? TS_E_FEATURE : TS_OK;
}

/* Is `target` the start of an instruction in code[0..len)? (len itself is ok)
 * Only called after the whole section passed the first verify pass. */
static int is_boundary(const uint8_t *code, uint16_t len, uint16_t target)
{
    uint16_t pc = 0;
    while (pc < target && pc < len)
        pc = (uint16_t)(pc + 1 + op_size(code[pc]));
    return pc == target;
}

/*
 * Verify a code section: known opcodes, operands inside the section, slots
 * in range, jumps onto instruction starts, calls only to functions numbered
 * below `max_call`. Calls only go "down", so there is no recursion. Only
 * JBACK jumps backwards (the compiler's for loops, whose count it knows);
 * the TS_STEP_MAX instruction budget ends any scan, whatever the image.
 */
static int verify(const uint8_t *code, uint16_t len, uint16_t n_vars, uint8_t max_call)
{
    uint8_t pass;
    for (pass = 0; pass < 2; pass++) { /* pass 1 also checks jump targets */
        uint16_t pc = 0;
        while (pc < len) {
            uint8_t op = code[pc];
            int8_t sz = op_size(op);
            uint16_t next, arg;
            int r;
            if (sz < 0 || (uint32_t)pc + 1u + (uint32_t)sz > len)
                return TS_E_CODE;
            next = (uint16_t)(pc + 1 + sz);
            arg = sz >= 2 ? rd16(code + pc + 1) : (sz == 1 ? code[pc + 1] : 0);
            switch (op) {
            case OP_LOAD: case OP_STORE: case OP_LOADW: case OP_STOREW: case OP_RISE: case OP_FALL:
                if (arg >= n_vars) return TS_E_CODE;
                break;
            case OP_TON: case OP_TOF: case OP_BLINK: case OP_LOAD2: case OP_STORE2:
                if ((uint32_t)arg + 1u >= n_vars) return TS_E_CODE;
                break;
            case OP_PUSH64:
                if (!(TS_FEATURES & (TS_F_INT64 | TS_F_DOUBLE))) return TS_E_FEATURE;
                break;
            case OP_JMP: case OP_JZ:
                if (arg & 0x8000u || (uint32_t)next + arg > len) return TS_E_CODE;
                if (pass && !is_boundary(code, len, (uint16_t)(next + arg))) return TS_E_CODE;
                break;
            case OP_JBACK:
                if (arg > next) return TS_E_CODE;
                if (pass && !is_boundary(code, len, (uint16_t)(next - arg))) return TS_E_CODE;
                break;
            case OP_LDX: case OP_STX: case OP_LDX2: case OP_STX2: {
                uint32_t n = rd16(code + pc + 3), w = (op == OP_LDX2 || op == OP_STX2) ? 2u : 1u;
                if (n == 0 || (uint32_t)arg + n * w > n_vars) return TS_E_CODE;
                break;
            }
            case OP_XBIN: case OP_XUN: case OP_CVT:
                if ((r = check_typed(op, (uint8_t)arg)) != TS_OK) return r;
                break;
            case OP_CALL:
                if (arg >= max_call) return TS_E_CODE;
                break;
            default:
                break;
            }
            pc = next;
        }
    }
    return TS_OK;
}

/* Where function `f` starts (offset in the image) and how long it is. */
static uint16_t func_at(const ts_vm_t *vm, uint8_t f, uint16_t *len)
{
    uint16_t off = vm->func_off;
    uint8_t i;
    for (i = 0; i < f; i++) off = (uint16_t)(off + rd16(vm->img + vm->ftab_off + 2u * i));
    *len = rd16(vm->img + vm->ftab_off + 2u * f);
    return off;
}

int ts_load(ts_vm_t *vm, const ts_mem_t *mem, const uint8_t *img, uint16_t len)
{
    uint32_t need, total;
    uint16_t i;
    int r;
    memset(vm, 0, sizeof(*vm));
    vm->mem = *mem;
    if (len < TS_HEADER_SIZE + TS_CRC_SIZE) return TS_E_SIZE;
    if (img[0] != 'T' || img[1] != 'S') return TS_E_MAGIC;
    if (img[2] < TS_IMAGE_VERSION_MIN || img[2] > TS_IMAGE_VERSION) return TS_E_VERSION;
    vm->n_io = img[3];
    vm->cycle_ms = rd16(img + 4);
    vm->n_vars = rd16(img + 6);
    vm->init_len = rd16(img + 8);
    vm->loop_len = rd16(img + 10);
    vm->n_funcs = img[14];
    vm->io_off = TS_HEADER_SIZE;
    if (img[2] >= 3) {
        if (len < TS_HEADER_SIZE + TS_EXT_SIZE + TS_CRC_SIZE) return TS_E_SIZE;
        vm->io_off = TS_HEADER_SIZE + TS_EXT_SIZE;
        vm->retain_base = rd16(img + 16);
        vm->retain_n = rd16(img + 18);
        vm->retain_skip = rd16(img + 20);
        vm->retain_key = rd32(img + 24);
        if (rd16(img + 22) != 0) return TS_E_SIZE;
    }
    vm->ftab_off = (uint16_t)(vm->io_off + vm->n_io * TS_IO_ENTRY_SIZE);
    need = (uint32_t)vm->ftab_off + 2u * vm->n_funcs;
    if (need + TS_CRC_SIZE > len) return TS_E_SIZE;
    total = need + vm->init_len + vm->loop_len;
    for (i = 0; i < vm->n_funcs; i++) total += rd16(img + vm->ftab_off + 2u * i);
    if (total + TS_CRC_SIZE != len) return TS_E_SIZE;
    if (rd32(img + len - TS_CRC_SIZE) != ts_crc32(img, (uint32_t)len - TS_CRC_SIZE)) return TS_E_CRC;
    if (img[13] & ~TS_FEATURES) return TS_E_FEATURE;
    if (vm->n_vars > mem->vars_max) return TS_E_VARS;
    if (img[12] > mem->stack_max || img[15] > TS_CALL_MAX) return TS_E_STACK;
    /* the program gets the stack its header asks for, as in the simulator */
    vm->stack_n = img[12] < 2u ? 2u : img[12];
    if (vm->stack_n > mem->stack_max) vm->stack_n = mem->stack_max;
    if (vm->cycle_ms == 0) return TS_E_SIZE;
    if (vm->retain_n > TS_RETAIN_MAX) return TS_E_RETAIN;
    if ((uint32_t)vm->retain_base + vm->retain_n > vm->n_vars || vm->retain_skip > vm->init_len) return TS_E_SIZE;
    for (i = 0; i < vm->n_io; i++) {
        const uint8_t *e = img + vm->io_off + i * TS_IO_ENTRY_SIZE;
        uint32_t slots = e[0] == TS_IO_PWM ? 2u : 1u; /* PWM: duty, frequency */
        if (e[0] >= TS_IO_KINDS || e[1] >= mem->n_ch[e[0]] || rd16(e + 2) + slots > vm->n_vars)
            return TS_E_IO;
    }
    vm->init_off = (uint16_t)need;
    vm->loop_off = (uint16_t)(need + vm->init_len);
    vm->func_off = (uint16_t)(vm->loop_off + vm->loop_len);
    vm->img = img;
    if ((r = verify(img + vm->init_off, vm->init_len, vm->n_vars, vm->n_funcs)) != TS_OK) return r;
    if (!is_boundary(img + vm->init_off, vm->init_len, vm->retain_skip)) return TS_E_CODE;
    if ((r = verify(img + vm->loop_off, vm->loop_len, vm->n_vars, vm->n_funcs)) != TS_OK) return r;
    for (i = 0; i < vm->n_funcs; i++) {
        uint16_t fl, fo = func_at(vm, (uint8_t)i, &fl);
        if ((r = verify(img + fo, fl, vm->n_vars, (uint8_t)i)) != TS_OK) return r;
    }
    vm->img_len = len;
    vm->loaded = 1;
    return TS_OK;
}

/* Wrapping 32-bit arithmetic without signed-overflow undefined behaviour. */
#define U(x) ((uint32_t)(x))
#define S(x) ((int32_t)(x))

static int32_t binop(uint8_t op, int32_t a, int32_t b)
{
    switch (op) {
    case OP_ADD: return S(U(a) + U(b));
    case OP_SUB: return S(U(a) - U(b));
    case OP_MUL: return S(U(a) * U(b));
    case OP_DIV:
        if (b == 0) return 0;
        if (b == -1) return S(0u - U(a));
        return a / b;
    case OP_MOD:
        if (b == 0 || b == -1) return 0;
        return a % b;
    case OP_BAND: return a & b;
    case OP_BOR: return a | b;
    case OP_BXOR: return a ^ b;
    case OP_SHL: return S(U(a) << (b & 31));
    case OP_SHR: /* arithmetic shift, defined for negative values */
        b &= 31;
        return a < 0 ? ~S(U(~a) >> b) : S(U(a) >> b);
    case OP_EQ: return a == b;
    case OP_NE: return a != b;
    case OP_LT: return a < b;
    case OP_LE: return a <= b;
    case OP_GT: return a > b;
    case OP_GE: return a >= b;
    case OP_MIN: return a < b ? a : b;
    default: return a > b ? a : b; /* OP_MAX */
    }
}

/* ---------------------------------------------------------------- typed values */

/* uint32: the same bits as int32, other division, shifts and order. */
static int32_t ubin(uint8_t o, uint32_t a, uint32_t b)
{
    switch (o) {
    case TS_XADD: return S(a + b);
    case TS_XSUB: return S(a - b);
    case TS_XMUL: return S(a * b);
    case TS_XDIV: return b ? S(a / b) : 0;
    case TS_XMOD: return b ? S(a % b) : 0;
    case TS_XBAND: return S(a & b);
    case TS_XBOR: return S(a | b);
    case TS_XBXOR: return S(a ^ b);
    case TS_XSHL: return S(a << (b & 31u));
    case TS_XSHR: return S(a >> (b & 31u));
    case TS_XEQ: return a == b;
    case TS_XNE: return a != b;
    case TS_XLT: return a < b;
    case TS_XLE: return a <= b;
    case TS_XGT: return a > b;
    case TS_XGE: return a >= b;
    case TS_XMIN: return S(a < b ? a : b);
    default: return S(a > b ? a : b);
    }
}

#if TS_CFG_INT64
static uint64_t get64(const int32_t *p) { return (uint64_t)U(p[0]) | ((uint64_t)U(p[1]) << 32); }
static void put64(int32_t *p, uint64_t x) { p[0] = S((uint32_t)x); p[1] = S((uint32_t)(x >> 32)); }
static int64_t s64(uint64_t x) { return x > (uint64_t)INT64_MAX ? -(int64_t)(~x) - 1 : (int64_t)x; }

/* int64 (sgn) or uint64. Writes the result to out, returns its cell count. */
static uint8_t bin64(uint8_t o, uint8_t sgn, uint64_t a, uint64_t b, int32_t *out)
{
    uint64_t r;
    int64_t sa = s64(a), sb = s64(b);
    switch (o) {
    case TS_XADD: r = a + b; break;
    case TS_XSUB: r = a - b; break;
    case TS_XMUL: r = a * b; break;
    case TS_XDIV:
        if (!b) r = 0;
        else if (!sgn) r = a / b;
        else if (sb == -1) r = 0u - a;
        else r = (uint64_t)(sa / sb);
        break;
    case TS_XMOD:
        if (!b) r = 0;
        else if (!sgn) r = a % b;
        else if (sb == -1) r = 0;
        else r = (uint64_t)(sa % sb);
        break;
    case TS_XBAND: r = a & b; break;
    case TS_XBOR: r = a | b; break;
    case TS_XBXOR: r = a ^ b; break;
    case TS_XSHL: r = a << (b & 63u); break;
    case TS_XSHR:
        b &= 63u;
        r = (sgn && sa < 0) ? ~(~a >> b) : a >> b;
        break;
    case TS_XEQ: out[0] = a == b; return 1;
    case TS_XNE: out[0] = a != b; return 1;
    case TS_XLT: out[0] = sgn ? sa < sb : a < b; return 1;
    case TS_XLE: out[0] = sgn ? sa <= sb : a <= b; return 1;
    case TS_XGT: out[0] = sgn ? sa > sb : a > b; return 1;
    case TS_XGE: out[0] = sgn ? sa >= sb : a >= b; return 1;
    case TS_XMIN: r = (sgn ? sa < sb : a < b) ? a : b; break;
    default: r = (sgn ? sa > sb : a > b) ? a : b; break;
    }
    put64(out, r);
    return 2;
}
#endif

#if TS_CFG_FLOAT
/* Results are canonicalised so that every NaN has the same bits everywhere
 * (the simulator must produce identical cells). */
static float getf(const int32_t *p) { float f; memcpy(&f, p, 4); return f; }
static void putf(int32_t *p, float f)
{
    if (f != f) *p = 0x7FC00000;
    else memcpy(p, &f, 4);
}
static uint8_t binf(uint8_t o, float a, float b, int32_t *out)
{
    float r;
    switch (o) {
    case TS_XADD: r = a + b; break;
    case TS_XSUB: r = a - b; break;
    case TS_XMUL: r = a * b; break;
    case TS_XDIV: r = a / b; break;
    case TS_XMOD: r = fmodf(a, b); break;
    case TS_XEQ: out[0] = a == b; return 1;
    case TS_XNE: out[0] = a != b; return 1;
    case TS_XLT: out[0] = a < b; return 1;
    case TS_XLE: out[0] = a <= b; return 1;
    case TS_XGT: out[0] = a > b; return 1;
    case TS_XGE: out[0] = a >= b; return 1;
    case TS_XMIN: r = a < b ? a : b; break;
    case TS_XMAX: r = a > b ? a : b; break;
#if TS_CFG_MATH
    case TS_XPOW: r = powf(a, b); break;
    default: r = atan2f(a, b); break;
#else
    default: r = 0; break;
#endif
    }
    putf(out, r);
    return 1;
}
#endif

#if TS_CFG_DOUBLE
static double getd(const int32_t *p) { double d; memcpy(&d, p, 8); return d; }
static void putd(int32_t *p, double d)
{
    if (d != d) { p[0] = 0; p[1] = 0x7FF80000; }
    else memcpy(p, &d, 8);
}
static uint8_t bind(uint8_t o, double a, double b, int32_t *out)
{
    double r;
    switch (o) {
    case TS_XADD: r = a + b; break;
    case TS_XSUB: r = a - b; break;
    case TS_XMUL: r = a * b; break;
    case TS_XDIV: r = a / b; break;
    case TS_XMOD: r = fmod(a, b); break;
    case TS_XEQ: out[0] = a == b; return 1;
    case TS_XNE: out[0] = a != b; return 1;
    case TS_XLT: out[0] = a < b; return 1;
    case TS_XLE: out[0] = a <= b; return 1;
    case TS_XGT: out[0] = a > b; return 1;
    case TS_XGE: out[0] = a >= b; return 1;
    case TS_XMIN: r = a < b ? a : b; break;
    case TS_XMAX: r = a > b ? a : b; break;
#if TS_CFG_MATH
    case TS_XPOW: r = pow(a, b); break;
    default: r = atan2(a, b); break;
#else
    default: r = 0; break;
#endif
    }
    putd(out, r);
    return 2;
}
#endif

/* XBIN: a and b are at st[0..w) and st[w..2w); the result replaces a.
 * Returns the result's cell count. */
static uint8_t xbin(uint8_t t, uint8_t o, int32_t *st)
{
    switch (t) {
    case TS_T_I32:
        if (o >= TS_XEQ && o <= TS_XGE) { st[0] = binop((uint8_t)(OP_EQ + (o - TS_XEQ)), st[0], st[1]); return 1; }
        {
            static const uint8_t map[] = { OP_ADD, OP_SUB, OP_MUL, OP_DIV, OP_MOD, OP_BAND, OP_BOR, OP_BXOR, OP_SHL, OP_SHR };
            st[0] = binop(o < TS_XEQ ? map[o] : (o == TS_XMIN ? OP_MIN : OP_MAX), st[0], st[1]);
        }
        return 1;
    case TS_T_U32: st[0] = ubin(o, U(st[0]), U(st[1])); return 1;
#if TS_CFG_INT64
    case TS_T_I64: case TS_T_U64: return bin64(o, t == TS_T_I64, get64(st), get64(st + 2), st);
#endif
#if TS_CFG_FLOAT
    case TS_T_F32: return binf(o, getf(st), getf(st + 1), st);
#endif
#if TS_CFG_DOUBLE
    case TS_T_F64: return bind(o, getd(st), getd(st + 2), st);
#endif
    default: return 0; /* not reached: the verifier refused it */
    }
}

#if TS_CFG_FLOAT || TS_CFG_DOUBLE
/* round half away from zero, the same in C and in the simulator */
#if TS_CFG_DOUBLE
typedef double ts_real;
#else
typedef float ts_real;
#endif
static ts_real unf(uint8_t o, ts_real x, uint8_t dbl)
{
    switch (o) {
    case TS_UNEG: return -x;
    case TS_UABS: return x < 0 ? -x : (x == 0 ? 0 : x);
#if TS_CFG_MATH
#if TS_CFG_DOUBLE
#define M(f, ff) (dbl ? (ts_real)f(x) : (ts_real)ff((float)x))
#else
#define M(f, ff) ((void)dbl, ff(x))
#endif
    case TS_USQRT: return M(sqrt, sqrtf);
    case TS_USIN: return M(sin, sinf);
    case TS_UCOS: return M(cos, cosf);
    case TS_UTAN: return M(tan, tanf);
    case TS_UASIN: return M(asin, asinf);
    case TS_UACOS: return M(acos, acosf);
    case TS_UATAN: return M(atan, atanf);
    case TS_UEXP: return M(exp, expf);
    case TS_ULN: return M(log, logf);
    case TS_ULOG10: return M(log10, log10f);
    case TS_UFLOOR: return M(floor, floorf);
    case TS_UCEIL: return M(ceil, ceilf);
    case TS_UROUND: return M(round, roundf);
    default: return M(trunc, truncf);
#undef M
#endif
    }
    (void)dbl;
    return 0;
}
#endif

static uint8_t xun(uint8_t t, uint8_t o, int32_t *st)
{
    switch (t) {
    case TS_T_I32:
        st[0] = o == TS_UBNOT ? ~st[0] : (o == TS_UABS && st[0] >= 0) ? st[0] : S(0u - U(st[0]));
        return 1;
    case TS_T_U32:
        if (o == TS_UNEG) st[0] = S(0u - U(st[0]));
        else if (o == TS_UBNOT) st[0] = ~st[0];
        return 1;
#if TS_CFG_INT64
    case TS_T_I64: case TS_T_U64: {
        uint64_t a = get64(st);
        if (o == TS_UNEG || (o == TS_UABS && t == TS_T_I64 && s64(a) < 0)) a = 0u - a;
        else if (o == TS_UBNOT) a = ~a;
        put64(st, a);
        return 2;
    }
#endif
#if TS_CFG_FLOAT
    case TS_T_F32: putf(st, (float)unf(o, getf(st), 0)); return 1;
#endif
#if TS_CFG_DOUBLE
    case TS_T_F64: putd(st, unf(o, getd(st), 1)); return 2;
#endif
    default: return 0;
    }
}

/* ---- conversions. Float to integer truncates toward zero, saturates at the
 * type's limits and turns NaN into 0 (C leaves these undefined). */
#if TS_CFG_FLOAT || TS_CFG_DOUBLE
static int32_t f2i32(ts_real x)
{
    if (x != x) return 0;
    if (x >= (ts_real)2147483648.0) return INT32_MAX;
    if (x < (ts_real)-2147483648.0) return INT32_MIN;
    return (int32_t)x;
}
static uint32_t f2u32(ts_real x)
{
    if (x != x || x <= 0) return 0;
    if (x >= (ts_real)4294967296.0) return UINT32_MAX;
    return (uint32_t)x;
}
#if TS_CFG_INT64
static uint64_t f2i64(ts_real x)
{
    if (x != x) return 0;
    if (x >= (ts_real)9223372036854775808.0) return (uint64_t)INT64_MAX;
    if (x < (ts_real)-9223372036854775808.0) return (uint64_t)INT64_MIN;
    return (uint64_t)(int64_t)x;
}
static uint64_t f2u64(ts_real x)
{
    if (x != x || x <= 0) return 0;
    if (x >= (ts_real)18446744073709551616.0) return UINT64_MAX;
    return (uint64_t)x;
}
#endif
#endif

/* Convert the value on top of the stack; returns the new cell count.
 * Integer to integer keeps the low bits (sign-extending int to int64);
 * integer to float is one correctly rounded conversion. */
#if TS_CFG_INT64
typedef uint64_t ts_bits;
#define SEXT(x) ((uint64_t)(int64_t)(x))
#else
typedef uint32_t ts_bits;
#define SEXT(x) U(x)
#endif
static uint8_t cvt(uint8_t from, uint8_t to, int32_t *st)
{
    ts_bits i = 0;
#if TS_CFG_FLOAT || TS_CFG_DOUBLE
    ts_real f = 0;
#endif
    switch (from) {
    case TS_T_I32: i = SEXT(st[0]); break;
    case TS_T_U32: i = U(st[0]); break;
#if TS_CFG_INT64
    case TS_T_I64: case TS_T_U64: i = get64(st); break;
#endif
#if TS_CFG_FLOAT
    case TS_T_F32: f = getf(st); break;
#endif
#if TS_CFG_DOUBLE
    case TS_T_F64: f = getd(st); break;
#endif
    default: break;
    }
    if (from < TS_T_F32) {
        switch (to) {
#if TS_CFG_FLOAT
        case TS_T_F32:
            putf(st, from == TS_T_I32 ? (float)st[0] : from == TS_T_U32 ? (float)U(st[0])
#if TS_CFG_INT64
                   : from == TS_T_I64 ? (float)s64(i) : (float)i
#else
                   : 0.0f
#endif
            );
            return 1;
#endif
#if TS_CFG_DOUBLE
        case TS_T_F64:
            putd(st, from == TS_T_I32 ? (double)st[0] : from == TS_T_U32 ? (double)U(st[0])
#if TS_CFG_INT64
                   : from == TS_T_I64 ? (double)s64(i) : (double)i
#else
                   : 0.0
#endif
            );
            return 2;
#endif
        default:
            st[0] = S((uint32_t)i);
#if TS_CFG_INT64
            if (TS_T_CELLS(to) == 2) st[1] = S((uint32_t)(i >> 32));
#endif
            return (uint8_t)TS_T_CELLS(to);
        }
    }
#if TS_CFG_FLOAT || TS_CFG_DOUBLE
    switch (to) {
    case TS_T_I32: st[0] = f2i32(f); return 1;
    case TS_T_U32: st[0] = S(f2u32(f)); return 1;
#if TS_CFG_INT64
    case TS_T_I64: put64(st, f2i64(f)); return 2;
    case TS_T_U64: put64(st, f2u64(f)); return 2;
#endif
#if TS_CFG_FLOAT
    case TS_T_F32: putf(st, (float)f); return 1;
#endif
#if TS_CFG_DOUBLE
    case TS_T_F64: putd(st, (double)f); return 2;
#endif
    default: break;
    }
#endif
    return (uint8_t)TS_T_CELLS(to);
}

/* Timer arithmetic, safe for any slot value (slots can be written over the
 * link): no signed overflow, and the result stays in range. */

/* et < pt: advance et by dt, stopping at pt. */
static int32_t timer_add(int32_t et, int32_t pt, uint16_t dt)
{
    return U(pt) - U(et) <= dt ? pt : S(U(et) + dt); /* pt - et is exact as unsigned */
}

static void apply_forces(ts_vm_t *vm)
{
    uint8_t i;
    for (i = 0; i < vm->n_forces; i++)
        vm->mem.vars[vm->forces[i].var] = vm->forces[i].val;
}

/* dir 0: read inputs into variables; 1: write outputs; 2: outputs to 0 */
static void io(ts_vm_t *vm, uint8_t dir)
{
    uint8_t i;
    if (dir == 1) apply_forces(vm);
    for (i = 0; i < vm->n_io; i++) {
        const uint8_t *e = vm->img + vm->io_off + i * TS_IO_ENTRY_SIZE;
        int32_t *v = &vm->mem.vars[rd16(e + 2)];
        uint8_t is_in = e[0] == TS_IO_DI || e[0] == TS_IO_AI;
        if (dir == 0 && is_in) {
            int32_t x = ts_hal_read(e[0], e[1]);
            *v = e[0] == TS_IO_DI ? x != 0 : x;
        } else if (dir && e[0] == TS_IO_PWM) {
            ts_hal_pwm(e[1], dir == 2 ? 0 : v[0], v[1]);
        } else if (dir && !is_in) {
            int32_t x = dir == 2 ? 0 : *v;
            ts_hal_write(e[0], e[1], e[0] == TS_IO_DO ? x != 0 : x);
        }
    }
    if (dir == 0) apply_forces(vm);
}

void ts_safe_outputs(ts_vm_t *vm)
{
    if (vm->loaded) io(vm, 2);
}

static int run(ts_vm_t *vm, uint16_t off, uint16_t len, uint16_t pc, int32_t dt)
{
    struct { uint16_t off, len, pc; } fr[TS_CALL_MAX];
    uint8_t depth = 0;
    const uint8_t *c = vm->img + off;
    int32_t *v = vm->mem.vars;
    int32_t *st = vm->mem.stack;
    const uint8_t smax = vm->stack_n;
    uint32_t steps = 0;
    uint8_t sp = 0;
    int32_t a, b;

#define NEED(n) do { if (sp < (n)) goto fault; } while (0)
#define PUSH(x) do { if (sp >= smax) goto fault; st[sp++] = (x); } while (0)

    for (;;) {
        uint8_t op;
        uint16_t arg;
        if (pc >= len) { /* end of a section: return to the caller, if any */
            if (!depth) break;
            depth--;
            off = fr[depth].off; len = fr[depth].len; pc = fr[depth].pc;
            c = vm->img + off;
            continue;
        }
        if (++steps > TS_STEP_MAX) goto fault;
        op = c[pc++];
        arg = rd16(c + pc); /* may read past a short operand; ignored then */
        switch (op) {
        case OP_END: pc = len; break;
        case OP_PUSH0: PUSH(0); break;
        case OP_PUSH1: PUSH(1); break;
        case OP_PUSH8: PUSH((int8_t)c[pc]); pc += 1; break;
        case OP_PUSH16: PUSH((int16_t)arg); pc += 2; break;
        case OP_PUSH32: PUSH(S(rd32(c + pc))); pc += 4; break;
        case OP_PUSH64:
            if (sp + 2 > smax) goto fault;
            st[sp++] = S(rd32(c + pc)); st[sp++] = S(rd32(c + pc + 4)); pc += 8;
            break;
        case OP_LOAD: PUSH(v[c[pc]]); pc += 1; break;
        case OP_LOADW: PUSH(v[arg]); pc += 2; break;
        case OP_LOAD2:
            if (sp + 2 > smax) goto fault;
            st[sp++] = v[arg]; st[sp++] = v[arg + 1]; pc += 2;
            break;
        case OP_STORE: NEED(1); v[c[pc]] = st[--sp]; pc += 1; break;
        case OP_STOREW: NEED(1); v[arg] = st[--sp]; pc += 2; break;
        case OP_STORE2: NEED(2); v[arg + 1] = st[--sp]; v[arg] = st[--sp]; pc += 2; break;
        case OP_DROP: NEED(c[pc]); sp = (uint8_t)(sp - c[pc]); pc += 1; break;

        case OP_ADD: case OP_SUB: case OP_MUL: case OP_DIV: case OP_MOD:
        case OP_BAND: case OP_BOR: case OP_BXOR: case OP_SHL: case OP_SHR:
        case OP_EQ: case OP_NE: case OP_LT: case OP_LE: case OP_GT: case OP_GE:
        case OP_MIN: case OP_MAX:
            NEED(2);
            b = st[--sp];
            st[sp - 1] = binop(op, st[sp - 1], b);
            break;
        case OP_NEG: case OP_ABS: case OP_BNOT: case OP_NOT:
            NEED(1);
            a = st[sp - 1];
            st[sp - 1] = op == OP_BNOT ? ~a : op == OP_NOT ? (a == 0)
                       : (op == OP_ABS && a >= 0) ? a : S(0u - U(a));
            break;
        case OP_CLAMP: { /* x lo hi */
            int32_t x;
            NEED(3);
            b = st[--sp]; a = st[--sp]; x = st[sp - 1];
            st[sp - 1] = x < a ? a : (x > b ? b : x);
            break;
        }

        case OP_XBIN: {
            uint8_t t = c[pc] >> 5, w = (uint8_t)TS_T_CELLS(t);
            NEED(2 * w);
            sp = (uint8_t)(sp - 2 * w);
            sp = (uint8_t)(sp + xbin(t, c[pc] & 31u, st + sp));
            pc += 1;
            break;
        }
        case OP_XUN: {
            uint8_t t = c[pc] >> 5, w = (uint8_t)TS_T_CELLS(t);
            NEED(w);
            sp = (uint8_t)(sp - w);
            sp = (uint8_t)(sp + xun(t, c[pc] & 31u, st + sp));
            pc += 1;
            break;
        }
        case OP_CVT: {
            uint8_t from = c[pc] >> 4, to = c[pc] & 15u;
            uint8_t wf = (uint8_t)TS_T_CELLS(from), wt = (uint8_t)TS_T_CELLS(to);
            NEED(wf);
            if (sp - wf + wt > smax) goto fault;
            sp = (uint8_t)(sp - wf);
            sp = (uint8_t)(sp + cvt(from, to, st + sp));
            pc += 1;
            break;
        }
        case OP_CALL:
            if (depth >= TS_CALL_MAX) goto fault;
            fr[depth].off = off; fr[depth].len = len; fr[depth].pc = (uint16_t)(pc + 1);
            depth++;
            off = func_at(vm, c[pc], &len);
            c = vm->img + off;
            pc = 0;
            break;

        case OP_JMP: pc = (uint16_t)(pc + 2 + arg); break;
        case OP_JBACK: pc = (uint16_t)(pc + 2 - arg); break;
        case OP_LDX: case OP_LDX2: {
            uint16_t n = rd16(c + pc + 2);
            NEED(1);
            a = st[--sp];
            if (op == OP_LDX) {
                st[sp++] = U(a) < n ? v[arg + U(a)] : 0;
            } else {
                if (sp + 2 > smax) goto fault;
                if (U(a) < n) { st[sp] = v[arg + 2u * U(a)]; st[sp + 1] = v[arg + 2u * U(a) + 1u]; }
                else { st[sp] = 0; st[sp + 1] = 0; }
                sp = (uint8_t)(sp + 2);
            }
            pc += 4;
            break;
        }
        case OP_STX: case OP_STX2: {
            uint16_t n = rd16(c + pc + 2);
            uint8_t w = op == OP_STX ? 1u : 2u;
            NEED(w + 1u);
            sp = (uint8_t)(sp - w - 1u);
            a = st[sp];
            if (U(a) < n) {
                v[arg + w * U(a)] = st[sp + 1];
                if (w == 2) v[arg + 2u * U(a) + 1u] = st[sp + 2];
            }
            pc += 4;
            break;
        }
        case OP_JZ:
            NEED(1);
            pc = (uint16_t)(pc + 2 + (st[--sp] == 0 ? arg : 0));
            break;

        case OP_RISE: case OP_FALL: {
            int32_t *s = &v[arg];
            NEED(1);
            a = st[sp - 1] != 0;
            st[sp - 1] = (op == OP_RISE) ? (a && !*s) : (!a && *s);
            *s = a;
            pc += 2;
            break;
        }
        case OP_TON: case OP_TOF: { /* in pt -> q ; slots: et, flags (bit0 prev in, bit1 active) */
            int32_t *et = &v[arg], *fl = et + 1, in, q;
            NEED(2);
            b = st[--sp];
            if (b < 0) b = 0;
            in = st[sp - 1] != 0;
            if (op == OP_TON) {
                if (!in) *et = 0;
                else if ((*fl & 1) && *et < b) *et = timer_add(*et, b, (uint16_t)dt);
                q = in && *et >= b;
                *fl = in;
            } else if (in) {
                *et = 0; q = 1; *fl = 3;
            } else if (*fl & 2) {
                if (*fl & 1) *et = 0;
                else if (*et < b) *et = timer_add(*et, b, (uint16_t)dt);
                q = *et < b;
                *fl = q ? 2 : 0;
            } else {
                q = 0; *fl = 0;
            }
            st[sp - 1] = q;
            pc += 2;
            break;
        }
        case OP_BLINK: { /* period -> q ; slots: et, flags (bit1 = off phase) */
            int32_t *et = &v[arg], *fl = et + 1;
            NEED(1);
            b = st[sp - 1];
            if (b <= 0) { st[sp - 1] = 0; *et = 0; *fl = 0; }
            else {
                int32_t e = (*et < 0 || *et >= b) ? 0 : *et; /* outside 0..b: restart the phase */
                st[sp - 1] = (*fl & 2) == 0;
                if (U(b) - U(e) <= (uint32_t)dt) { /* e + dt >= b, without overflow */
                    e = S((uint32_t)dt - (U(b) - U(e)));
                    if (e >= b) e = 0;
                    *fl ^= 2;
                } else {
                    e += dt;
                }
                *et = e;
            }
            pc += 2;
            break;
        }
        default:
            goto fault;
        }
    }
    return TS_OK;
fault:
    vm->fault = TS_E_RUNTIME;
    vm->fault_pc = (uint16_t)(off + pc - 1);
    return TS_E_RUNTIME;
#undef NEED
#undef PUSH
}

uint32_t ts_retain_crc(const ts_vm_t *vm)
{
    return ts_crc32((const uint8_t *)(vm->mem.vars + vm->retain_base), 4u * vm->retain_n);
}

static int reset(ts_vm_t *vm, uint8_t cold)
{
    int r;
    uint16_t start = 0;
    if (!vm->loaded) return TS_E_NOPROG;
    memset(vm->mem.vars, 0, sizeof(int32_t) * vm->n_vars);
    vm->fault = TS_OK;
    vm->retain_valid = 0;
    if (vm->retain_n && !cold &&
        ts_hal_retain_load(vm->mem.vars + vm->retain_base, vm->retain_n, vm->retain_key) == 1) {
        start = vm->retain_skip; /* skip the retained variables' initial values */
        vm->retain_crc = ts_retain_crc(vm);
        vm->retain_valid = 1;
    }
    io(vm, 0);
    r = run(vm, vm->init_off, vm->init_len, start, 0);
    io(vm, r == TS_OK ? 1 : 2);
    return r;
}

int ts_reset(ts_vm_t *vm) { return reset(vm, 0); }
int ts_reset_cold(ts_vm_t *vm) { return reset(vm, 1); }

int ts_retain_save(ts_vm_t *vm)
{
    uint32_t c;
    if (!vm->loaded || !vm->retain_n) return 0;
    c = ts_retain_crc(vm);
    if (vm->retain_valid && c == vm->retain_crc) return 0;
    if (ts_hal_retain_save(vm->mem.vars + vm->retain_base, vm->retain_n, vm->retain_key) != 0) return 0;
    vm->retain_crc = c;
    vm->retain_valid = 1;
    return 1;
}

int ts_cycle(ts_vm_t *vm, uint16_t dt_ms)
{
    int r;
    if (!vm->loaded) return TS_E_NOPROG;
    if (vm->fault) return vm->fault;
    io(vm, 0);
    r = run(vm, vm->loop_off, vm->loop_len, 0, dt_ms);
    io(vm, r == TS_OK ? 1 : 2);
    return r;
}

int ts_force(ts_vm_t *vm, uint16_t var, int32_t val)
{
    uint8_t i;
    if (!vm->loaded || var >= vm->n_vars) return TS_E_ARG;
    for (i = 0; i < vm->n_forces; i++)
        if (vm->forces[i].var == var) { vm->forces[i].val = val; return TS_OK; }
    if (vm->n_forces >= TS_MAX_FORCES) return TS_E_ARG;
    vm->forces[vm->n_forces].var = var;
    vm->forces[vm->n_forces].val = val;
    vm->n_forces++;
    return TS_OK;
}

int ts_unforce(ts_vm_t *vm, uint16_t var)
{
    uint8_t i;
    if (var == 0xFFFFu) { vm->n_forces = 0; return TS_OK; }
    for (i = 0; i < vm->n_forces; i++)
        if (vm->forces[i].var == var) {
            vm->forces[i] = vm->forces[--vm->n_forces];
            break;
        }
    return TS_OK;
}
