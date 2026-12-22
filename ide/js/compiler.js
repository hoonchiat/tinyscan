// TinyScan compiler: source text -> bytecode image (+ debug info).
// Pure ES module, used by the IDE and by the node tools/tests.

import {
  OP, OP_STACK, IO, IO_NAMES, IMAGE_VERSION, IMAGE_VERSION_MIN, HEADER_SIZE, EXT_SIZE, RETAIN_MAX, crc32, CALL_MAX, STEP_MAX,
} from './opcodes.js';
import {
  T, T_CELLS, X, UO, F, xbin as nxbin, xun as nxun, cvt as ncvt, toCells, typeFeature, xbinFeature, xunFeature,
} from './num.js';
import { BLOCKS, CLOCK, FUNCS_SRC, LIBRARY } from './hvac.js';


export const NUM_TYPES = ['int', 'uint', 'int64', 'uint64', 'float', 'double'];
export const TYPE_WORDS = ['bool', ...NUM_TYPES];
const TCODE = { int: T.I32, uint: T.U32, int64: T.I64, uint64: T.U64, float: T.F32, double: T.F64 };
const isNum = (t) => t in TCODE;
const isIntT = (t) => t === 'int' || t === 'uint' || t === 'int64' || t === 'uint64';
const isFltT = (t) => t === 'float' || t === 'double';
const cellsOf = (t) => (t?.struct ? t.cells : t === 'bool' ? 1 : t === 'void' ? 0 : T_CELLS[TCODE[t]]);

export const KEYWORDS = new Set([
  'program', 'cycle', 'input', 'output', 'var', 'const', 'timer', 'init', 'loop', 'end',
  'if', 'then', 'elsif', 'else', 'and', 'or', 'not', 'true', 'false',
  ...TYPE_WORDS, 'pwm', 'func', 'return', 'switch', 'case', 'for', 'retain',
]);
// Words with a meaning only in one place ('for i = 0 to 9 step 2'): still
// usable as names elsewhere.
// ('struct Name … end' at the top, 'inout' before a parameter): still usable
// as names elsewhere, so programs written before structs still compile.
export const CONTEXT_WORDS = new Set(['to', 'step', 'struct', 'inout']);

// Built-in functions (for the compiler, the editor's highlighting and help).
export const BUILTINS = {
  rise: { doc: 'rise(x): true for one cycle when x goes false -> true' },
  fall: { doc: 'fall(x): true for one cycle when x goes true -> false' },
  ton: { doc: 'ton(t, in, time): on-delay, true once in has been true for time' },
  tof: { doc: 'tof(t, in, time): off-delay, stays true for time after in goes false' },
  blink: { doc: 'blink(t, time): toggles every time (on first)' },
  elapsed: { doc: 'elapsed(t): elapsed ms of timer t' },
  min: { doc: 'min(a, b): the smaller (any number type)' },
  max: { doc: 'max(a, b): the larger (any number type)' },
  abs: { doc: 'abs(x): absolute value (any number type)' },
  clamp: { doc: 'clamp(x, lo, hi): x limited to lo..hi (any number type)' },
  sqrt: { u: UO.SQRT, doc: 'sqrt(x): square root (float or double)' },
  sin: { u: UO.SIN, doc: 'sin(x): sine, x in radians' },
  cos: { u: UO.COS, doc: 'cos(x): cosine, x in radians' },
  tan: { u: UO.TAN, doc: 'tan(x): tangent, x in radians' },
  asin: { u: UO.ASIN, doc: 'asin(x): arc sine, in radians' },
  acos: { u: UO.ACOS, doc: 'acos(x): arc cosine, in radians' },
  atan: { u: UO.ATAN, doc: 'atan(x): arc tangent, in radians' },
  atan2: { x: X.ATAN2, doc: 'atan2(y, x): angle of the point (x, y), in radians' },
  exp: { u: UO.EXP, doc: 'exp(x): e to the power x' },
  ln: { u: UO.LN, doc: 'ln(x): natural logarithm' },
  log10: { u: UO.LOG10, doc: 'log10(x): base-10 logarithm' },
  pow: { x: X.POW, doc: 'pow(x, y): x to the power y' },
  floor: { u: UO.FLOOR, doc: 'floor(x): round down to a whole number' },
  ceil: { u: UO.CEIL, doc: 'ceil(x): round up to a whole number' },
  round: { u: UO.ROUND, doc: 'round(x): round to the nearest whole number (halves away from 0)' },
  trunc: { u: UO.TRUNC, doc: 'trunc(x): drop the fraction (round toward 0)' },
  map: { doc: 'map(x, in_lo, in_hi, out_lo, out_hi): rescale an int linearly' },
  mapf: { doc: 'mapf(x, in_lo, in_hi, out_lo, out_hi): rescale a float linearly' },
  pwm_freq: { doc: 'pwm_freq(out, hz): set the frequency of a pwm output' },
};
// Every function a program can call without declaring it: the built-ins and
// the HVAC library (for the editor's highlighting, autocomplete and help).
export const ALL_FUNCS = { ...BUILTINS, ...LIBRARY };
// Built-in constants (untyped: they take the precision of where they are used).
export const CONSTANTS = { PI: Math.PI, E: Math.E };

// Library functions written in TinyScan, compiled in only when used.
const PRELUDE = `
func map(x: int, in_lo: int, in_hi: int, out_lo: int, out_hi: int): int
  if in_hi == in_lo then
    return out_lo
  end
  return out_lo + (x - in_lo) * (out_hi - out_lo) / (in_hi - in_lo)
end
func mapf(x: float, in_lo: float, in_hi: float, out_lo: float, out_hi: float): float
  if in_hi == in_lo then
    return out_lo
  end
  return out_lo + (x - in_lo) * (out_hi - out_lo) / (in_hi - in_lo)
end
${FUNCS_SRC}`;

// An HVAC block (hvac.js) for a program that calls it n times: the shared
// function is named after the block, its state arrays get names no program
// can write ('pid#i'), with n elements, and every token the place of the
// first call, so a message about it points there.
function instantiate(src, name, n, at) {
  let toks = lex(src).map((t) => ({ ...t, line: at.line, col: at.col }));
  if (n === 1) {
    // called once: plain variables, and no call number
    const out = [];
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i], w = (j, v) => toks[i + j]?.v === v;
      if (t.v === '[' && (w(1, 'k') || w(1, '_N_')) && w(2, ']')) { i += 2; continue; }
      if (t.v === '(' && w(1, 'k') && w(2, ':') && w(3, 'int')) { out.push(t); i += w(4, ',') ? 4 : 3; continue; }
      out.push(t);
    }
    toks = out;
  }
  for (const t of toks) {
    if (t.t !== 'id') continue;
    if (t.v === '_N_') Object.assign(t, { t: 'num', v: BigInt(n), float: false, hex: false, time: false });
    else if (t.v === '_DT_') t.v = '#dt';
    else if (t.v.startsWith('_S_')) t.v = t.v.length > 3 ? `${name}#${t.v.slice(3)}` : name;
    else if (t.v.startsWith('_C_')) t.v = t.v.length > 3 ? `#clock.${t.v.slice(3)}` : '#clock';
  }
  const p = parse(toks, { prelude: true });
  for (const d of p.decls) d.lib = true;
  for (const f of p.funcs) if (name) { f.block = name; f.numbered = n > 1; }
  return p;
}

export const DEFAULT_BOARD = { name: 'Generic', DI: 8, DO: 8, AI: 4, AO: 4, PWM: 2 };

const TIME_UNITS = { ms: 1, s: 1000, m: 60000, h: 3600000 };

class CompileError extends Error {
  constructor(msg, line, col) { super(msg); this.line = line; this.col = col; }
}

// ---------------------------------------------------------------- lexer
const U64_MAX = (1n << 64n) - 1n;

export function lex(src) {
  const toks = [];
  let i = 0, line = 1, col = 1;
  const adv = (n = 1) => { for (let k = 0; k < n; k++) { if (src[i] === '\n') { line++; col = 1; } else col++; i++; } };
  while (i < src.length) {
    const c = src[i];
    if (c === '\n' || c === ' ' || c === '\t' || c === '\r') { adv(); continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') adv(); continue; }
    if (c === '/' && src[i + 1] === '*') {
      const l = line, cc = col;
      adv(2);
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) adv();
      if (i >= src.length) throw new CompileError('unterminated /* comment', l, cc);
      adv(2);
      continue;
    }
    const l = line, cc = col;
    if (/[0-9]/.test(c)) {
      const m = /^(0x[0-9a-fA-F_]+|0b[01_]+|[0-9][0-9_]*(\.[0-9][0-9_]*)?([eE][+-]?[0-9]+)?)([a-zA-Z_][a-zA-Z0-9_]*)?/.exec(src.slice(i));
      const digits = m[1].replace(/_/g, '');
      const based = /^0[xb]/.test(digits);
      const isFloat = !based && (m[2] !== undefined || m[3] !== undefined);
      let v = isFloat ? Number(digits) : digits.startsWith('0b') ? BigInt(digits) : BigInt(digits);
      let float = isFloat;
      if (m[4] !== undefined) {
        if (!(m[4] in TIME_UNITS)) throw new CompileError(`unknown number suffix '${m[4]}' (time units: ms, s, m, h)`, l, cc);
        if (isFloat) {
          const ms = v * TIME_UNITS[m[4]];
          if (!Number.isInteger(ms)) throw new CompileError('a time must be a whole number of milliseconds', l, cc);
          v = BigInt(ms);
          float = false;
        } else v *= BigInt(TIME_UNITS[m[4]]);
      }
      if (!float && v > U64_MAX) throw new CompileError('number too large (max 18446744073709551615)', l, cc);
      if (float && !Number.isFinite(v)) throw new CompileError('number too large', l, cc);
      toks.push({ t: 'num', v, float, hex: based, time: m[4] !== undefined, line: l, col: cc, len: m[0].length });
      adv(m[0].length);
      continue;
    }
    if (/[a-zA-Z_]/.test(c)) {
      const m = /^[a-zA-Z_][a-zA-Z0-9_]*/.exec(src.slice(i))[0];
      toks.push({ t: KEYWORDS.has(m) ? 'kw' : 'id', v: m, line: l, col: cc, len: m.length });
      adv(m.length);
      continue;
    }
    const two = src.substr(i, 2);
    if (['==', '!=', '<=', '>=', '<<', '>>', '..'].includes(two)) { toks.push({ t: 'op', v: two, line: l, col: cc, len: 2 }); adv(2); continue; }
    if ('+-*/%&|^~<>=(),:@[].'.includes(c)) { toks.push({ t: 'op', v: c, line: l, col: cc, len: 1 }); adv(); continue; }
    throw new CompileError(`unexpected character '${c}'`, l, cc);
  }
  toks.push({ t: 'eof', v: '<end of file>', line, col, len: 0 });
  return toks;
}

