// Typed value arithmetic, bit-for-bit the same as runtime/src/tinyscan_vm.c.
// Used by the simulator (vm.js) and by the compiler's constant folding, so a
// folded constant always equals what the device would compute.
//
// JS representation: int -> int32 Number, uint -> uint32 Number,
// int64/uint64 -> BigInt, float -> Number (always a float32 value),
// double -> Number. In VM memory each value is one or two int32 cells.

export const T = { I32: 0, U32: 1, I64: 2, U64: 3, F32: 4, F64: 5 };
export const T_NAMES = ['int', 'uint', 'int64', 'uint64', 'float', 'double'];
export const T_CELLS = [1, 1, 2, 2, 1, 2];
export const isFloatT = (t) => t >= T.F32;
export const is64T = (t) => t === T.I64 || t === T.U64;

// XBIN / XUN operation numbers (tinyscan.h TS_X* / TS_U*)
export const X = {
  ADD: 0, SUB: 1, MUL: 2, DIV: 3, MOD: 4, BAND: 5, BOR: 6, BXOR: 7, SHL: 8, SHR: 9,
  EQ: 10, NE: 11, LT: 12, LE: 13, GT: 14, GE: 15, MIN: 16, MAX: 17, POW: 18, ATAN2: 19,
};
export const UO = {
  NEG: 0, ABS: 1, BNOT: 2, SQRT: 3, SIN: 4, COS: 5, TAN: 6, ASIN: 7, ACOS: 8, ATAN: 9,
  EXP: 10, LN: 11, LOG10: 12, FLOOR: 13, CEIL: 14, ROUND: 15, TRUNC: 16,
};
export const X_N = 20, UO_N = 17;
export const isCompareX = (o) => o >= X.EQ && o <= X.GE;

// Feature bits (TS_F_*): what a type or operation needs on the device.
export const F = { INT64: 1, FLOAT: 2, DOUBLE: 4, MATH: 8 };
export const ALL_FEATURES = 15;
export const typeFeature = (t) => (is64T(t) ? F.INT64 : t === T.F32 ? F.FLOAT : t === T.F64 ? F.DOUBLE : 0);

// Is this XBIN / XUN operand meaningful? (same rules as the C verifier)
export function xbinValid(t, o) {
  if (t > 5 || o >= X_N) return false;
  if (isFloatT(t)) return !(o >= X.BAND && o <= X.SHR);
  return o < X.POW;
}
export function xunValid(t, o) {
  if (t > 5 || o >= UO_N) return false;
  if (isFloatT(t)) return o !== UO.BNOT;
  return o < UO.SQRT;
}
export const xbinFeature = (t, o) => typeFeature(t) | (isFloatT(t) && o >= X.POW ? F.MATH : 0);
export const xunFeature = (t, o) => typeFeature(t) | (isFloatT(t) && o >= UO.SQRT ? F.MATH : 0);

// ---------------------------------------------------------------- cells
const buf = new ArrayBuffer(8);
const f32v = new Float32Array(buf), f64v = new Float64Array(buf), i32v = new Int32Array(buf);

export function toCells(t, v) {
  switch (t) {
    case T.I32: case T.U32: return [v | 0];
    case T.I64: case T.U64: return [Number(BigInt.asIntN(32, v)), Number(BigInt.asIntN(32, v >> 32n))];
    case T.F32:
      if (Number.isNaN(v)) return [0x7fc00000];
      f32v[0] = v; return [i32v[0]];
    default:
      if (Number.isNaN(v)) return [0, 0x7ff80000];
      f64v[0] = v; return [i32v[0], i32v[1]];
  }
}
export function fromCells(t, lo, hi = 0) {
  switch (t) {
    case T.I32: return lo | 0;
    case T.U32: return lo >>> 0;
    case T.I64: return BigInt.asIntN(64, (BigInt(hi) << 32n) | BigInt(lo >>> 0));
    case T.U64: return BigInt.asUintN(64, (BigInt(hi) << 32n) | BigInt(lo >>> 0));
    case T.F32: i32v[0] = lo; return f32v[0];
    default: i32v[0] = lo; i32v[1] = hi; return f64v[0];
  }
}

