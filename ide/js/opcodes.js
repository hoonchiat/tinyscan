// Opcodes, IO kinds and error codes. Mirrors runtime/src/tinyscan.h.

// Image version 3 (TinyScan 1.1) adds arrays, for loops and retained
// variables. The compiler still makes version 2 images for programs that use
// none of them, so they run on 1.0 firmware too.
export const IMAGE_VERSION = 3;
export const IMAGE_VERSION_MIN = 2;
export const HEADER_SIZE = 16;
export const EXT_SIZE = 12;          // version 3: retain base, count, skip, 0, key
export const RETAIN_MAX = 64;        // TS_RETAIN_MAX: retained cells

export const IO = { DI: 0, DO: 1, AI: 2, AO: 3, PWM: 4 };
export const IO_NAMES = ['DI', 'DO', 'AI', 'AO', 'PWM'];

export const OP = {
  END: 0x00, PUSH0: 0x01, PUSH1: 0x02, PUSH8: 0x03, PUSH16: 0x04, PUSH32: 0x05,
  LOAD: 0x06, LOADW: 0x07, STORE: 0x08, STOREW: 0x09,
  PUSH64: 0x0a, LOAD2: 0x0b, STORE2: 0x0c, DROP: 0x0d,
  ADD: 0x10, SUB: 0x11, MUL: 0x12, DIV: 0x13, MOD: 0x14, NEG: 0x15,
  BAND: 0x16, BOR: 0x17, BXOR: 0x18, BNOT: 0x19, SHL: 0x1a, SHR: 0x1b, NOT: 0x1c,
  EQ: 0x20, NE: 0x21, LT: 0x22, LE: 0x23, GT: 0x24, GE: 0x25,
  JMP: 0x28, JZ: 0x29, JBACK: 0x2a,
  MIN: 0x30, MAX: 0x31, ABS: 0x32, CLAMP: 0x33,
  RISE: 0x38, FALL: 0x39, TON: 0x3a, TOF: 0x3b, BLINK: 0x3c,
  XBIN: 0x40, XUN: 0x41, CVT: 0x42, CALL: 0x43,
  LDX: 0x44, STX: 0x45, LDX2: 0x46, STX2: 0x47,
};

export const OP_NAME = Object.fromEntries(Object.entries(OP).map(([k, v]) => [v, k]));

// Operand bytes for each opcode.
export const OP_SIZE = {};
for (const v of Object.values(OP)) OP_SIZE[v] = 0;
for (const k of ['PUSH8', 'LOAD', 'STORE', 'DROP', 'XBIN', 'XUN', 'CVT', 'CALL']) OP_SIZE[OP[k]] = 1;
for (const k of ['PUSH16', 'LOADW', 'STOREW', 'JMP', 'JZ', 'JBACK', 'RISE', 'FALL', 'TON', 'TOF', 'BLINK', 'LOAD2', 'STORE2']) OP_SIZE[OP[k]] = 2;
OP_SIZE[OP.PUSH32] = 4;
for (const k of ['LDX', 'STX', 'LDX2', 'STX2']) OP_SIZE[OP[k]] = 4; // u16 base slot, u16 element count
OP_SIZE[OP.PUSH64] = 8;

// Net stack effect of each fixed-size opcode (used by the compiler to size the
// stack). PUSH64/LOAD2/STORE2/DROP/XBIN/XUN/CVT/CALL depend on their operand.
export const OP_STACK = {};
for (const v of Object.values(OP)) OP_STACK[v] = -1; // binary ops
for (const k of ['PUSH0', 'PUSH1', 'PUSH8', 'PUSH16', 'PUSH32', 'LOAD', 'LOADW']) OP_STACK[OP[k]] = 1;
for (const k of ['END', 'NEG', 'BNOT', 'NOT', 'ABS', 'RISE', 'FALL', 'BLINK', 'JMP', 'JBACK', 'LDX']) OP_STACK[OP[k]] = 0;
OP_STACK[OP.LDX2] = 1; OP_STACK[OP.STX] = -2; OP_STACK[OP.STX2] = -3;
OP_STACK[OP.CLAMP] = -2;
OP_STACK[OP.PUSH64] = 2; OP_STACK[OP.LOAD2] = 2; OP_STACK[OP.STORE2] = -2;

// Limits shared with the C VM (tinyscan.h).
export const CALL_MAX = 8;          // TS_CALL_MAX: deepest chain of calls
export const STEP_MAX = 1000000;    // TS_STEP_MAX: instructions per section

export const ERR = {
  0: 'OK', 1: 'bad magic', 2: 'unsupported image version', 3: 'size error', 4: 'CRC mismatch',
  5: 'too many variables for this device', 6: 'needs more stack than the device has',
  7: 'bytecode verification failed', 8: 'IO map not valid for this board', 9: 'runtime fault (stack)',
  10: 'no program', 11: 'bad argument',
  12: 'device is write-protected: set its protect switch to unlock (see SECURITY.md)',
  13: 'the program needs a feature this firmware was built without (int64, float, double or math)',
  14: 'the program needs more retained variables than this device keeps',
};

export const STATE_NAMES = ['empty', 'stopped', 'running', 'fault'];

export function crc32(bytes, n = bytes.length) {
  let c = 0xffffffff;
  for (let i = 0; i < n; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

// 32-bit integer semantics identical to the C VM.
export const I = {
  add: (a, b) => (a + b) | 0,
  sub: (a, b) => (a - b) | 0,
  mul: (a, b) => Math.imul(a, b),
  div: (a, b) => (b === 0 ? 0 : b === -1 ? (-a) | 0 : (a / b) | 0),
  mod: (a, b) => (b === 0 || b === -1 ? 0 : (a % b) | 0),
  neg: (a) => (-a) | 0,
  band: (a, b) => a & b,
  bor: (a, b) => a | b,
  bxor: (a, b) => a ^ b,
  bnot: (a) => ~a,
  shl: (a, b) => a << (b & 31),
  shr: (a, b) => a >> (b & 31),
  abs: (a) => (a < 0 ? (-a) | 0 : a),
  min: (a, b) => (a < b ? a : b),
  max: (a, b) => (a > b ? a : b),
  clamp: (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x),
};