// ---------------------------------------------------------------- parser
function parse(toks, { prelude = false } = {}) {
  let p = 0;
  const peek = () => toks[p];
  const next = () => toks[p++];
  const is = (t, v) => toks[p].t === t && (v === undefined || toks[p].v === v);
  const isKw = (v) => is('kw', v);
  const isOp = (v) => is('op', v);
  const fail = (msg, tok = peek()) => { throw new CompileError(msg, tok.line, tok.col); };
  const desc = (tok) => (tok.t === 'eof' ? 'end of file' : `'${tok.v}'`);
  const expectKw = (v) => {
    if (isKw(v)) return next();
    if (isOp('=')) fail("'=' is assignment; use '==' to compare");
    return fail(`expected '${v}', found ${desc(peek())}`);
  };
  const expectOp = (v) => (isOp(v) ? next() : fail(`expected '${v}', found ${desc(peek())}`));
  const expectId = (what) => {
    if (is('id')) return next();
    if (is('kw')) fail(`'${peek().v}' is a keyword and cannot be used as ${what}`);
    return fail(`expected ${what}, found ${desc(peek())}`);
  };

  // Nesting limits: deep recursion would overflow the JS stack (in the parser
  // or the code generator), and a saved source that crashes the compiler
  // would break the IDE on every start.
  const MAX_NEST = 100, MAX_DEPTH = 1000;
  let nest = 0;
  const deeper = (fn) => {
    if (++nest > MAX_NEST) fail(`nested too deeply (more than ${MAX_NEST} levels of brackets, operators or if-blocks)`);
    try { return fn(); } finally { nest--; }
  };
  const node = (n) => {
    n.d = 1 + Math.max(n.a?.d ?? 0, n.b?.d ?? 0, n.e?.d ?? 0, n.idx?.d ?? 0, n.base?.d ?? 0);
    if (n.d > MAX_DEPTH) fail(`expression too long (more than ${MAX_DEPTH} operators in a chain): split it with a variable`, n);
    return n;
  };

  const prog = { name: null, cycle: null, decls: [], funcs: [], init: null, loop: null };
  let inFunc = null, inRet = null;

  if (!prelude && isKw('program')) { next(); prog.name = expectId('a program name').v; }

  while (!is('eof')) {
    const tok = peek();
    if (isKw('cycle')) {
      next();
      if (prog.cycle) fail('cycle is already set', tok);
      const e = parseExpr();
      prog.cycle = { expr: e, line: tok.line, col: tok.col };
    } else if (isKw('input') || isKw('output')) {
      const kind = next().v;
      const names = parseNames();
      expectOp(':');
      const ty = parseType(kind === 'output');
      expectOp('@');
      const slotTok = expectId('an IO slot like DI0');
      const m = /^(DI|DO|AI|AO|PWM)([0-9]+)$/.exec(slotTok.v); // otherwise a board's named slot, e.g. BOOT
      if (names.length !== 1) fail('declare one IO variable per line', names[1]);
      let init = null;
      if (isOp('=')) { next(); init = parseExpr(); }
      prog.decls.push({ k: kind, name: names[0].v, tok: names[0], ty, io: m ? IO[m[1]] : null, chan: m ? Number(m[2]) : 0, slotTok, init });
    } else if (isKw('var')) {
      prog.decls.push(...parseVar(true));
    } else if (isKw('retain')) {
      next();
      if (!isKw('var')) fail(`expected 'var' after 'retain' (retain var name : type), found ${desc(peek())}`);
      prog.decls.push(...parseVar(true).map((d) => ({ ...d, retain: tok })));
    } else if (isKw('const')) {
      next();
      const n = expectId('a constant name');
      let ty = null;
      if (isOp(':')) { next(); ty = parseType(); }
      expectOp('=');
      prog.decls.push({ k: 'const', name: n.v, tok: n, ty, init: parseExpr() });
    } else if (isKw('timer')) {
      next();
      for (const n of parseNames()) prog.decls.push({ k: 'timer', name: n.v, tok: n });
    } else if (isKw('func')) {
      prog.funcs.push(parseFunc());
    } else if (is('id', 'struct') && toks[p + 1].t === 'id') {
      prog.decls.push(parseStruct());
    } else if (isKw('init')) {
      next();
      if (prog.init) fail('only one init block is allowed', tok);
      if (prog.loop) fail('init must come before loop', tok);
      prog.init = parseBlock(['end']);
      expectKw('end');
    } else if (isKw('loop')) {
      next();
      if (prog.loop) fail('only one loop block is allowed', tok);
      prog.loop = parseBlock(['end']);
      expectKw('end');
    } else if (is('id') && toks[p + 1].t === 'op' && toks[p + 1].v === '=') {
      fail('statements must be inside the loop ... end (or init ... end) block');
    } else {
      fail(`expected a declaration, 'func', 'init' or 'loop', found ${desc(tok)}`);
    }
  }
  if (!prelude && !prog.loop) fail("the program has no 'loop ... end' block", peek());
  return prog;

  function parseNames() {
    const names = [expectId('a name')];
    while (isOp(',')) { next(); names.push(expectId('a name')); }
    return names;
  }
  // a type word, or the name of a struct (looked up by the code generator)
  function parseType(allowPwm = false) {
    if (TYPE_WORDS.includes(peek().v) && is('kw')) return next().v;
    if (allowPwm && isKw('pwm')) return next().v;
    if (is('id')) { const t = next(); return { sname: t.v, tok: t }; }
    return fail(`expected a type (${TYPE_WORDS.join(', ')}${allowPwm ? ', pwm' : ''} or a struct), found ${desc(peek())}`);
  }
  // struct Name
  //   field, field : type [ [size] ] [= default]
  // end
  function parseStruct() {
    const tok = next();
    const name = expectId('a struct name');
    const fields = [];
    while (!isKw('end')) {
      if (is('eof')) fail(`missing 'end' of struct ${name.v}`, tok);
      if (!is('id')) fail(`expected a field (name : type) or 'end' in struct ${name.v}, found ${desc(peek())}`);
      const names = parseNames();
      const { ty, size, init } = parseTail(true, names[0], 'field');
      for (const n of names) fields.push({ name: n.v, tok: n, ty, size, init });
    }
    expectKw('end');
    if (!fields.length) fail(`struct ${name.v} has no fields`, name);
    return { k: 'struct', name: name.v, tok: name, fields, line: tok.line, col: tok.col };
  }
  function parseVar(top = false) {
    const tok = next();
    const names = parseNames();
    const { ty, size, init } = parseTail(top, names[0]);
    return names.map((n) => ({ k: 'var', name: n.v, tok: n, ty, size, init, line: tok.line, col: tok.col }));
  }
  // ': type [size] = value' of a variable or a field
  function parseTail(top, first, what = 'variable') {
    let ty = null, init = null, size = null;
    if (isOp(':')) {
      next();
      ty = parseType();
      if (isOp('[')) {
        const bt = next();
        if (!top) fail('arrays must be declared at the top of the program, not inside a func', bt);
        size = parseExpr();
        expectOp(']');
      }
    }
    if (isOp('=')) {
      next();
      if (isOp('[')) {
        const lt = next();
        const items = [];
        if (!isOp(']')) {
          items.push(parseExpr());
          while (isOp(',')) { next(); items.push(parseExpr()); }
        }
        expectOp(']');
        init = { k: 'list', items, line: lt.line, col: lt.col };
      } else init = parseExpr();
    }
    if (what === 'field' && !ty) fail(`give field '${first.v}' a type: ${first.v} : float`, first);
    if (!ty && !init) fail(`give '${first.v}' a type (': int', ': float' …) or an initial value`);
    return { ty, size, init };
  }
  function parseFunc() {
    const tok = next();
    if (inFunc) fail('a func cannot be declared inside another func', tok);
    const name = expectId('a function name');
    expectOp('(');
    const params = [];
    if (!isOp(')')) {
      do {
        if (params.length) next();
        // 'inout x : T': the argument is a variable, copied in and back out
        const inout = is('id', 'inout') && toks[p + 1].t === 'id' ? !!next() : false;
        const n = expectId('a parameter name');
        expectOp(':');
        params.push({ name: n.v, tok: n, ty: parseType(), inout });
      } while (isOp(','));
    }
    expectOp(')');
    let ret = 'void';
    if (isOp(':')) { next(); ret = parseType(); }
    inFunc = name.v;
    inRet = ret;
    const body = parseBlock(['end']);
    inFunc = inRet = null;
    const endLine = peek().line;
    expectKw('end');
    return { name: name.v, tok: name, params, ret, body, line: tok.line, endLine, col: tok.col, prelude };
  }
  function parseBlock(enders) { return deeper(() => parseBlockInner(enders)); }
  function parseBlockInner(enders) {
    const body = [];
    while (!(is('kw') && enders.includes(peek().v))) {
      if (is('eof')) fail(`missing 'end'`);
      body.push(parseStmt());
    }
    return body;
  }
  function parseStmt() {
    const tok = peek();
    if (isKw('if')) {
      next();
      const arms = [];
      let cond = parseExpr();
      expectKw('then');
      arms.push({ cond, line: tok.line, body: parseBlock(['elsif', 'else', 'end']) });
      let elseBody = null;
      while (isKw('elsif')) {
        const et = next();
        cond = parseExpr();
        expectKw('then');
        arms.push({ cond, line: et.line, body: parseBlock(['elsif', 'else', 'end']) });
      }
      if (isKw('else')) { next(); elseBody = parseBlock(['end']); }
      expectKw('end');
      return { k: 'if', arms, elseBody, line: tok.line, col: tok.col };
    }
    if (isKw('switch')) {
      next();
      const sel = parseExpr();
      const cases = [];
      let elseBody = null, elseLine = 0;
      if (!isKw('case')) fail(`expected 'case' after the switch value, found ${desc(peek())}`);
      while (isKw('case')) {
        const ct = next();
        const labels = [];
        do {
          if (labels.length) next();
          const lo = parseExpr();
          if (isOp('..')) { next(); labels.push({ lo, hi: parseExpr() }); } else labels.push({ lo });
        } while (isOp(','));
        if (isOp(':')) next();
        cases.push({ labels, line: ct.line, col: ct.col, body: parseBlock(['case', 'else', 'end']) });
      }
      if (isKw('else')) { elseLine = next().line; elseBody = parseBlock(['end']); }
      expectKw('end');
      return { k: 'switch', sel, cases, elseBody, elseLine, line: tok.line, col: tok.col };
    }
    if (isKw('for')) {
      next();
      const v = expectId('a loop variable name');
      expectOp('=');
      const start = parseExpr();
      if (!(is('id', 'to'))) fail(`expected 'to' (for ${v.v} = first to last), found ${desc(peek())}`);
      next();
      const stop = parseExpr();
      let by = null;
      if (is('id', 'step')) { next(); by = parseExpr(); }
      const body = parseBlock(['end']);
      expectKw('end');
      return { k: 'for', name: v.v, tok: v, start, stop, by, body, line: tok.line, col: tok.col };
    }
    if (isKw('return')) {
      next();
      // a value follows unless the next token starts a new statement or ends the block
      const t = peek();
      const startsStmt = t.t === 'eof' || (t.t === 'kw' && ['end', 'else', 'elsif', 'case', 'if', 'switch', 'for', 'return', 'var', 'timer'].includes(t.v))
        || (t.t === 'id' && toks[p + 1].t === 'op' && toks[p + 1].v === '=')
        || (inRet === 'void' && t.line !== tok.line); // e.g. 'z.sp = 1' on the next line
      return { k: 'return', e: startsStmt ? null : parseExpr(), line: tok.line, col: tok.col };
    }
    if (isKw('var')) {
      if (!inFunc) fail("declare variables at the top of the program (or as locals inside a 'func')");
      return { k: 'local', decls: parseVar(), line: tok.line, col: tok.col };
    }
    if (isKw('timer')) {
      if (!inFunc) fail('declare timers at the top of the program');
      next();
      return { k: 'ltimer', names: parseNames(), line: tok.line, col: tok.col };
    }
    if (is('id')) {
      const n = next();
      if (isOp('(')) {
        p--;
        const call = parsePrimary();
        return { k: 'callstmt', call, line: n.line, col: n.col };
      }
      const target = parsePlace({ k: 'name', name: n.v, line: n.line, col: n.col });
      if (!isOp('=')) fail(`expected '=' after '${placeText(target)}' (assignment), found ${desc(peek())}`);
      next();
      return { k: 'assign', name: n.v, tok: n, target, expr: parseExpr(), line: n.line, col: n.col };
    }
    if (isKw('loop') || isKw('init')) fail(`'${tok.v}' blocks cannot be nested; is an 'end' missing above?`);
    if (isKw('func')) fail("a 'func' must be declared outside init/loop and other funcs; is an 'end' missing above?");
    if (isKw('retain')) fail('declare retained variables at the top of the program');
    return fail(`expected a statement (assignment, call, if, switch, for or return), found ${desc(tok)}`);
  }

  // precedence climbing, lowest first
  function parseExpr() { return deeper(() => parseBinary(0)); }
  function parseBinary(level) {
    const LEVELS = [['or'], ['and'], null /* not */, ['==', '!=', '<', '<=', '>', '>='], ['|', '^'], ['&'], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];
    if (level >= LEVELS.length) return parseUnary();
    if (LEVELS[level] === null) {
      if (isKw('not')) { const t = next(); return node({ k: 'un', op: 'not', e: deeper(() => parseBinary(level)), line: t.line, col: t.col }); }
      return parseBinary(level + 1);
    }
    let a = parseBinary(level + 1);
    for (;;) {
      const t = peek();
      if ((t.t === 'op' || t.t === 'kw') && LEVELS[level].includes(t.v)) {
        next();
        const b = parseBinary(level + 1);
        a = node({ k: 'bin', op: t.v, a, b, line: t.line, col: t.col });
        if (level === 3 && LEVELS[3].includes(peek().v) && peek().t === 'op') fail('chained comparison like a < b < c is not allowed; use (a < b) and (b < c)');
      } else return a;
    }
  }
  function parseUnary() {
    const t = peek();
    if (isOp('-') || isOp('~')) { next(); return node({ k: 'un', op: t.v, e: deeper(parseUnary), line: t.line, col: t.col }); }
    if (isKw('not')) { next(); return node({ k: 'un', op: 'not', e: deeper(parseUnary), line: t.line, col: t.col }); }
    return parsePrimary();
  }
  function parseArgs() {
    expectOp('(');
    const args = [];
    if (!isOp(')')) {
      args.push(parseExpr());
      while (isOp(',')) { next(); args.push(parseExpr()); }
    }
    expectOp(')');
    return args;
  }
  function parsePrimary() {
    const t = peek();
    if (is('num')) { next(); return { k: 'num', v: t.v, float: t.float, hex: t.hex, line: t.line, col: t.col }; }
    if (isKw('true') || isKw('false')) { next(); return { k: 'bool', v: t.v === 'true' ? 1 : 0, line: t.line, col: t.col }; }
    if (isOp('(')) { next(); const e = parseExpr(); expectOp(')'); return e; }
    if (is('kw') && TYPE_WORDS.includes(t.v) && toks[p + 1].t === 'op' && toks[p + 1].v === '(') {
      next();
      const args = parseArgs();
      if (args.length !== 1) fail(`${t.v}(x) converts one value`, t);
      return node({ k: 'conv', to: t.v, e: args[0], line: t.line, col: t.col });
    }
    if (is('id')) {
      next();
      if (isOp('(')) {
        const call = { k: 'call', name: t.v, args: parseArgs(), line: t.line, col: t.col };
        if (isOp('.') || isOp('[')) fail(`take a field or element of what ${t.v}(…) returns from a variable: v = ${t.v}(…), then v${isOp('.') ? '.x' : '[i]'}`);
        return call;
      }
      return parsePlace({ k: 'name', name: t.v, line: t.line, col: t.col });
    }
    if (isOp('=')) fail("'=' is assignment; use '==' to compare");
    return fail(`expected a value, found ${desc(t)}`);
  }
  // a name followed by elements and fields: a[i].sp, z.hist[2]
  function parsePlace(base) {
    let e = base;
    for (;;) {
      const t = peek();
      if (isOp('[')) {
        next();
        const idx = parseExpr();
        expectOp(']');
        e = node({ k: 'index', base: e, idx, line: base.line, col: base.col });
      } else if (isOp('.')) {
        next();
        const f = expectId('a field name');
        e = node({ k: 'field', base: e, name: f.v, line: t.line, col: t.col });
      } else return e;
    }
  }
}