// ---------------------------------------------------------------- operations
const i32 = {
  add: (a, b) => (a + b) | 0,
  sub: (a, b) => (a - b) | 0,
  mul: (a, b) => Math.imul(a, b),
  div: (a, b) => (b === 0 ? 0 : b === -1 ? (-a) | 0 : (a / b) | 0),
  mod: (a, b) => (b === 0 || b === -1 ? 0 : (a % b) | 0),
};
function compare(o, a, b) {
  switch (o) {
    case X.EQ: return +(a == b); // eslint-disable-line eqeqeq
    case X.NE: return +(a != b); // eslint-disable-line eqeqeq
    case X.LT: return +(a < b);
    case X.LE: return +(a <= b);
    case X.GT: return +(a > b);
    default: return +(a >= b);
  }
}

// a OP b for type t. Comparisons return 0/1 (a bool).
export function xbin(t, o, a, b) {
  if (isCompareX(o)) return compare(o, a, b);
  if (o === X.MIN) return a < b ? a : b;
  if (o === X.MAX) return a > b ? a : b;
  switch (t) {
    case T.I32:
      switch (o) {
        case X.ADD: return i32.add(a, b);
        case X.SUB: return i32.sub(a, b);
        case X.MUL: return i32.mul(a, b);
        case X.DIV: return i32.div(a, b);
        case X.MOD: return i32.mod(a, b);
        case X.BAND: return a & b;
        case X.BOR: return a | b;
        case X.BXOR: return a ^ b;
        case X.SHL: return a << (b & 31);
        default: return a >> (b & 31); // SHR
      }
    case T.U32:
      switch (o) {
        case X.ADD: return (a + b) >>> 0;
        case X.SUB: return (a - b) >>> 0;
        case X.MUL: return Math.imul(a, b) >>> 0;
        case X.DIV: return b === 0 ? 0 : Math.floor(a / b);
        case X.MOD: return b === 0 ? 0 : a % b;
        case X.BAND: return (a & b) >>> 0;
        case X.BOR: return (a | b) >>> 0;
        case X.BXOR: return (a ^ b) >>> 0;
        case X.SHL: return (a << (b & 31)) >>> 0;
        default: return a >>> (b & 31);
      }
    case T.I64: case T.U64: {
      const sgn = t === T.I64;
      const W = (x) => (sgn ? BigInt.asIntN(64, x) : BigInt.asUintN(64, x));
      const n = BigInt.asUintN(64, b) & 63n;
      switch (o) {
        case X.ADD: return W(a + b);
        case X.SUB: return W(a - b);
        case X.MUL: return W(a * b);
        case X.DIV: return b === 0n ? 0n : sgn && b === -1n ? W(-a) : W(a / b);
        case X.MOD: return b === 0n || (sgn && b === -1n) ? 0n : W(a % b);
        case X.BAND: return W(a & b);
        case X.BOR: return W(a | b);
        case X.BXOR: return W(a ^ b);
        case X.SHL: return W(a << n);
        default: return W(a >> n); // BigInt >> is arithmetic for negative a
      }
    }
    default: { // F32, F64
      let r;
      switch (o) {
        case X.ADD: r = a + b; break;
        case X.SUB: r = a - b; break;
        case X.MUL: r = a * b; break;
        case X.DIV: r = a / b; break;
        case X.MOD: r = a % b; break; // exact, like fmod
        case X.POW: r = Math.pow(a, b); break;
        default: r = Math.atan2(a, b); break;
      }
      return t === T.F32 ? Math.fround(r) : r;
    }
  }
}

