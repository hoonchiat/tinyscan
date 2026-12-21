/*
 * TinyScan VM core. C99, no heap, no recursion, no floating point.
 */
#include "tinyscan.h"
#include <string.h>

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
    case OP_PUSH8: case OP_LOAD: case OP_STORE:
        return 1;
    case OP_PUSH16: case OP_LOADW: case OP_STOREW: case OP_JMP: case OP_JZ:
    case OP_RISE: case OP_FALL: case OP_TON: case OP_TOF: case OP_BLINK:
        return 2;
    case OP_PUSH32:
        return 4;
    default:
        return -1;
    }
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
 * in range, jumps forward only and onto instruction starts. Forward-only
 * jumps mean every section runs at most `len` instructions: a scan cycle
 * always finishes, there is no way to write an endless loop.
 */
static int verify(const uint8_t *code, uint16_t len, uint16_t n_vars)
{
    uint8_t pass;
    for (pass = 0; pass < 2; pass++) { /* pass 1 also checks jump targets */
        uint16_t pc = 0;
        while (pc < len) {
            uint8_t op = code[pc];
            int8_t sz = op_size(op);
            uint16_t next, arg;
            if (sz < 0 || (uint32_t)pc + 1u + (uint32_t)sz > len)
                return TS_E_CODE;
            next = (uint16_t)(pc + 1 + sz);
            arg = sz == 2 ? rd16(code + pc + 1) : (sz == 1 ? code[pc + 1] : 0);
            switch (op) {
            case OP_LOAD: case OP_STORE: case OP_LOADW: case OP_STOREW: case OP_RISE: case OP_FALL:
                if (arg >= n_vars) return TS_E_CODE;
                break;
            case OP_TON: case OP_TOF: case OP_BLINK:
                if ((uint32_t)arg + 1u >= n_vars) return TS_E_CODE;
                break;
            case OP_JMP: case OP_JZ:
                if (arg & 0x8000u || (uint32_t)next + arg > len) return TS_E_CODE;
                if (pass && !is_boundary(code, len, (uint16_t)(next + arg))) return TS_E_CODE;
                break;
            default:
                break;
            }
            pc = next;
        }
    }
    return TS_OK;
}

int ts_load(ts_vm_t *vm, const ts_mem_t *mem, const uint8_t *img, uint16_t len)
{
    uint16_t need, i;
    int r;
    memset(vm, 0, sizeof(*vm));
    vm->mem = *mem;
    if (len < TS_HEADER_SIZE + TS_CRC_SIZE) return TS_E_SIZE;
    if (img[0] != 'T' || img[1] != 'S') return TS_E_MAGIC;
    if (img[2] != TS_IMAGE_VERSION) return TS_E_VERSION;
    vm->n_io = img[3];
    vm->cycle_ms = rd16(img + 4);
    vm->n_vars = rd16(img + 6);
    vm->init_len = rd16(img + 8);
    vm->loop_len = rd16(img + 10);
    need = (uint16_t)(TS_HEADER_SIZE + vm->n_io * TS_IO_ENTRY_SIZE);
    if ((uint32_t)need + vm->init_len + vm->loop_len + TS_CRC_SIZE != len) return TS_E_SIZE;
    if (rd32(img + len - TS_CRC_SIZE) != ts_crc32(img, (uint32_t)len - TS_CRC_SIZE)) return TS_E_CRC;
    if (vm->n_vars > mem->vars_max) return TS_E_VARS;
    if (img[12] > mem->stack_max) return TS_E_STACK;
    if (vm->cycle_ms == 0) return TS_E_SIZE;
    vm->io_off = TS_HEADER_SIZE;
    for (i = 0; i < vm->n_io; i++) {
        const uint8_t *e = img + vm->io_off + i * TS_IO_ENTRY_SIZE;
        if (e[0] >= TS_IO_KINDS || e[1] >= mem->n_ch[e[0]] || rd16(e + 2) >= vm->n_vars)
            return TS_E_IO;
    }
    vm->init_off = need;
    vm->loop_off = (uint16_t)(need + vm->init_len);
    if ((r = verify(img + vm->init_off, vm->init_len, vm->n_vars)) != TS_OK) return r;
    if ((r = verify(img + vm->loop_off, vm->loop_len, vm->n_vars)) != TS_OK) return r;
    vm->img = img;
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

static int run(ts_vm_t *vm, uint16_t off, uint16_t len, int32_t dt)
{
    const uint8_t *c = vm->img + off;
    int32_t *v = vm->mem.vars;
    int32_t *st = vm->mem.stack;
    const uint8_t smax = vm->mem.stack_max;
    uint16_t pc = 0;
    uint8_t sp = 0;
    int32_t a, b;

#define NEED(n) do { if (sp < (n)) goto fault; } while (0)
#define PUSH(x) do { if (sp >= smax) goto fault; st[sp++] = (x); } while (0)

    while (pc < len) {
        uint8_t op = c[pc++];
        uint16_t arg = rd16(c + pc); /* may read one byte past a 1-byte operand; ignored then */
        switch (op) {
        case OP_END: pc = len; break;
        case OP_PUSH0: PUSH(0); break;
        case OP_PUSH1: PUSH(1); break;
        case OP_PUSH8: PUSH((int8_t)c[pc]); pc += 1; break;
        case OP_PUSH16: PUSH((int16_t)arg); pc += 2; break;
        case OP_PUSH32: PUSH(S(rd32(c + pc))); pc += 4; break;
        case OP_LOAD: PUSH(v[c[pc]]); pc += 1; break;
        case OP_LOADW: PUSH(v[arg]); pc += 2; break;
        case OP_STORE: NEED(1); v[c[pc]] = st[--sp]; pc += 1; break;
        case OP_STOREW: NEED(1); v[arg] = st[--sp]; pc += 2; break;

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

        case OP_JMP: pc = (uint16_t)(pc + 2 + arg); break;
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

int ts_reset(ts_vm_t *vm)
{
    int r;
    if (!vm->loaded) return TS_E_NOPROG;
    memset(vm->mem.vars, 0, sizeof(int32_t) * vm->n_vars);
    vm->fault = TS_OK;
    io(vm, 0);
    r = run(vm, vm->init_off, vm->init_len, 0);
    io(vm, r == TS_OK ? 1 : 2);
    return r;
}

int ts_cycle(ts_vm_t *vm, uint16_t dt_ms)
{
    int r;
    if (!vm->loaded) return TS_E_NOPROG;
    if (vm->fault) return vm->fault;
    io(vm, 0);
    r = run(vm, vm->loop_off, vm->loop_len, dt_ms);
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