// how a place reads in a message: zones[…].sp
const placeText = (e) => (e.k === 'name' ? e.name : e.k === 'index' ? `${placeText(e.base)}[…]` : `${placeText(e.base)}.${e.name}`);

// ---------------------------------------------------------------- code emitter
class Emitter {
  // ninstr: worst-case instructions run (code inside a for loop counts
  // `mult` times); calls: { fn, mult } of every call made.
  constructor(depth = 0) { this.b = []; this.depth = depth; this.max = depth; this.feat = 0; this.ninstr = 0; this.calls = []; this.mult = 1; this.v3 = false; }
  get pc() { return this.b.length; }
  raw(o, delta, ...bytes) {
    this.b.push(o, ...bytes);
    this.ninstr += this.mult;
    this.depth += delta;
    if (this.depth > this.max) this.max = this.depth;
  }
  op(o, ...bytes) { this.raw(o, OP_STACK[o], ...bytes); }
  push(v) {
    v |= 0;
    if (v === 0) this.op(OP.PUSH0);
    else if (v === 1) this.op(OP.PUSH1);
    else if (v >= -128 && v <= 127) this.op(OP.PUSH8, v & 0xff);
    else if (v >= -32768 && v <= 32767) this.op(OP.PUSH16, v & 0xff, (v >> 8) & 0xff);
    else this.op(OP.PUSH32, v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff);
  }
  push64(lo, hi) {
    const b = [];
    for (const w of [lo, hi]) b.push(w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff, (w >>> 24) & 0xff);
    this.op(OP.PUSH64, ...b);
  }
  load(s, cells = 1) {
    if (cells === 2) this.op(OP.LOAD2, s & 0xff, s >> 8);
    else if (s < 256) this.op(OP.LOAD, s); else this.op(OP.LOADW, s & 0xff, s >> 8);
  }
  store(s, cells = 1) {
    if (cells === 2) this.op(OP.STORE2, s & 0xff, s >> 8);
    else if (s < 256) this.op(OP.STORE, s); else this.op(OP.STOREW, s & 0xff, s >> 8);
  }
  slotOp(o, s) { this.op(o, s & 0xff, s >> 8); }
  xbin(t, k) {
    const w = T_CELLS[t];
    this.feat |= xbinFeature(t, k);
    this.raw(OP.XBIN, k >= X.EQ && k <= X.GE ? 1 - 2 * w : -w, (t << 5) | k);
  }
  xun(t, k) { this.feat |= xunFeature(t, k); this.raw(OP.XUN, 0, (t << 5) | k); }
  cvt(f, t) {
    if (f === t) return;
    this.feat |= typeFeature(f) | typeFeature(t);
    this.raw(OP.CVT, T_CELLS[t] - T_CELLS[f], (f << 4) | t);
  }
  drop(n) { if (n) this.raw(OP.DROP, -n, n); }
  // the stack a call needs is known once its callee is compiled: see stackOf
  call(fn) {
    this.calls.push({ fn, mult: this.mult, depth: this.depth });
    this.raw(OP.CALL, fn.outCells - fn.argCells, fn.idx);
  }
  // array element access: u16 base slot, u16 element count
  arr(o, base, n) { this.v3 = true; this.op(o, base & 0xff, base >> 8, n & 0xff, n >> 8); }
  // jump back to `target` (a for loop)
  jback(target) {
    const d = this.pc + 3 - target;
    if (d > 0xffff) throw new CompileError('for loop body too large', 0, 0);
    this.v3 = true;
    this.op(OP.JBACK, d & 0xff, d >> 8);
  }
  jump(o) { this.op(o, 0, 0); return this.pc - 2; } // returns patch position
  patch(at, target = this.pc) {
    const rel = target - (at + 2);
    if (rel > 32767) throw new CompileError('program section too large (jump out of range)', 0, 0);
    this.b[at] = rel & 0xff;
    this.b[at + 1] = (rel >> 8) & 0xff;
  }
}

const XOP = {
  '+': X.ADD, '-': X.SUB, '*': X.MUL, '/': X.DIV, '%': X.MOD, '&': X.BAND, '|': X.BOR, '^': X.BXOR,
  '<<': X.SHL, '>>': X.SHR, '==': X.EQ, '!=': X.NE, '<': X.LT, '<=': X.LE, '>': X.GT, '>=': X.GE,
};
// the classic int32 opcodes, by XBIN operation number
const I32_OP = [OP.ADD, OP.SUB, OP.MUL, OP.DIV, OP.MOD, OP.BAND, OP.BOR, OP.BXOR, OP.SHL, OP.SHR,
  OP.EQ, OP.NE, OP.LT, OP.LE, OP.GT, OP.GE, OP.MIN, OP.MAX];
// uint operations that are bit-for-bit the int ones
const U32_SAME = new Set([X.ADD, X.SUB, X.MUL, X.BAND, X.BOR, X.BXOR, X.SHL, X.EQ, X.NE]);
const ARITH = new Set(['+', '-', '*', '/', '%']);
const BITS = new Set(['&', '|', '^', '<<', '>>']);
const ORDER = new Set(['<', '<=', '>', '>=']);

// Exact constant arithmetic for untyped integer literals (BigInt).
function litIntOp(op, a, b, at) {
  switch (op) {
    case '+': return a + b;
    case '-': return a - b;
    case '*': return a * b;
    case '/': return b === 0n ? 0n : a / b;
    case '%': return b === 0n ? 0n : a % b;
    case '&': return a & b;
    case '|': return a | b;
    case '^': return a ^ b;
    case '<<': if (b < 0n || b > 64n) throw new CompileError('shift count must be 0..64 in a constant', at.line, at.col); return a << b;
    case '>>': if (b < 0n || b > 64n) throw new CompileError('shift count must be 0..64 in a constant', at.line, at.col); return a >> b;
    default: return null;
  }
}
const litCmp = (op, a, b) => +({ '==': a == b, '!=': a != b, '<': a < b, '<=': a <= b, '>': a > b, '>=': a >= b }[op]); // eslint-disable-line eqeqeq

// can a value of type `from` be used where `to` is wanted without losing anything?
const promotable = (from, to) => from === to
  || (from === 'int' && to === 'int64') || (from === 'uint' && (to === 'int64' || to === 'uint64'))
  || (from === 'float' && to === 'double') || ((from === 'int' || from === 'uint') && to === 'double');

const RANGE = {
  int: [-(1n << 31n), (1n << 31n) - 1n], uint: [0n, (1n << 32n) - 1n],
  int64: [-(1n << 63n), (1n << 63n) - 1n], uint64: [0n, U64_MAX],
};

// ---------------------------------------------------------------- compile
export function compile(src, board = DEFAULT_BOARD) {
  const errors = [];
  const warnings = [];
  const warn = (msg, node) => warnings.push({ severity: 'warning', msg, line: node?.line ?? 0, col: node?.col ?? 0 });
  try {
    const prog = parse(lex(src));
    const out = generate(prog, board, warn);
    return { ok: true, errors: [], warnings, ...out };
  } catch (e) {
    // Belt and braces: never let a source text crash the compiler.
    if (e instanceof RangeError) e = new CompileError('program too complex for the compiler', 1, 1);
    if (!(e instanceof CompileError)) throw e;
    errors.push({ severity: 'error', msg: e.message, line: e.line, col: e.col });
    return { ok: false, errors, warnings };
  }
}