// round half away from zero, like C round()
const roundAway = (x) => {
  if (!Number.isFinite(x)) return x;
  const t = Math.trunc(x);
  return Math.abs(x - t) >= 0.5 ? t + Math.sign(x) : t;
};
const MATH1 = {
  [UO.SQRT]: Math.sqrt, [UO.SIN]: Math.sin, [UO.COS]: Math.cos, [UO.TAN]: Math.tan,
  [UO.ASIN]: Math.asin, [UO.ACOS]: Math.acos, [UO.ATAN]: Math.atan, [UO.EXP]: Math.exp,
  [UO.LN]: Math.log, [UO.LOG10]: Math.log10, [UO.FLOOR]: Math.floor, [UO.CEIL]: Math.ceil,
  [UO.ROUND]: roundAway, [UO.TRUNC]: Math.trunc,
};

export function xun(t, o, a) {
  switch (t) {
    case T.I32: return o === UO.BNOT ? ~a : o === UO.ABS && a >= 0 ? a : (-a) | 0;
    case T.U32: return o === UO.NEG ? (0 - a) >>> 0 : o === UO.BNOT ? (~a) >>> 0 : a;
    case T.I64: return o === UO.BNOT ? BigInt.asIntN(64, ~a) : o === UO.ABS && a >= 0n ? a : BigInt.asIntN(64, -a);
    case T.U64: return o === UO.NEG ? BigInt.asUintN(64, -a) : o === UO.BNOT ? BigInt.asUintN(64, ~a) : a;
    default: {
      const r = o === UO.NEG ? -a : o === UO.ABS ? Math.abs(a) : MATH1[o](a);
      return t === T.F32 ? Math.fround(r) : r;
    }
  }
}

// int64/uint64 BigInt -> nearest float32 (one rounding, ties to even)
function bigToF32(x) {
  const neg = x < 0n;
  const a = neg ? -x : x;
  if (a < 1n << 53n) return Math.fround(neg ? -Number(a) : Number(a));
  const shift = BigInt(a.toString(2).length - 24);
  let m = a >> shift;
  const rem = a - (m << shift), half = 1n << (shift - 1n);
  if (rem > half || (rem === half && (m & 1n))) m += 1n;
  const r = Number(m) * 2 ** Number(shift);
  return Math.fround(neg ? -r : r);
}

const LIM = {
  [T.I32]: [-2147483648, 2147483647], [T.U32]: [0, 4294967295],
};

// Convert value v of type `from` to type `to`.
export function cvt(from, to, v) {
  if (!isFloatT(from)) {
    if (!isFloatT(to)) {
      const big = BigInt(v);
      switch (to) {
        case T.I32: return Number(BigInt.asIntN(32, big));
        case T.U32: return Number(BigInt.asUintN(32, big));
        case T.I64: return BigInt.asIntN(64, big);
        default: return BigInt.asUintN(64, big);
      }
    }
    if (to === T.F32) return is64T(from) ? bigToF32(v) : Math.fround(v);
    return Number(v); // to F64: exact for 32-bit, correctly rounded for 64-bit
  }
  // from a float
  if (to === T.F32) return Math.fround(v);
  if (to === T.F64) return v;
  if (Number.isNaN(v)) return is64T(to) ? 0n : 0;
  switch (to) {
    case T.I32: case T.U32: {
      const [lo, hi] = LIM[to];
      if (v >= hi + 1) return hi;
      if (v < lo || (to === T.U32 && v <= 0)) return lo;
      return to === T.I32 ? Math.trunc(v) | 0 : Math.trunc(v);
    }
    case T.I64:
      if (v >= 2 ** 63) return (1n << 63n) - 1n;
      if (v < -(2 ** 63)) return -(1n << 63n);
      return BigInt(Math.trunc(v));
    default:
      if (v <= 0) return 0n;
      if (v >= 2 ** 64) return (1n << 64n) - 1n;
      return BigInt(Math.trunc(v));
  }
}

// Default (zero) value and display of a value of type t.
export const zeroOf = (t) => (is64T(t) ? 0n : 0);
export function formatValue(t, v) {
  if (isFloatT(t)) {
    if (Number.isNaN(v)) return 'nan';
    if (!Number.isFinite(v)) return v > 0 ? 'inf' : '-inf';
    const s = t === T.F32 ? String(Number(v.toPrecision(9))) : String(v);
    return /[.e]/.test(s) || !Number.isFinite(v) ? s : s + '.0';
  }
  return String(v);
}