function generate(prog, board, warn) {
  const globals = new Map();
  const symList = [];
  let nslots = 0;
  const ioUsed = new Map();
  let features = 0;

  const err = (msg, node) => { throw new CompileError(msg, node?.line ?? 0, node?.col ?? 0); };

  // ---- functions (user's, then library ones that are used)
  const funcs = new Map();
  const preludeFns = parse(lex(PRELUDE), { prelude: true }).funcs;
  for (const f of prog.funcs) {
    if (BUILTINS[f.name]) err(`'${f.name}' is a built-in function name`, f.tok);
    if (funcs.has(f.name)) err(`func '${f.name}' is already declared (line ${funcs.get(f.name).line})`, f.tok);
    funcs.set(f.name, f);
  }
  // the program's own func of the same name wins over a library one; a
  // variable may also have an HVAC library function's name
  const own = new Set(prog.funcs.map((f) => f.name));
  for (const f of preludeFns) if (!funcs.has(f.name)) funcs.set(f.name, f);
  // HVAC blocks: one function per block, every call numbered (k) for its own
  // state (like rise/fall); a clock at the start of init and loop times them
  const blockCalls = {}, sites = {}, inFunc = [];
  const findBlocks = (node, fn) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const x of node) findBlocks(x, fn); return; }
    if (node.k === 'call') sites[node.name] = (sites[node.name] ?? 0) + 1;
    if (node.k === 'call' && BLOCKS[node.name] && !own.has(node.name)) {
      (blockCalls[node.name] ??= []).push(node);
      node.blockK = blockCalls[node.name].length - 1;
      if (fn) inFunc.push([node, fn]);
    }
    for (const key of Object.keys(node)) if (key !== 'tok' && typeof node[key] === 'object') findBlocks(node[key], fn);
  };
  findBlocks([prog.init, prog.loop]);
  for (const f of prog.funcs) findBlocks(f.body, f.name);
  for (const [node, fn] of inFunc) {
    if ((sites[fn] ?? 0) > 1) warn(`${node.name}() in func ${fn}, which is called from ${sites[fn]} places, has one memory for all of them; call ${node.name}() where ${fn} is called, once for each`, node);
  }
  const addLib = ({ decls, funcs: fs }) => { prog.decls.push(...decls); for (const f of fs) funcs.set(f.name, f); };
  for (const [name, calls] of Object.entries(blockCalls)) addLib(instantiate(BLOCKS[name].src, name, calls.length, calls[0]));
  if (Object.keys(blockCalls).some((b) => BLOCKS[b].src.includes('_DT_'))) {
    addLib(instantiate(CLOCK, null, 0, { line: 1, col: 1 }));
    const tick = () => ({ k: 'callstmt', lib: true, call: { k: 'call', name: '#clock', args: [], line: 1, col: 1 }, line: 1, col: 1 });
    prog.loop.unshift(tick());
    if (prog.init) prog.init.unshift(tick());
  }

  // symbol lookup: the current function's scope first
  let scope = null; // Map of locals while compiling a func
  const loopScopes = []; // for-loop variables, innermost last
  let loopDepth = 0;
  const lookup = (name) => {
    for (let i = loopScopes.length - 1; i >= 0; i--) { const s = loopScopes[i].get(name); if (s) return s; }
    return scope?.get(name) ?? globals.get(name);
  };

  // ---- typing: infer() sets e.ty (and e.cv for constants); coerce() fixes
  // untyped literals and inserts lossless promotions.
  const tyName = (t) => (t?.struct ? t.name : t === 'ilit' ? 'an integer constant' : t === 'flit' ? 'a float constant' : t);
  const convHint = (to) => (isNum(to) ? `; convert with ${to}(x)` : '');

  const fitLit = (e, to, quiet) => {
    const v = e.cv;
    if (to === 'bool') err(`expected a bool, got ${tyName(e.ty)}`, e);
    if (e.ty === 'flit') {
      if (!isFltT(to)) err(`a float value can't be used as ${to}${convHint(to)}`, e);
      return to === 'float' ? Math.fround(v) : v;
    }
    if (isFltT(to)) return to === 'float' ? Math.fround(Number(v)) : Number(v);
    const [lo, hi] = RANGE[to];
    const signed = to === 'int' || to === 'int64';
    const bits = to === 'int' || to === 'uint' ? 32 : 64;
    // a hex/binary constant may give the bit pattern of a signed value
    const ok = (v >= lo && v <= hi) || (e.hex && signed && v >= 0n && v < 1n << BigInt(bits));
    if (!ok && !quiet) {
      // a literal that doesn't fit is a mistake; a computed constant wraps like C
      if (e.k === 'num' || e.k === 'name') err(`${v} does not fit in ${to} (${lo}..${hi})`, e);
      warn(`constant expression overflows ${to}: its value ${v} wraps around`, e);
    }
    if (bits === 32) return signed ? Number(BigInt.asIntN(32, v)) : Number(BigInt.asUintN(32, v));
    return signed ? BigInt.asIntN(64, v) : BigInt.asUintN(64, v);
  };
  // a constant shift at width `to`: the count wraps quietly, like the device's (count & 31)
  const shiftLit = (e, to, quiet) => nxbin(TCODE[to], XOP[e.op], fitLit(e.a, to, quiet), fitLit(e.b, to, true));
  // default type of an untyped constant
  const litDefault = (e) => {
    if (e.ty === 'flit') return 'float';
    const v = e.cv;
    if (v >= RANGE.int[0] && v <= RANGE.int[1]) return 'int';
    if (e.hex && v >= 0n && v <= RANGE.uint[1]) return 'int';
    if (v >= RANGE.int64[0] && v <= RANGE.int64[1]) return 'int64';
    return 'uint64';
  };

  function coerce(e, to, what) {
    if (e.ty === to) return e;
    if (to?.struct || e.ty?.struct) err(`${what} needs ${to === 'bool' ? 'a bool' : tyName(to)}, got ${tyName(e.ty)}`, e);
    if (e.lshift && isIntT(to)) {
      // a shift of constants is done at the width its use needs: 1 << 40 is 2^40 as int64
      e.cv = shiftLit(e, to, false);
      e.ty = to;
      return e;
    }
    if (e.ty === 'ilit' || e.ty === 'flit') {
      if (to === 'bool' && what) err(`${what} needs a bool, got ${tyName(e.ty)}`, e);
      e.cv = fitLit(e, to);
      e.ty = to;
      return e;
    }
    if (isNum(e.ty) && isNum(to) && promotable(e.ty, to)) {
      const n = { k: 'promote', e, ty: to, line: e.line, col: e.col };
      if (e.cv !== undefined) n.cv = ncvt(TCODE[e.ty], TCODE[to], e.cv);
      return n;
    }
    const want = to === 'bool' ? 'a bool' : tyName(to);
    return err(`${what} needs ${want}, got ${tyName(e.ty)}${isNum(to) && isNum(e.ty) ? convHint(to) : ''}`, e);
  }
  // final type of an expression whose context gives none (e.g. var x = 1.5)
  const settle = (e) => (e.ty === 'ilit' || e.ty === 'flit' ? coerce(e, litDefault(e)) : e);

  // a common type for the operands of a binary operator
  function unify(e, a, b) {
    const ta = a.ty, tb = b.ty;
    if (ta === tb) return ta;
    const lit = (t) => t === 'ilit' || t === 'flit';
    if (lit(ta) && lit(tb)) return 'flit';
    if (lit(ta) || lit(tb)) {
      const [l, t] = lit(ta) ? [ta, tb] : [tb, ta];
      if (!isNum(t)) return err(`cannot combine ${tyName(t)} with a number`, e);
      if (l === 'flit' && !isFltT(t)) return err(`cannot mix ${t} with a float value${convHint('float')} (or ${t}(…) the value)`, e);
      return t;
    }
    if (isNum(ta) && isNum(tb)) {
      if (promotable(ta, tb)) return tb;
      if (promotable(tb, ta)) return ta;
      return err(`cannot mix ${ta} and ${tb}: convert one, e.g. ${tb}(x)`, e);
    }
    return err(`cannot combine ${ta} with ${tb}`, e);
  }

  const fold = (e, ty, v) => { e.ty = ty; e.cv = v; return ty; };

  function infer(e) {
    switch (e.k) {
      case 'num':
        return fold(e, e.float ? 'flit' : 'ilit', e.v);
      case 'bool':
        return fold(e, 'bool', e.v);
      case 'name': {
        const s = lookup(e.name);
        if (!s && e.name in CONSTANTS) return fold(e, 'flit', CONSTANTS[e.name]);
        if (s?.kind === 'const') { e.sym = s; e.hex = s.hex; return fold(e, s.ty, s.value); }
        return inferPlace(e);
      }
      case 'index': case 'field': return inferPlace(e);
      case 'un': {
        const t = infer(e.e);
        if (e.op === 'not') {
          e.e = coerce(e.e, 'bool', "'not'");
          e.ty = 'bool';
          if (e.e.cv !== undefined) e.cv = e.e.cv ? 0 : 1;
          return 'bool';
        }
        if (e.op === '~' && !(t === 'ilit' || isIntT(t))) err(`'~' needs an integer, got ${tyName(t)}`, e);
        if (!(t === 'ilit' || t === 'flit' || isNum(t))) err(`unary '${e.op}' needs a number, got ${tyName(t)}`, e);
        e.ty = t;
        if (e.e.cv !== undefined) {
          if (t === 'ilit') e.cv = e.op === '-' ? -e.e.cv : ~e.e.cv;
          else if (t === 'flit') e.cv = -e.e.cv;
          else e.cv = nxun(TCODE[t], e.op === '-' ? UO.NEG : UO.BNOT, e.e.cv);
        }
        return t;
      }
      case 'bin': {
        infer(e.a); infer(e.b);
        if (e.op === 'and' || e.op === 'or') {
          e.a = coerce(e.a, 'bool', `'${e.op}'`);
          e.b = coerce(e.b, 'bool', `'${e.op}'`);
          if (e.a.cv !== undefined && e.b.cv !== undefined) e.cv = e.op === 'and' ? e.a.cv & e.b.cv : e.a.cv | e.b.cv;
          return (e.ty = 'bool');
        }
        if ((e.op === '==' || e.op === '!=') && (e.a.ty === 'bool' || e.b.ty === 'bool')) {
          if (e.a.ty !== e.b.ty) err(`cannot compare ${tyName(e.a.ty)} with ${tyName(e.b.ty)}`, e);
          e.opTy = 'bool';
          if (e.a.cv !== undefined && e.b.cv !== undefined) e.cv = +((e.a.cv === e.b.cv) === (e.op === '=='));
          return (e.ty = 'bool');
        }
        const what = `'${e.op}'`;
        for (const s of [e.a, e.b]) {
          if (!(s.ty === 'ilit' || s.ty === 'flit' || isNum(s.ty))) err(`${what} needs ${BITS.has(e.op) ? 'integers' : 'numbers'}, got ${tyName(s.ty)}`, s);
        }
        let u = unify(e, e.a, e.b);
        if (BITS.has(e.op) && !(u === 'ilit' || isIntT(u))) err(`${what} needs integers, got ${tyName(u)}`, e);
        const cmp = ORDER.has(e.op) || e.op === '==' || e.op === '!=';
        if (u === 'ilit' || u === 'flit') {
          if (e.a.cv === undefined || e.b.cv === undefined) u = 'int';
          else if (u === 'ilit' && (e.op === '<<' || e.op === '>>')) {
            // shifts need a width: the context gives it (see coerce); alone, the left operand's own type
            e.lshift = true;
            e.cv = BigInt(shiftLit(e, litDefault(e.a), true));
            return (e.ty = 'ilit');
          } else if (u === 'ilit') {
            const r = cmp ? litCmp(e.op, e.a.cv, e.b.cv) : litIntOp(e.op, e.a.cv, e.b.cv, e);
            return fold(e, cmp ? 'bool' : 'ilit', r);
          } else {
            const a = Number(e.a.cv), b = Number(e.b.cv);
            if (cmp) return fold(e, 'bool', litCmp(e.op, a, b));
            const r = { '+': a + b, '-': a - b, '*': a * b, '/': a / b, '%': a % b }[e.op];
            return fold(e, 'flit', r);
          }
        }
        e.a = coerce(e.a, u, what);
        e.b = coerce(e.b, u, what);
        e.opTy = u;
        e.ty = cmp ? 'bool' : u;
        if (e.a.cv !== undefined && e.b.cv !== undefined) e.cv = nxbin(TCODE[u], XOP[e.op], e.a.cv, e.b.cv);
        return e.ty;
      }
      case 'conv': {
        const from = infer(e.e);
        const to = e.to;
        if (to === 'bool') {
          if (from === 'bool') return fold(e, 'bool', e.e.cv);
          if (!(from === 'ilit' || from === 'flit' || isNum(from))) err(`bool(x) needs a number, got ${tyName(from)}`, e);
          e.e = settle(e.e);
          e.ty = 'bool';
          if (e.e.cv !== undefined) e.cv = +(e.e.cv != 0); // eslint-disable-line eqeqeq
          return 'bool';
        }
        if (from === 'bool') {
          if (to !== 'int') err(`a bool converts to int only: int(x)`, e);
          e.ty = 'int';
          e.fromBool = true;
          if (e.e.cv !== undefined) e.cv = e.e.cv;
          return 'int';
        }
        if (!(from === 'ilit' || from === 'flit' || isNum(from))) err(`${to}(x) needs a number, got ${tyName(from)}`, e);
        if (from === 'ilit') {
          // wrap like a C cast
          const bits = to === 'int' || to === 'uint' ? 32 : 64;
          const v = e.e.cv;
          if (isFltT(to)) return fold(e, to, to === 'float' ? Math.fround(Number(v)) : Number(v));
          const w = to === 'int' || to === 'int64' ? BigInt.asIntN(bits, v) : BigInt.asUintN(bits, v);
          return fold(e, to, bits === 32 ? Number(w) : w);
        }
        if (from === 'flit') {
          return fold(e, to, ncvt(T.F64, TCODE[to], e.e.cv));
        }
        e.ty = to;
        if (e.e.cv !== undefined) e.cv = ncvt(TCODE[from], TCODE[to], e.e.cv);
        return to;
      }
      case 'call': return inferCall(e);
    }
    return err('bad expression', e);
  }

  // ---- places: a variable, an array element, a struct field, or any chain
  // of them (zones[i].hist[2]). A place is its symbol, its type, a constant
  // offset in cells from the symbol's first slot, and the computed indexes
  // ('terms'), outermost first: each { idx, n, stride (cells) }. The
  // outermost computed index's array is the 'region' the VM's LDX/STX reach.
  const placeOf = (e) => {
    switch (e.k) {
      case 'name': {
        const s = lookup(e.name);
        if (!s) {
          if (funcs.has(e.name) || BUILTINS[e.name]) err(`'${e.name}' is a function: call it with (…)`, e);
          err(`'${e.name}' is not declared`, e);
        }
        if (s.kind === 'timer') err(`timer '${e.name}' can only be used inside ton/tof/blink/elapsed`, e);
        if (s.kind === 'const') err(`'${e.name}' is a constant`, e);
        return { sym: s, ty: s.ty, arr: s.arr, off: 0, terms: [], regionOff: 0, path: e.name };
      }
      case 'index': {
        const p = placeOf(e.base);
        if (!p.arr) err(`'${p.path}' is not an array`, e);
        const t = infer(e.idx);
        if (t === 'ilit') e.idx = coerce(e.idx, 'int', 'an array index');
        else if (t !== 'int' && t !== 'uint') err(`an array index must be int or uint, got ${tyName(t)}${isNum(t) ? '; convert with int(x)' : ''}`, e.idx);
        const ec = cellsOf(p.ty);
        if (e.idx.cv !== undefined) {
          const i = e.idx.ty === 'uint' ? e.idx.cv >>> 0 : e.idx.cv;
          if (i < 0 || i >= p.arr) err(`index ${i} is outside '${p.path}' (0..${p.arr - 1})`, e.idx);
          p.off += i * ec;
        } else {
          if (!p.terms.length) p.regionOff = p.off;
          p.terms.push({ idx: e.idx, n: p.arr, stride: ec });
        }
        p.arr = undefined;
        p.path += '[…]';
        return p;
      }
      case 'field': {
        const p = placeOf(e.base);
        if (p.arr) err(`'${p.path}' is an array: pick an element first, e.g. ${p.path}[0].${e.name}`, e);
        if (!p.ty?.struct) err(`'${p.path}' is ${tyName(p.ty)}, not a struct: it has no fields`, e);
        const f = p.ty.fields.get(e.name);
        if (!f) err(`struct ${p.ty.name} has no field '${e.name}' (fields: ${p.ty.list.map((x) => x.name).join(', ')})`, e);
        p.off += f.off;
        p.ty = f.ty;
        p.arr = f.arr;
        p.path += `.${e.name}`;
        return p;
      }
    }
    return err('bad place', e);
  };
  function inferPlace(e) {
    const p = placeOf(e);
    if (p.arr) err(`'${p.path}' is an array: use one element, e.g. ${p.path}[0]`, e);
    e.place = p;
    e.sym = p.sym;
    e.ty = p.ty;
    return e.ty;
  }
  const isPlace = (e) => e.k === 'name' || e.k === 'index' || e.k === 'field';

  const timerArg = (e, i) => {
    const a = e.args[i];
    const s = a.k === 'name' ? lookup(a.name) : null;
    if (!s || s.kind !== 'timer') err(`argument ${i + 1} of ${e.name} must be a timer (declare it with 'timer name')`, a);
    a.sym = s;
    return s;
  };
  const argc = (e, n) => { if (e.args.length !== n) err(`${e.name} takes ${n} argument(s): ${BUILTINS[e.name]?.doc ?? ''}`, e); };

  function inferCall(e) {
    const bi = BUILTINS[e.name];
    const fn = funcs.get(e.name);
    if (fn && !(bi && !fn.prelude)) {
      if (e.kAdded) return e.ty; // typed already
      const fname = e.name;
      resolveFn(fn);
      // a block's first parameter is the call's number, given by the compiler
      const ps = fn.numbered ? fn.params.slice(1) : fn.params;
      if (e.args.length !== ps.length) err(`${fname} takes ${ps.length} argument(s)${LIBRARY[fname] ? `: ${LIBRARY[fname].doc}` : ''}`, e);
      e.args = e.args.map((a, i) => {
        const what = `argument ${i + 1} (${ps[i].name}) of ${fname}`;
        if (!ps[i].inout) { infer(a); return coerce(a, ps[i].ty, what); }
        // inout: a variable of exactly the parameter's type, copied in and back
        const bad = () => err(`${what} is 'inout': give a variable, an element or a field of type ${tyName(ps[i].ty)}`, a);
        if (!isPlace(a)) bad();
        const s = a.k === 'name' ? lookup(a.name) : null;
        if (s?.kind === 'const') bad();
        infer(a);
        writable(a.place.sym, a.place.path, a);
        if (a.ty !== ps[i].ty) err(`${what} is 'inout' ${tyName(ps[i].ty)}, got ${tyName(a.ty)}: it must be a variable of exactly that type`, a);
        return a;
      });
      if (fn.numbered) { e.args.unshift({ k: 'num', v: BigInt(e.blockK), ty: 'int', cv: e.blockK, line: e.line, col: e.col }); e.kAdded = true; }
      e.fn = fn;
      e.ty = fn.ret;
      return e.ty;
    }
    if (!bi) err(`unknown function '${e.name}' (built-ins: ${Object.keys(BUILTINS).join(', ')})`, e);
    e.bi = e.name;
    switch (e.name) {
      case 'rise': case 'fall':
        argc(e, 1); infer(e.args[0]); e.args[0] = coerce(e.args[0], 'bool', `argument 1 of ${e.name}`);
        return (e.ty = 'bool');
      case 'ton': case 'tof':
        argc(e, 3); timerArg(e, 0);
        infer(e.args[1]); e.args[1] = coerce(e.args[1], 'bool', `argument 2 of ${e.name}`);
        infer(e.args[2]); e.args[2] = coerce(e.args[2], 'int', `argument 3 of ${e.name}`);
        return (e.ty = 'bool');
      case 'blink':
        argc(e, 2); timerArg(e, 0);
        infer(e.args[1]); e.args[1] = coerce(e.args[1], 'int', `argument 2 of ${e.name}`);
        return (e.ty = 'bool');
      case 'elapsed':
        argc(e, 1); timerArg(e, 0);
        return (e.ty = 'int');
      case 'pwm_freq': {
        argc(e, 2);
        const a = e.args[0];
        const s = a.k === 'name' ? lookup(a.name) : null;
        if (!s || s.io !== IO.PWM) err("argument 1 of pwm_freq must be a 'pwm' output", a);
        a.sym = s;
        infer(e.args[1]); e.args[1] = coerce(e.args[1], 'int', 'argument 2 of pwm_freq');
        return (e.ty = 'void');
      }
      case 'min': case 'max': case 'abs': case 'clamp': {
        argc(e, e.name === 'abs' ? 1 : e.name === 'clamp' ? 3 : 2);
        e.args.forEach(infer);
        for (const a of e.args) if (!(a.ty === 'ilit' || a.ty === 'flit' || isNum(a.ty))) err(`${e.name} needs numbers, got ${tyName(a.ty)}`, a);
        if (e.args.every((a) => a.ty === 'ilit' || a.ty === 'flit')) {
          // all constants: fold exactly and stay an untyped constant, like 2 * 3
          const fl = e.args.some((a) => a.ty === 'flit');
          const v = e.args.map((a) => (fl ? Number(a.cv) : a.cv));
          const lt = (x, y) => x < y;
          const mn = (x, y) => (lt(y, x) ? y : x), mx = (x, y) => (lt(x, y) ? y : x);
          const r = e.name === 'abs' ? (lt(v[0], fl ? 0 : 0n) ? -v[0] : v[0]) : e.name === 'min' ? mn(v[0], v[1])
            : e.name === 'max' ? mx(v[0], v[1]) : mn(mx(v[0], v[1]), v[2]);
          return fold(e, fl ? 'flit' : 'ilit', r);
        }
        let u = e.args[0].ty;
        for (const a of e.args.slice(1)) u = unify(e, { ty: u }, a);
        e.args = e.args.map((a, i) => coerce(a, u, `argument ${i + 1} of ${e.name}`));
        e.ty = u;
        if (e.args.every((a) => a.cv !== undefined)) {
          const t = TCODE[u], v = e.args.map((a) => a.cv);
          e.cv = e.name === 'abs' ? nxun(t, UO.ABS, v[0]) : e.name === 'min' ? nxbin(t, X.MIN, v[0], v[1])
            : e.name === 'max' ? nxbin(t, X.MAX, v[0], v[1]) : clampVal(t, v[0], v[1], v[2]);
        }
        return u;
      }
      default: { // math
        argc(e, bi.x !== undefined ? 2 : 1);
        e.args.forEach(infer);
        let u = e.args[0].ty;
        for (const a of e.args.slice(1)) u = unify(e, { ty: u }, a);
        if (u === 'ilit' || u === 'flit') u = 'float';
        if (!isFltT(u)) err(`${e.name} needs a float or double, got ${tyName(u)}; convert with float(x)`, e);
        e.args = e.args.map((a, i) => coerce(a, u, `argument ${i + 1} of ${e.name}`));
        e.ty = u;
        if (e.args.every((a) => a.cv !== undefined)) {
          const t = TCODE[u];
          e.cv = bi.x !== undefined ? nxbin(t, bi.x, e.args[0].cv, e.args[1].cv) : nxun(t, bi.u, e.args[0].cv);
        }
        return u;
      }
    }
  }
  // clamp for every type: int uses CLAMP; the others min(max(x, lo), hi)
  const clampVal = (t, x, lo, hi) => (t === T.I32 ? (x < lo ? lo : x > hi ? hi : x) : nxbin(t, X.MIN, nxbin(t, X.MAX, x, lo), hi));

  // typed entry point: infer and fit to `to` (or settle literals)
  const typed = (e, to, what) => { infer(e); return to ? coerce(e, to, what) : settle(e); };

  // ---- declarations
  const declare = (d, sym, map = globals) => {
    if (BUILTINS[d.name] || (funcs.has(d.name) && !funcs.get(d.name).prelude)) err(`'${d.name}' is a ${funcs.has(d.name) && !funcs.get(d.name).prelude ? 'func' : 'built-in function'} name`, d.tok);
    if (d.name in CONSTANTS) err(`'${d.name}' is a built-in constant`, d.tok);
    const prev = map.get(d.name); // a func's parameters and locals may shadow globals
    if (prev) err(`'${d.name}' is already declared (line ${prev.line})`, d.tok);
    sym.name = d.name;
    sym.line = d.tok.line;
    sym.reads = 0;
    sym.writes = 0;
    map.set(d.name, sym);
    symList.push(sym);
    return sym;
  };
  // While a function is compiled, its parameters and locals go in its frame
  // (see 'frames' below); everything else gets slots of its own.
  let frame = null;
  const alloc = (ty, count = 1) => {
    features |= ty?.struct ? ty.feat : isNum(ty) ? typeFeature(TCODE[ty]) : 0;
    if (frame) { const s = frame.next; frame.next += count * cellsOf(ty); return s; }
    const s = nslots; nslots += count * cellsOf(ty); return s;
  };

  // ---- structs: declared before they are used, in the order of the source,
  // so a struct can't contain itself. Fields are laid out in order; a 64-bit
  // field (or a struct with one) starts on an even cell, and such a struct
  // has an even size, so LDX2/STX2 reach its 64-bit fields in an array.
  const structs = new Map();
  const resolveType = (t) => {
    if (!t || typeof t === 'string') return t;
    const st = structs.get(t.sname);
    if (!st) err(`'${t.sname}' is not a type (${TYPE_WORDS.join(', ')}, or a struct declared above)`, t.tok);
    return st;
  };
  const resolveFn = (f) => {
    if (f.resolved) return;
    f.resolved = true;
    for (const prm of f.params) prm.ty = resolveType(prm.ty);
    f.ret = resolveType(f.ret);
  };
  const constArraySize = (size, name) => {
    const z = typed(size, 'int', `the size of '${name}'`);
    if (z.cv === undefined) err(`the size of array '${name}' must be a constant`, size);
    const n = Number(z.cv);
    if (n < 1 || n > 65535) err(`an array has 1 to 65535 elements, not ${n}`, size);
    return n;
  };
  // every scalar of a type, in memory order: { off, ty }
  const leavesOf = (ty, n = 1) => {
    const out = [], w = cellsOf(ty);
    for (let i = 0; i < n; i++) {
      if (ty.struct) for (const f of ty.list) for (const l of leavesOf(f.ty, f.arr ?? 1)) out.push({ off: i * w + f.off + l.off, ty: l.ty });
      else out.push({ off: i * w, ty });
    }
    return out;
  };
  // the layout's identity, for retained variables: Zone{sp:float,hist:int[4]}
  const tySig = (t) => (t?.struct ? `${t.name}{${t.list.map((f) => `${f.name}:${tySig(f.ty)}${f.arr ? `[${f.arr}]` : ''}`).join(',')}}` : t);
  const declareStruct = (d) => {
    if (structs.has(d.name)) err(`struct '${d.name}' is already declared (line ${structs.get(d.name).line})`, d.tok);
    const st = { struct: true, name: d.name, fields: new Map(), list: [], cells: 0, wide: false, feat: 0, defaults: [], line: d.tok.line };
    let off = 0;
    for (const fd of d.fields) {
      const ty = resolveType(fd.ty);
      if (st.fields.has(fd.name)) err(`struct ${d.name} already has a field '${fd.name}'`, fd.tok);
      if (ty === 'pwm') err('pwm is only for outputs; a field is bool, a number or a struct', fd.tok);
      const n = fd.size ? constArraySize(fd.size, fd.name) : 0;
      const wide = ty.struct ? ty.wide : cellsOf(ty) === 2;
      if (wide) { st.wide = true; if (off % 2) off++; }
      const f = { name: fd.name, ty, off, line: fd.tok.line };
      if (n) f.arr = n;
      const cells = (n || 1) * cellsOf(ty);
      st.feat |= ty.struct ? ty.feat : isNum(ty) ? typeFeature(TCODE[ty]) : 0;
      // default values: given, or the nested struct's
      if (ty.struct) {
        if (fd.init) err(`field '${fd.name}' is a struct: it takes the defaults of struct ${ty.name}`, fd.init);
        for (let i = 0; i < (n || 1); i++) for (const x of ty.defaults) st.defaults.push({ off: off + i * ty.cells + x.off, ty: x.ty, v: x.v });
      } else if (fd.init?.k === 'list') {
        if (!n) err(`field '${fd.name}' is not an array, so its default is one value, not a list`, fd.init);
        if (fd.init.items.length !== n) err(`field '${fd.name}' has ${n} elements but the list gives ${fd.init.items.length}`, fd.init);
        fd.init.items.forEach((it, i) => {
          const e = typed(it, ty, `element ${i} of field '${fd.name}'`);
          if (e.cv === undefined) err(`the default values of field '${fd.name}' must be constants`, it);
          if (!isZero(e.cv)) st.defaults.push({ off: off + i * cellsOf(ty), ty, v: e.cv });
        });
      } else if (fd.init) {
        if (n) err(`the default of array field '${fd.name}' is a list: = [a, b, …]`, fd.init);
        const e = typed(fd.init, ty, `the default of field '${fd.name}'`);
        if (e.cv === undefined) err(`the default of field '${fd.name}' must be a constant`, fd.init);
        if (!isZero(e.cv)) st.defaults.push({ off, ty, v: e.cv });
      }
      st.fields.set(fd.name, f);
      st.list.push(f);
      off += cells;
      if (off > 65535) err(`struct ${d.name} is too large (more than 65535 cells)`, fd.tok);
    }
    if (st.wide && off % 2) off++;
    st.cells = off;
    structs.set(d.name, st);
  };

  const initVals = []; // [symbol, cell offset, ty, value]
  for (const d of prog.decls) {
    if (d.k === 'struct') { declareStruct(d); continue; }
    if (d.k === 'const') {
      if (d.ty && resolveType(d.ty).struct) err(`a constant is a single value, not a struct`, d.tok);
      const e = typed(d.init, d.ty, `const '${d.name}'`);
      if (e.cv === undefined) err(`the value of const '${d.name}' must be a constant expression`, d.init);
      declare(d, { kind: 'const', ty: e.ty, value: e.cv, hex: e.hex });
      continue;
    }
    if (d.k === 'timer') {
      declare(d, { kind: 'timer', ty: 'timer', slot: nslots, calls: 0, lib: d.lib });
      nslots += 2;
      continue;
    }
    let ty = d.ty === 'pwm' ? 'int' : resolveType(d.ty);
    let init = null, list = null, n = 0;
    if (d.size) n = constArraySize(d.size, d.name);
    if (ty?.struct) {
      if (d.k !== 'var') err(`IO variables are bool, int or (outputs) pwm, not ${ty.name}`, d.tok);
      if (d.init) err(`a struct variable starts with its fields' defaults: give them in 'struct ${ty.name}', or set fields in init`, d.init);
      if ((n || 1) * ty.cells > 65535) err(`'${d.name}' is too large (more than 65535 cells)`, d.tok);
    }
    if (d.init?.k === 'list') {
      if (!n) err(`'${d.name}' is not an array, so its initial value is one value, not a list`, d.init);
      if (d.init.items.length !== n) err(`'${d.name}' has ${n} elements but the list gives ${d.init.items.length}`, d.init);
      list = d.init.items.map((it, i) => {
        const e = typed(it, ty, `element ${i} of '${d.name}'`);
        if (e.cv === undefined) err(`the initial values of '${d.name}' must be constants`, it);
        return e.cv;
      });
    } else if (d.init) {
      if (n) err(`the initial value of array '${d.name}' is a list: = [a, b, …]`, d.init);
      init = typed(d.init, ty, `the initial value of '${d.name}'`);
      if (init.cv === undefined) err(`the initial value of '${d.name}' must be a constant expression`, d.init);
      if (!ty) ty = init.ty;
    }
    // retained variables get their slots after the others, in one block
    const sym = { kind: d.k, ty, slot: d.retain ? undefined : alloc(ty, n || 1) };
    if (n) sym.arr = n;
    if (d.retain) sym.retain = true;
    if (d.k === 'input' || d.k === 'output') {
      if (d.ty === 'pwm') nslots++; // frequency slot
      const tyOk = d.ty === 'bool' || d.ty === 'int' || d.ty === 'pwm';
      if (!tyOk) err(`IO variables are bool, int or (outputs) pwm, not ${tyName(ty)}`, d.tok);
      const want = d.ty === 'pwm' ? IO.PWM : d.k === 'input' ? (ty === 'bool' ? IO.DI : IO.AI) : ty === 'bool' ? IO.DO : IO.AO;
      let key = d.slotTok.v, ok = true;
      if (d.io === null) { // named slot: look it up on the board
        const real = /^(DI|DO|AI|AO|PWM)([0-9]+)$/.exec(board.aliases?.[key] ?? '');
        if (real) {
          d.io = IO[real[1]]; d.chan = Number(real[2]); key = real[0];
          sym.alias = d.slotTok.v;
        } else {
          const names = Object.keys(board.aliases ?? {});
          err(`'${d.slotTok.v}' is not an IO slot on board '${board.name}' (use DI0, DO0, AI0, AO0, PWM0 …${names.length ? `, or ${names.join(', ')}` : ''})`, d.slotTok);
          d.io = want; ok = false;
        }
      }
      const shown = sym.alias ? `${sym.alias} (${key})` : key;
      if (d.io !== want) {
        if (d.io === IO.PWM) err(`${d.k} '${d.name}' uses ${shown}, so declare it as ': pwm'`, d.slotTok);
        err(`${d.k} '${d.name}' is ${d.ty}, so it must use a ${IO_NAMES[want]} slot, not ${shown}`, d.slotTok);
      }
      const max = board[IO_NAMES[d.io]] ?? 0;
      if (ok && d.chan >= max) err(`${d.slotTok.v} does not exist on board '${board.name}' (it has ${max} ${IO_NAMES[d.io]})`, d.slotTok);
      if (d.chan > 255) err('IO channel number too large', d.slotTok);
      if (ok && ioUsed.has(key)) err(`${shown} is already used by '${ioUsed.get(key)}'`, d.slotTok);
      if (ok) ioUsed.set(key, d.name);
      if (d.k === 'input' && d.init) err('an input gets its value from the pin; it cannot have an initial value', d.init);
      sym.io = d.io;
      sym.chan = d.chan;
      sym.slotName = key;
    }
    if (d.lib) sym.lib = true;
    declare(d, sym);
    if (init && !isZero(init.cv)) initVals.push([sym, 0, ty, init.cv]);
    if (list) list.forEach((v, i) => { if (!isZero(v)) initVals.push([sym, i * cellsOf(ty), ty, v]); });
    if (ty?.struct) for (let i = 0; i < (n || 1); i++) for (const x of ty.defaults) initVals.push([sym, i * ty.cells + x.off, x.ty, x.v]);
  }
  for (const f of funcs.values()) resolveFn(f);
  const retained = symList.filter((x) => x.retain);
  const retainBase = retained.length ? nslots : 0;
  for (const x of retained) x.slot = alloc(x.ty, x.arr || 1);
  const retainN = retained.length ? nslots - retainBase : 0;
  if (retainN > RETAIN_MAX) err(`retained variables take ${retainN} cells; the limit is ${RETAIN_MAX} (int64, uint64 and double take 2)`, { line: retained[0].line, col: 1 });
  // identifies the layout: saved values are only restored into the same names and types
  const retainKey = retainN ? crc32(new TextEncoder().encode(`TSR1;${retained.map((x) => `${x.name}:${tySig(x.ty)}${x.arr ? `[${x.arr}]` : ''};`).join('')}`)) : 0;

  // cycle time
  let cycleMs = 100;
  if (prog.cycle) {
    infer(prog.cycle.expr);
    const c = prog.cycle.expr;
    if (c.cv === undefined || !(c.ty === 'ilit' || c.ty === 'int')) err('cycle must be a constant time, e.g. cycle 50ms', prog.cycle);
    if (c.cv < 1 || c.cv > 65535) err('cycle must be between 1ms and 65535ms', prog.cycle);
    cycleMs = Number(c.cv);
  } else warn('no cycle time given, using cycle 100ms', { line: 1, col: 1 });

  // ---- code generation
  const hidden = []; // hidden slots for rise/fall, allocated after the others
  const lineMap = [];

  const pushConst = (em, ty, v) => {
    switch (ty) {
      case 'bool': case 'int': em.push(v); return;
      case 'uint': em.push(v | 0); return;
      case 'float': em.push(toCells(T.F32, v)[0]); return;
      case 'int64': case 'uint64':
        if (v >= -(1n << 31n) && v < 1n << 31n && (ty === 'int64' || v >= 0n)) { em.push(Number(v)); em.cvt(T.I32, TCODE[ty]); return; }
        em.feat |= F.INT64;
        em.push64(...toCells(TCODE[ty], v));
        return;
      default:
        em.feat |= F.DOUBLE;
        em.push64(...toCells(T.F64, v));
    }
  };

  // ---- moving values between the stack and places
  // A struct on the stack is its cells in order (padding too), moved as raw
  // cells two at a time; LOAD2/STORE2 need no firmware feature.
  const loadCells = (em, slot, ty) => {
    const n = cellsOf(ty);
    if (!ty.struct) { em.load(slot, n); return; }
    for (let k = 0; k < n; k += 2) em.load(slot + k, Math.min(2, n - k));
  };
  const storeCells = (em, slot, ty) => {
    const n = cellsOf(ty);
    if (!ty.struct) { em.store(slot, n); return; }
    for (let k = n - (n % 2 || 2); k >= 0; k -= 2) em.store(slot + k, Math.min(2, n - k));
  };
  const pushZero = (em, ty) => {
    if (ty.struct) { for (let k = 0; k < ty.cells; k++) em.push(0); return; }
    pushConst(em, ty, ty === 'int64' || ty === 'uint64' ? 0n : 0);
  };
  // a local's value at the start of every call: its type's defaults, or 0
  const storeDefaults = (em, slot, ty) => {
    if (!ty.struct) { pushZero(em, ty); em.store(slot, cellsOf(ty)); return; }
    const dv = new Map(ty.defaults.map((x) => [x.off, x.v]));
    for (const l of leavesOf(ty)) { pushConst(em, l.ty, dv.get(l.off) ?? (l.ty === 'int64' || l.ty === 'uint64' ? 0n : 0)); em.store(slot + l.off, cellsOf(l.ty)); }
  };

  // Temporary slots for computed indexes and struct values: in the frame
  // while a function is compiled, global otherwise; reused once released.
  let temps = null;
  const tempsReset = () => { temps = new Map(); };
  const getTemp = (cells = 1) => temps.get(cells)?.pop() ?? alloc('int', cells);
  const relTemp = (slot, cells = 1) => { if (!temps.has(cells)) temps.set(cells, []); temps.get(cells).push(slot); };

  // The index LDX/STX take, in elements of w cells from the region's start,
  // for the cell `extra` cells into the place. Outside the place's arrays it
  // is outside the region, so a read gives 0 and a write does nothing, like
  // a plain array: each index is clamped to -1..n (no overflow when
  // multiplied), -1 lands before the region; an inner index out of its range
  // adds 2^20, past any region (at most 65535 cells).
  const BIG = 1 << 20;
  const emitIndex = (em, p, extra, w, saved) => {
    const c = p.off - p.regionOff + extra;
    p.terms.forEach((t, i) => {
      if (saved) em.load(saved[i]); else genExpr(em, t.idx);
      if (!saved && p.terms.length === 1 && t.stride === w && c === 0) return; // a plain array: the VM checks
      em.push(-1); em.push(t.n); em.op(OP.CLAMP);
      if (t.stride !== w) { em.push(t.stride / w); em.op(OP.MUL); }
      if (i > 0) {
        em.op(OP.ADD);
        em.load(saved[i]); em.push(0); em.op(OP.LT);
        em.load(saved[i]); em.push(t.n); em.op(OP.GE);
        em.op(OP.BOR); em.push(BIG); em.op(OP.MUL); em.op(OP.ADD);
      }
    });
    if (c) { em.push(c / w); em.op(OP.ADD); }
  };
  const region = (p) => ({ base: p.sym.slot + p.regionOff, cells: p.terms[0].n * p.terms[0].stride });
  // evaluate the computed indexes once, into temporary slots
  const saveTerms = (em, p) => p.terms.map((t) => { genExpr(em, t.idx); const s = getTemp(); em.store(s); return s; });
  const freeTerms = (saved) => { for (const s of saved ?? []) relTemp(s); };
  // a place's value onto the stack
  const emitLoad = (em, p, saved = null) => {
    p.sym.reads++;
    if (!p.terms.length) { loadCells(em, p.sym.slot + p.off, p.ty); return; }
    const rg = region(p);
    if (!p.ty.struct && (saved || p.terms.length === 1)) {
      const w = cellsOf(p.ty);
      emitIndex(em, p, 0, w, saved);
      em.arr(w === 2 ? OP.LDX2 : OP.LDX, rg.base, rg.cells / w);
      return;
    }
    const own = !saved;
    if (own) saved = saveTerms(em, p);
    if (!p.ty.struct) {
      const w = cellsOf(p.ty);
      emitIndex(em, p, 0, w, saved);
      em.arr(w === 2 ? OP.LDX2 : OP.LDX, rg.base, rg.cells / w);
    } else {
      for (let k = 0; k < p.ty.cells; k++) { emitIndex(em, p, k, 1, saved); em.arr(OP.LDX, rg.base, rg.cells); }
    }
    if (own) freeTerms(saved);
  };
  // the value on top of the stack into a place (its indexes saved already)
  const storeTop = (em, p, saved) => {
    p.sym.writes++;
    if (!p.terms.length) { storeCells(em, p.sym.slot + p.off, p.ty); return; }
    const rg = region(p), n = cellsOf(p.ty);
    const blk = getTemp(n);
    storeCells(em, blk, p.ty);
    if (!p.ty.struct) {
      emitIndex(em, p, 0, n, saved); em.load(blk, n); em.arr(n === 2 ? OP.STX2 : OP.STX, rg.base, rg.cells / n);
    } else {
      for (let k = 0; k < n; k++) { emitIndex(em, p, k, 1, saved); em.load(blk + k); em.arr(OP.STX, rg.base, rg.cells); }
    }
    relTemp(blk, n);
  };
  // place = value: the indexes first, then the value
  const emitStore = (em, p, e) => {
    if (!p.terms.length) { genExpr(em, e); storeTop(em, p, null); return; }
    if (!p.ty.struct && p.terms.length === 1) {
      const w = cellsOf(p.ty), rg = region(p);
      p.sym.writes++;
      emitIndex(em, p, 0, w, null);
      genExpr(em, e);
      em.arr(w === 2 ? OP.STX2 : OP.STX, rg.base, rg.cells / w);
      return;
    }
    const saved = saveTerms(em, p);
    genExpr(em, e);
    storeTop(em, p, saved);
    freeTerms(saved);
  };

  const genExpr = (em, e) => {
    if (e.cv !== undefined) { pushConst(em, e.ty, e.cv); return; }
    switch (e.k) {
      case 'name': case 'field': emitLoad(em, e.place); return;
      case 'promote': genExpr(em, e.e); em.cvt(TCODE[e.e.ty], TCODE[e.ty]); return;
      case 'un':
        genExpr(em, e.e);
        if (e.op === 'not') em.op(OP.NOT);
        else if (e.ty === 'int' || e.ty === 'uint') em.op(e.op === '-' ? OP.NEG : OP.BNOT);
        else em.xun(TCODE[e.ty], e.op === '-' ? UO.NEG : UO.BNOT);
        return;
      case 'bin': {
        genExpr(em, e.a);
        genExpr(em, e.b);
        if (e.op === 'and') { em.op(OP.BAND); return; }
        if (e.op === 'or') { em.op(OP.BOR); return; }
        const k = XOP[e.op];
        const t = e.opTy;
        if (t === 'bool' || t === 'int' || (t === 'uint' && U32_SAME.has(k))) em.op(I32_OP[k]);
        else em.xbin(TCODE[t], k);
        return;
      }
      case 'conv': {
        const from = e.e.ty;
        genExpr(em, e.e);
        if (from === e.ty || e.fromBool) return;
        if (e.ty === 'bool') { // x != 0
          if (from === 'int' || from === 'uint') { em.push(0); em.op(OP.NE); } else { pushConst(em, from, from === 'int64' || from === 'uint64' ? 0n : 0); em.xbin(TCODE[from], X.NE); }
          return;
        }
        em.cvt(TCODE[from], TCODE[e.ty]);
        return;
      }
      case 'call': genCall(em, e); return;
      case 'index': emitLoad(em, e.place); return;
    }
  };

  const genCall = (em, e) => {
    if (e.fn) {
      if (e.fn.block && loopDepth) warn(`${e.fn.block}() inside a for loop has one memory for all passes: give each its own call, or use an array and one call per element outside the loop`, e);
      // inout arguments: copied in like the others; the function leaves their
      // final values above its result, and they go back where they came from
      const outs = [];
      e.args.forEach((a, i) => {
        if (!e.fn.params[i].inout) { genExpr(em, a); return; }
        const saved = a.place.terms.length ? saveTerms(em, a.place) : null;
        emitLoad(em, a.place, saved);
        outs.push({ p: a.place, saved });
      });
      em.call(e.fn);
      for (const o of outs.reverse()) { storeTop(em, o.p, o.saved); freeTerms(o.saved); }
      return;
    }
    const name = e.bi;
    switch (name) {
      case 'rise': case 'fall': {
        if (loopDepth) warn(`${name}() inside a for loop has one memory for all passes: each pass compares with the pass before`, e);
        genExpr(em, e.args[0]);
        const slot = { slot: -1 };
        hidden.push(slot);
        em.slotOp(name === 'rise' ? OP.RISE : OP.FALL, 0); // patched later
        slot.at = em.pc - 2;
        slot.em = em;
        return;
      }
      case 'ton': case 'tof': case 'blink': {
        const t = e.args[0].sym;
        if (loopDepth) warn(`${name}() inside a for loop advances timer '${t.name}' on every pass`, e);
        t.calls++;
        if (t.calls === 2) warn(`timer '${t.name}' is used by more than one ton/tof/blink call; they will share (and disturb) its state`, e);
        for (const a of e.args.slice(1)) genExpr(em, a);
        em.slotOp(name === 'ton' ? OP.TON : name === 'tof' ? OP.TOF : OP.BLINK, t.slot);
        return;
      }
      case 'elapsed': { const t = e.args[0].sym; t.reads++; em.load(t.slot); return; }
      case 'pwm_freq': {
        const s = e.args[0].sym;
        genExpr(em, e.args[1]);
        em.store(s.slot + 1);
        s.writes++;
        return;
      }
      case 'min': case 'max': case 'abs': case 'clamp': {
        const t = TCODE[e.ty];
        if (name === 'clamp' && e.ty !== 'int') { // min(max(x, lo), hi)
          genExpr(em, e.args[0]); genExpr(em, e.args[1]); em.xbin(t, X.MAX);
          genExpr(em, e.args[2]); em.xbin(t, X.MIN);
          return;
        }
        for (const a of e.args) genExpr(em, a);
        if (name === 'abs') {
          if (e.ty === 'int') em.op(OP.ABS);
          else if (e.ty !== 'uint' && e.ty !== 'uint64') em.xun(t, UO.ABS);
        } else if (name === 'clamp') em.op(OP.CLAMP);
        else if (e.ty === 'int') em.op(name === 'min' ? OP.MIN : OP.MAX);
        else em.xbin(t, name === 'min' ? X.MIN : X.MAX);
        return;
      }
      default: { // math
        for (const a of e.args) genExpr(em, a);
        const bi = BUILTINS[name];
        if (bi.x !== undefined) em.xbin(TCODE[e.ty], bi.x); else em.xun(TCODE[e.ty], bi.u);
      }
    }
  };
  // ---- statements
  let ctx = null; // { sec, fn, returns: [patch positions], em }
  const emitValue = genExpr;

  // can a place under this symbol be written?
  function writable(s, name, at) {
    if (s.kind === 'input') err(`'${name}' is an input; inputs are read-only`, at);
    if (s.kind === 'const') err(`'${name}' is a constant`, at);
    if (s.kind === 'timer') err(`'${name}' is a timer; use ton/tof/blink with it`, at);
    if (s.kind === 'loopvar') err(`'${name}' is the variable of a for loop: it can't be changed inside the loop`, at);
  }
  const lookupAssign = (st) => {
    const s = lookup(st.name);
    if (!s) err(`'${st.name}' is not declared`, st.tok);
    writable(s, st.name, st.tok);
    return s;
  };


  const genBlock = (em, body) => {
    for (const st of body) {
      const here = () => { if (!ctx.fn?.prelude && !st.lib) lineMap.push({ sec: ctx.sec, pc: em.pc, line: st.line }); };
      switch (st.k) {
        case 'assign': {
          here();
          lookupAssign(st);
          const p = placeOf(st.target);
          if (p.arr) err(`'${p.path}' is an array: assign its elements, e.g. ${p.path}[0] = …`, st.tok);
          const e = typed(st.expr, p.ty, `assignment to ${tyName(p.ty)} '${p.path}'`);
          emitStore(em, p, e);
          break;
        }
        case 'callstmt': {
          here();
          const e = st.call;
          infer(e);
          if (e.bi && e.ty !== 'void') err(`a call like '${e.name}(...)' is an expression; assign its result, e.g. 'x = ${e.name}(...)'`, e);
          emitValue(em, e);
          if (e.fn) em.drop(cellsOf(e.ty));
          break;
        }
        case 'local': {
          for (const d of st.decls) {
            here();
            const ty = resolveType(d.ty);
            if (d.init?.k === 'list') err(`'${d.name}' is not an array, so its initial value is one value, not a list`, d.init);
            const e = d.init ? typed(d.init, ty, `the initial value of '${d.name}'`) : null;
            const s = declare(d, { kind: 'local', ty: ty ?? e.ty, fn: ctx.fn.name }, scope);
            s.slot = alloc(s.ty);
            // a local starts at its initial value (or its defaults, or 0) on every call
            if (e) { emitValue(em, e); storeCells(em, s.slot, s.ty); } else storeDefaults(em, s.slot, s.ty);
            s.writes++;
          }
          break;
        }
        case 'ltimer':
          // a function's timer keeps running between calls: slots of its own, given before the frames
          st.names.forEach((n, i) => declare({ name: n.v, tok: n }, { kind: 'timer', ty: 'timer', slot: st.slots[i], calls: 0, fn: ctx.fn.name }, scope));
          break;
        case 'if': {
          const ends = [];
          st.arms.forEach((arm, i) => {
            if (!ctx.fn?.prelude) lineMap.push({ sec: ctx.sec, pc: em.pc, line: arm.line });
            const cond = typed(arm.cond, 'bool', i === 0 ? "the 'if' condition" : "the 'elsif' condition");
            if (cond.cv !== undefined) warn(`condition is always ${cond.cv ? 'true' : 'false'}`, arm.cond);
            emitValue(em, cond);
            const jz = em.jump(OP.JZ);
            genBlock(em, arm.body);
            const last = i === st.arms.length - 1 && !st.elseBody;
            if (!last) ends.push(em.jump(OP.JMP));
            em.patch(jz);
          });
          if (st.elseBody) genBlock(em, st.elseBody);
          for (const at of ends) em.patch(at);
          break;
        }
        case 'switch': genSwitch(em, st); break;
        case 'for': here(); genFor(em, st); break;
        case 'return': {
          here();
          const fn = ctx.fn;
          if (st.e) {
            if (!fn || fn.ret === 'void') err(fn ? `func '${fn.name}' has no return type, so 'return' takes no value` : "'return' with a value is only allowed inside a func", st.e);
            const e = typed(st.e, fn.ret, `the return value of '${fn.name}'`);
            emitValue(em, e);
            ctx.returns.push(em.jump(OP.JMP));
            em.depth -= fn.retCells; // that value left with the jump
          } else {
            if (fn && fn.ret !== 'void') err(`func '${fn.name}' must return a ${fn.ret} value: 'return x'`, st);
            ctx.returns.push(em.jump(OP.JMP));
          }
          break;
        }
        default: err('bad statement', st);
      }
    }
  };

  // for i = a to b step s: a, b, s constants, so the number of passes is
  // known (the worst-case instruction count stays exact). i is a new int,
  // read-only inside the loop.
  function genFor(em, st) {
    const constInt = (e, what) => {
      const x = typed(e, 'int', what);
      if (x.cv === undefined) err(`${what} must be a constant, so the number of passes is fixed`, e);
      return BigInt(x.cv);
    };
    const a = constInt(st.start, 'the start of a for loop');
    const b = constInt(st.stop, 'the end of a for loop');
    const step = st.by ? constInt(st.by, 'the step of a for loop') : 1n;
    if (step === 0n) err('the step of a for loop cannot be 0', st.by);
    const n = step > 0n ? (b >= a ? (b - a) / step + 1n : 0n) : (a >= b ? (a - b) / -step + 1n : 0n);
    const last = a + (n - 1n) * step;
    const taken = loopScopes.some((m) => m.has(st.name)) || (scope ? scope.has(st.name) : globals.has(st.name));
    if (taken) err(`'${st.name}' is already declared (line ${lookup(st.name).line}); a for loop declares its own variable: use another name`, st.tok);
    const vars = new Map();
    const sym = declare({ name: st.name, tok: st.tok }, { kind: 'loopvar', ty: 'int', fn: ctx.fn?.name }, vars);
    sym.slot = alloc('int');
    sym.writes = 1;
    loopScopes.push(vars);
    loopDepth++;
    em.push(Number(a));
    em.store(sym.slot);
    const mult = em.mult;
    if (n === 0n) {
      warn(`this for loop never runs (${a} to ${b}${st.by ? ` step ${step}` : ''})`, st);
      const skip = em.jump(OP.JMP);
      em.mult = 0;
      genBlock(em, st.body);
      em.patch(skip);
    } else {
      em.mult = mult * Number(n);
      const top = em.pc;
      genBlock(em, st.body);
      if (!ctx.fn?.prelude) lineMap.push({ sec: ctx.sec, pc: em.pc, line: st.line });
      em.load(sym.slot); em.push(Number(last)); em.op(OP.NE);
      const done = em.jump(OP.JZ);
      em.load(sym.slot); em.push(Number(step)); em.op(OP.ADD); em.store(sym.slot);
      em.jback(top);
      em.patch(done);
    }
    em.mult = mult;
    loopDepth--;
    loopScopes.pop();
  }

  function genSwitch(em, st) {
    if (!ctx.fn?.prelude) lineMap.push({ sec: ctx.sec, pc: em.pc, line: st.line });
    const sel = typed(st.sel, null);
    if (!isIntT(sel.ty)) err(`switch needs an integer value (int, uint, int64, uint64), got ${tyName(sel.ty)}`, st.sel);
    const ty = sel.ty, t = TCODE[ty], w = cellsOf(ty);
    const tmp = alloc(ty);
    emitValue(em, sel);
    em.store(tmp, w);
    const seen = [];
    const ends = [];
    const eq = (v) => { em.load(tmp, w); pushConst(em, ty, v); if (ty === 'int' || ty === 'uint') em.op(OP.EQ); else em.xbin(t, X.EQ); };
    const cmp = (v, k) => {
      em.load(tmp, w); pushConst(em, ty, v);
      if (ty === 'int') em.op(I32_OP[k]); else em.xbin(t, k);
    };
    const lt = (a, b) => a < b;
    for (const c of st.cases) {
      if (!ctx.fn?.prelude) lineMap.push({ sec: ctx.sec, pc: em.pc, line: c.line });
      let first = true;
      for (const l of c.labels) {
        const lo = typed(l.lo, ty, 'a case value');
        if (lo.cv === undefined) err('a case value must be a constant', l.lo);
        let hi = lo;
        if (l.hi) {
          hi = typed(l.hi, ty, 'a case value');
          if (hi.cv === undefined) err('a case value must be a constant', l.hi);
          if (lt(hi.cv, lo.cv)) err(`empty range ${lo.cv}..${hi.cv}`, l.lo);
        }
        for (const s of seen) {
          if (!(lt(hi.cv, s.lo) || lt(s.hi, lo.cv))) err(`case ${lo.cv}${l.hi ? `..${hi.cv}` : ''} overlaps the case on line ${s.line}`, l.lo);
        }
        seen.push({ lo: lo.cv, hi: hi.cv, line: c.line });
        if (l.hi && lo.cv !== hi.cv) {
          cmp(lo.cv, X.GE); cmp(hi.cv, X.LE); em.op(OP.BAND);
        } else eq(lo.cv);
        if (!first) em.op(OP.BOR);
        first = false;
      }
      const jz = em.jump(OP.JZ);
      genBlock(em, c.body);
      if (c !== st.cases[st.cases.length - 1] || st.elseBody) ends.push(em.jump(OP.JMP));
      em.patch(jz);
    }
    if (st.elseBody) {
      if (!ctx.fn?.prelude) lineMap.push({ sec: ctx.sec, pc: em.pc, line: st.elseLine });
      genBlock(em, st.elseBody);
    }
    for (const at of ends) em.patch(at);
  }

  // does a block always end in 'return'?
  const returnsAlways = (body) => {
    const last = body[body.length - 1];
    if (!last) return false;
    if (last.k === 'return') return true;
    if (last.k === 'if') return !!last.elseBody && returnsAlways(last.elseBody) && last.arms.every((a) => returnsAlways(a.body));
    if (last.k === 'switch') return !!last.elseBody && returnsAlways(last.elseBody) && last.cases.every((c) => returnsAlways(c.body));
    return false;
  };

  // ---- call graph: which functions are used, in which order (callees first)
  const callsIn = (node, out) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { for (const n of node) callsIn(n, out); return out; }
    if (node.k === 'call' && funcs.has(node.name) && !(BUILTINS[node.name] && !funcs.get(node.name).prelude)) out.add(node.name);
    for (const key of ['e', 'a', 'b', 'args', 'body', 'arms', 'cond', 'elseBody', 'expr', 'call', 'sel', 'cases', 'labels', 'lo', 'hi', 'decls', 'init', 'idx', 'start', 'stop', 'by', 'base', 'target']) {
      if (node[key]) callsIn(node[key], out);
    }
    return out;
  };
  const order = [];
  const state = new Map(); // name -> 'visiting' | 'done'
  const visit = (name, path) => {
    const st = state.get(name);
    if (st === 'done') return;
    if (st === 'visiting') {
      const cyc = [...path.slice(path.indexOf(name)), name].join(' → ');
      err(`recursion is not allowed (${cyc}): every scan must finish`, funcs.get(name));
    }
    state.set(name, 'visiting');
    const f = funcs.get(name);
    f.callees = [...callsIn(f.body, new Set())];
    for (const c of f.callees) visit(c, [...path, name]);
    state.set(name, 'done');
    order.push(f);
  };
  const rootCalls = [...callsIn(prog.init, new Set()), ...callsIn(prog.loop, new Set())];
  for (const n of rootCalls) visit(n, []);
  // user functions that are never called: still type-check them, warn
  const nReached = order.length;
  for (const f of prog.funcs) if (!state.has(f.name)) { warn(`func '${f.name}' is never called`, f); visit(f.name, []); }
  for (const f of order.slice(nReached)) f.unused = true; // compiled for its errors, not linked
  const emitted = order;
  if (emitted.length > 255) err('too many functions (max 255)', { line: 1, col: 1 });

  let idx = 0;
  for (const f of emitted) {
    f.idx = f.unused ? -1 : idx++;
    f.argCells = f.params.reduce((n, p) => n + cellsOf(p.ty), 0);
    f.retCells = cellsOf(f.ret);
    // what a call leaves on the stack: the result, then the inout parameters
    f.outCells = f.retCells + f.params.reduce((n, p) => n + (p.inout ? cellsOf(p.ty) : 0), 0);
  }
  // Frames: a function's parameters and locals only matter while it runs, so
  // two functions that are never running at the same time share memory. A
  // function's frame starts after the frames of all its callers; functions
  // are compiled callers first (the reverse of 'order') so those are known.
  const ltimers = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(ltimers); return; }
    if (node.k === 'ltimer') node.slots = node.names.map(() => { const s = nslots; nslots += 2; return s; });
    for (const key of ['body', 'arms', 'elseBody', 'cases']) if (node[key]) ltimers(node[key]);
  };
  for (const f of emitted) ltimers(f.body);
  const callers = new Map(emitted.map((f) => [f, []]));
  for (const f of emitted) for (const c of f.callees) callers.get(funcs.get(c)).push(f);
  const frameStart = nslots;
  let frameTop = nslots;
  for (const f of [...emitted].reverse()) {
    f.frame = Math.max(frameStart, ...callers.get(f).map((c) => c.frame + c.frameSize));
    frame = { next: f.frame };
    const em = new Emitter(f.argCells);
    scope = new Map();
    ctx = { sec: `f${f.idx}`, fn: f, returns: [], em };
    tempsReset();
    const params = f.params.map((p) => {
      const s = declare({ name: p.name, tok: p.tok }, { kind: 'param', ty: p.ty, fn: f.name }, scope);
      s.slot = alloc(p.ty);
      s.writes = 1;
      if (p.inout) s.inout = true;
      return s;
    });
    for (let i = params.length - 1; i >= 0; i--) storeCells(em, params[i].slot, params[i].ty);
    genBlock(em, f.body);
    if (f.ret !== 'void') {
      if (!returnsAlways(f.body)) {
        warn(`func '${f.name}' can reach its end without 'return'; it then returns 0`, f);
        pushZero(em, f.ret);
      }
    }
    // all returns land here, at the end of the function
    const end = em.pc;
    for (const at of ctx.returns) em.patch(at, end);
    if (f.ret !== 'void') em.depth = f.retCells;
    // then the final values of the inout parameters, for the caller to store
    for (const s of params) if (s.inout) loadCells(em, s.slot, s.ty);
    f.em = em;
    f.frameSize = frame.next - f.frame;
    frameTop = Math.max(frameTop, frame.next);
    frame = null;
    for (const s of params) if (!s.reads && !s.inout) warn(`parameter '${s.name}' of ${f.name} is never read`, { line: s.line, col: 1 });
    scope = null;
  }
  nslots = frameTop;

  const initEm = new Emitter();
  // initial values: the retained variables' first, skipped when the device restored them
  const emitInit = ([sym, off, ty, v]) => { pushConst(initEm, ty, v); initEm.store(sym.slot + off, cellsOf(ty)); };
  initVals.filter((x) => x[0].retain).forEach(emitInit);
  const retainSkip = initEm.pc;
  initVals.filter((x) => !x[0].retain).forEach(emitInit);
  const prologueLen = initEm.pc;
  tempsReset();
  const genSection = (em, sec, body) => {
    ctx = { sec, fn: null, returns: [], em };
    if (body) genBlock(em, body);
    for (const at of ctx.returns) em.patch(at, em.pc);
  };
  genSection(initEm, 'init', prog.init);
  const loopEm = new Emitter();
  genSection(loopEm, 'loop', prog.loop);

  // stack: a section or function needs its own depth, plus at each call the
  // callee's need on top of what is left below its arguments (callees first)
  const stackOf = (em) => Math.max(em.max, ...em.calls.map((c) => c.depth - c.fn.argCells + c.fn.maxStack));
  for (const f of emitted) f.maxStack = f.em.max = stackOf(f.em);
  for (const em of [initEm, loopEm]) em.max = stackOf(em);

  // hidden slots (edge detectors)
  for (const h of hidden) {
    h.slot = nslots++;
    h.em.b[h.at] = h.slot & 0xff;
    h.em.b[h.at + 1] = h.slot >> 8;
  }
  if (nslots > 65535) err('too many variables', { line: 1, col: 1 });

  // calls: depth and worst-case instruction count (every branch taken)
  const linked = emitted.filter((f) => !f.unused);
  const depthOf = new Map(), costOf = new Map();
  for (const f of linked) {
    depthOf.set(f, 1 + Math.max(0, ...f.em.calls.map((c) => depthOf.get(c.fn))));
    costOf.set(f, f.em.ninstr + f.em.calls.reduce((n, c) => n + c.mult * costOf.get(c.fn), 0));
  }
  const secDepth = (em) => Math.max(0, ...em.calls.map((c) => depthOf.get(c.fn)));
  const secCost = (em) => em.ninstr + em.calls.reduce((n, c) => n + c.mult * costOf.get(c.fn), 0);
  const callDepth = Math.max(secDepth(initEm), secDepth(loopEm));
  if (callDepth > CALL_MAX) err(`functions call each other too deeply (${callDepth} levels, the device allows ${CALL_MAX})`, { line: 1, col: 1 });
  const worst = Math.max(secCost(initEm), secCost(loopEm));
  if (worst > STEP_MAX) err(`one scan could run ${worst} instructions (limit ${STEP_MAX}): for loops and calls inside called functions multiply; simplify`, { line: 1, col: 1 });

  // warnings about usage
  for (const s of symList) {
    if (s.lib) continue;
    if (s.kind === 'output' && s.writes === 0 && !initVals.some(([x]) => x === s)) warn(`output '${s.name}' is never assigned`, { line: s.line, col: 1 });
    if ((s.kind === 'var' || s.kind === 'input' || s.kind === 'local') && s.reads === 0) warn(`'${s.name}' is never read`, { line: s.line, col: 1 });
    if (s.kind === 'timer' && s.calls === 0) warn(`timer '${s.name}' is never used`, { line: s.line, col: 1 });
  }

  // ---- image
  for (const em of [initEm, loopEm, ...linked.map((f) => f.em)]) features |= em.feat;
  const io = symList.filter((s) => s.io !== undefined);
  if (io.length > 255) err('too many IO variables (max 255)', { line: 1, col: 1 });
  const stackNeed = Math.max(initEm.max, loopEm.max, ...linked.map((f) => f.em.max), 1);
  if (stackNeed > 255) err('expression too deep', { line: 1, col: 1 });
  const init = initEm.b, loop = loopEm.b;
  const fcode = linked.map((f) => f.em.b);
  for (const c of [init, loop, ...fcode]) if (c.length > 0xffff) err('program too large', { line: 1, col: 1 });
  const v3 = retainN > 0 || [initEm, loopEm, ...linked.map((f) => f.em)].some((em) => em.v3);
  const ext = v3 ? EXT_SIZE : 0;
  const ftab = HEADER_SIZE + ext + io.length * 4;
  const len = ftab + 2 * linked.length + init.length + loop.length + fcode.reduce((n, c) => n + c.length, 0) + 4;
  if (len > 0xffff) err('program too large', { line: 1, col: 1 });
  const img = new Uint8Array(len);
  const w16 = (o, v) => { img[o] = v & 0xff; img[o + 1] = (v >> 8) & 0xff; };
  img[0] = 0x54; img[1] = 0x53; img[2] = v3 ? IMAGE_VERSION : IMAGE_VERSION_MIN; img[3] = io.length;
  w16(4, cycleMs); w16(6, nslots); w16(8, init.length); w16(10, loop.length);
  img[12] = stackNeed;
  img[13] = features;
  img[14] = linked.length;
  img[15] = callDepth;
  if (v3) {
    w16(16, retainBase); w16(18, retainN); w16(20, retainN ? retainSkip : 0); w16(22, 0);
    w16(24, retainKey & 0xffff); w16(26, retainKey >>> 16);
  }
  let o = HEADER_SIZE + ext;
  for (const s of io) { img[o] = s.io; img[o + 1] = s.chan; w16(o + 2, s.slot); o += 4; }
  for (const c of fcode) { w16(o, c.length); o += 2; }
  const initOff = o;
  img.set(init, o); o += init.length;
  const loopOff = o;
  img.set(loop, o); o += loop.length;
  const funcOffs = [];
  for (const c of fcode) { funcOffs.push(o); img.set(c, o); o += c.length; }
  const c = crc32(img, o);
  img[o] = c & 0xff; img[o + 1] = (c >>> 8) & 0xff; img[o + 2] = (c >>> 16) & 0xff; img[o + 3] = c >>> 24;

  // a struct's layout for the IDE: { name, cells, fields: [{ name, type, off, arr?, struct? }] }
  const layout = (t) => ({ name: t.name, cells: t.cells, fields: t.list.map((f) => ({ name: f.name, type: f.ty.struct ? f.ty.name : f.ty, off: f.off, ...(f.arr ? { arr: f.arr } : {}), ...(f.ty.struct ? { struct: layout(f.ty) } : {}) })) });
  const symbols = symList.filter((s) => s.slot !== undefined || s.kind === 'const').map((s) => ({
    name: s.fn ? `${s.fn}.${s.name}` : s.name, kind: s.kind, type: s.ty?.struct ? s.ty.name : s.ty, slot: s.slot,
    ...(s.ty?.struct ? { struct: layout(s.ty) } : {}),
    // a pwm output has two slots: duty, then frequency
    cells: s.ty === 'timer' || s.io === IO.PWM ? 2 : (s.arr ?? 1) * cellsOf(s.ty),
    ...(s.arr ? { arr: s.arr } : {}), ...(s.retain ? { retain: true } : {}),
    value: typeof s.value === 'bigint' ? s.value.toString() : s.value, io: s.io, chan: s.chan, slotName: s.slotName, alias: s.alias,
    // parameters and locals of library functions (map, mapf) have no line in the program
    ...(s.lib || (s.fn && funcs.get(s.fn)?.prelude) ? { lib: true } : { line: s.line }), fn: s.fn,
  }));
  return {
    image: img,
    name: prog.name,
    cycleMs,
    symbols,
    lineMap,
    functions: linked.map((f, i) => ({ name: f.name, sec: `f${i}`, off: funcOffs[i], len: f.em.b.length, line: f.line, endLine: f.endLine, prelude: f.prelude })),
    sections: { initOff, initLen: init.length, loopOff, loopLen: loop.length, prologueLen },
    version: v3 ? IMAGE_VERSION : IMAGE_VERSION_MIN,
    retain: { base: retainBase, cells: retainN, key: retainKey },
    features,
    stats: {
      imageBytes: len,
      codeBytes: len - ftab - 4,
      vars: nslots,
      stack: stackNeed,
      ramBytes: nslots * 4 + stackNeed * 4,
      calls: callDepth,
      worstSteps: worst,
    },
  };
}

const isZero = (v) => v === 0 || v === 0n || (typeof v === 'number' && Object.is(v, 0));
