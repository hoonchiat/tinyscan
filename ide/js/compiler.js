// TinyScan compiler: source text -> bytecode image (+ debug info).
// Pure ES module, used by the IDE and by the node tools/tests.

import { OP, OP_STACK, IO, IO_NAMES, IMAGE_VERSION, HEADER_SIZE, I, crc32 } from './opcodes.js';

export const KEYWORDS = new Set([
  'program', 'cycle', 'input', 'output', 'var', 'const', 'timer', 'init', 'loop', 'end',
  'if', 'then', 'elsif', 'else', 'and', 'or', 'not', 'true', 'false', 'bool', 'int',
]);

// name -> [arg kinds, result type, opcode, stateful slots]
export const BUILTINS = {
  rise: { args: ['bool'], ret: 'bool', op: OP.RISE, slots: 1, doc: 'rise(x): true for one cycle when x goes false -> true' },
  fall: { args: ['bool'], ret: 'bool', op: OP.FALL, slots: 1, doc: 'fall(x): true for one cycle when x goes true -> false' },
  ton: { args: ['timer', 'bool', 'int'], ret: 'bool', op: OP.TON, doc: 'ton(t, in, time): on-delay, true once in has been true for time' },
  tof: { args: ['timer', 'bool', 'int'], ret: 'bool', op: OP.TOF, doc: 'tof(t, in, time): off-delay, stays true for time after in goes false' },
  blink: { args: ['timer', 'int'], ret: 'bool', op: OP.BLINK, doc: 'blink(t, time): toggles every time (on first)' },
  elapsed: { args: ['timer'], ret: 'int', op: null, doc: 'elapsed(t): elapsed ms of timer t' },
  min: { args: ['int', 'int'], ret: 'int', op: OP.MIN, fold: I.min, doc: 'min(a, b)' },
  max: { args: ['int', 'int'], ret: 'int', op: OP.MAX, fold: I.max, doc: 'max(a, b)' },
  abs: { args: ['int'], ret: 'int', op: OP.ABS, fold: I.abs, doc: 'abs(x)' },
  clamp: { args: ['int', 'int', 'int'], ret: 'int', op: OP.CLAMP, fold: I.clamp, doc: 'clamp(x, lo, hi)' },
};

export const DEFAULT_BOARD = { name: 'Generic', DI: 8, DO: 8, AI: 4, AO: 4 };

const TIME_UNITS = { ms: 1, s: 1000, m: 60000, h: 3600000 };

class CompileError extends Error {
  constructor(msg, line, col) { super(msg); this.line = line; this.col = col; }
}

// ---------------------------------------------------------------- lexer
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
      const m = /^(0x[0-9a-fA-F_]+|0b[01_]+|[0-9][0-9_]*)([a-zA-Z_][a-zA-Z0-9_]*)?/.exec(src.slice(i));
      const digits = m[1].replace(/_/g, '');
      let v = digits.startsWith('0b') ? parseInt(digits.slice(2), 2) : Number(digits);
      if (m[2] !== undefined) {
        if (!(m[2] in TIME_UNITS)) throw new CompileError(`unknown number suffix '${m[2]}' (time units: ms, s, m, h)`, l, cc);
        v *= TIME_UNITS[m[2]];
      }
      if (!Number.isFinite(v) || v > 0xffffffff) throw new CompileError('number too large', l, cc);
      if (v > 0x7fffffff && !digits.startsWith('0x') && !digits.startsWith('0b')) throw new CompileError('number too large for int (max 2147483647)', l, cc);
      toks.push({ t: 'num', v: v | 0, time: m[2] !== undefined, line: l, col: cc, len: m[0].length });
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
    if (['==', '!=', '<=', '>=', '<<', '>>'].includes(two)) { toks.push({ t: 'op', v: two, line: l, col: cc, len: 2 }); adv(2); continue; }
    if ('+-*/%&|^~<>=(),:@'.includes(c)) { toks.push({ t: 'op', v: c, line: l, col: cc, len: 1 }); adv(); continue; }
    throw new CompileError(`unexpected character '${c}'`, l, cc);
  }
  toks.push({ t: 'eof', v: '<end of file>', line, col, len: 0 });
  return toks;
}

// ---------------------------------------------------------------- parser
function parse(toks) {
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
    n.d = 1 + Math.max(n.a?.d ?? 0, n.b?.d ?? 0, n.e?.d ?? 0);
    if (n.d > MAX_DEPTH) fail(`expression too long (more than ${MAX_DEPTH} operators in a chain): split it with a variable`, n);
    return n;
  };

  const prog = { name: null, cycle: null, decls: [], init: null, loop: null };

  if (isKw('program')) { next(); prog.name = expectId('a program name').v; }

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
      const ty = parseType();
      expectOp('@');
      const slotTok = expectId('an IO slot like DI0');
      const m = /^(DI|DO|AI|AO)([0-9]+)$/.exec(slotTok.v); // otherwise a board's named slot, e.g. BOOT
      if (names.length !== 1) fail('declare one IO variable per line', names[1]);
      let init = null;
      if (isOp('=')) { next(); init = parseExpr(); }
      prog.decls.push({ k: kind, name: names[0].v, tok: names[0], ty, io: m ? IO[m[1]] : null, chan: m ? Number(m[2]) : 0, slotTok, init });
    } else if (isKw('var')) {
      next();
      const names = parseNames();
      let ty = null, init = null;
      if (isOp(':')) { next(); ty = parseType(); }
      if (isOp('=')) { next(); init = parseExpr(); }
      if (!ty && !init) fail(`give '${names[0].v}' a type (': int' / ': bool') or an initial value`);
      for (const n of names) prog.decls.push({ k: 'var', name: n.v, tok: n, ty, init });
    } else if (isKw('const')) {
      next();
      const n = expectId('a constant name');
      expectOp('=');
      prog.decls.push({ k: 'const', name: n.v, tok: n, init: parseExpr() });
    } else if (isKw('timer')) {
      next();
      for (const n of parseNames()) prog.decls.push({ k: 'timer', name: n.v, tok: n });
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
      fail(`expected a declaration, 'init' or 'loop', found ${desc(tok)}`);
    }
  }
  if (!prog.loop) fail("the program has no 'loop ... end' block", peek());
  return prog;

  function parseNames() {
    const names = [expectId('a name')];
    while (isOp(',')) { next(); names.push(expectId('a name')); }
    return names;
  }
  function parseType() {
    if (isKw('int') || isKw('bool')) return next().v;
    return fail(`expected a type (int or bool), found ${desc(peek())}`);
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
    if (is('id')) {
      const n = next();
      if (isOp('(')) fail(`a call like '${n.v}(...)' is an expression; assign its result, e.g. 'x = ${n.v}(...)'`, n);
      if (!isOp('=')) fail(`expected '=' after '${n.v}' (assignment), found ${desc(peek())}`);
      next();
      return { k: 'assign', name: n.v, tok: n, expr: parseExpr(), line: n.line, col: n.col };
    }
    if (isKw('loop') || isKw('init')) fail(`'${tok.v}' blocks cannot be nested; is an 'end' missing above?`);
    return fail(`expected a statement (assignment or if), found ${desc(tok)}`);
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
  function parsePrimary() {
    const t = peek();
    if (is('num')) { next(); return { k: 'num', v: t.v, line: t.line, col: t.col }; }
    if (isKw('true') || isKw('false')) { next(); return { k: 'bool', v: t.v === 'true' ? 1 : 0, line: t.line, col: t.col }; }
    if (isOp('(')) { next(); const e = parseExpr(); expectOp(')'); return e; }
    if (is('id')) {
      next();
      if (isOp('(')) {
        next();
        const args = [];
        if (!isOp(')')) {
          args.push(parseExpr());
          while (isOp(',')) { next(); args.push(parseExpr()); }
        }
        expectOp(')');
        return { k: 'call', name: t.v, args, line: t.line, col: t.col };
      }
      return { k: 'name', name: t.v, line: t.line, col: t.col };
    }
    if (isOp('=')) fail("'=' is assignment; use '==' to compare");
    return fail(`expected a value, found ${desc(t)}`);
  }
}

// ---------------------------------------------------------------- code emitter
class Emitter {
  constructor() { this.b = []; this.depth = 0; this.max = 0; }
  get pc() { return this.b.length; }
  op(o, ...bytes) {
    this.b.push(o, ...bytes);
    this.depth += OP_STACK[o];
    if (this.depth > this.max) this.max = this.depth;
  }
  push(v) {
    v |= 0;
    if (v === 0) this.op(OP.PUSH0);
    else if (v === 1) this.op(OP.PUSH1);
    else if (v >= -128 && v <= 127) this.op(OP.PUSH8, v & 0xff);
    else if (v >= -32768 && v <= 32767) this.op(OP.PUSH16, v & 0xff, (v >> 8) & 0xff);
    else this.op(OP.PUSH32, v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff);
  }
  load(s) { if (s < 256) this.op(OP.LOAD, s); else this.op(OP.LOADW, s & 0xff, s >> 8); }
  store(s) { if (s < 256) this.op(OP.STORE, s); else this.op(OP.STOREW, s & 0xff, s >> 8); }
  slotOp(o, s) { this.op(o, s & 0xff, s >> 8); }
  jump(o) { this.op(o, 0, 0); return this.pc - 2; } // returns patch position
  patch(at, target = this.pc) {
    const rel = target - (at + 2);
    if (rel > 32767) throw new CompileError('program section too large (jump out of range)', 0, 0);
    this.b[at] = rel & 0xff;
    this.b[at + 1] = (rel >> 8) & 0xff;
  }
}

const BIN_OPS = {
  '+': [OP.ADD, 'int', 'int', I.add], '-': [OP.SUB, 'int', 'int', I.sub], '*': [OP.MUL, 'int', 'int', I.mul],
  '/': [OP.DIV, 'int', 'int', I.div], '%': [OP.MOD, 'int', 'int', I.mod],
  '&': [OP.BAND, 'int', 'int', I.band], '|': [OP.BOR, 'int', 'int', I.bor], '^': [OP.BXOR, 'int', 'int', I.bxor],
  '<<': [OP.SHL, 'int', 'int', I.shl], '>>': [OP.SHR, 'int', 'int', I.shr],
  '<': [OP.LT, 'int', 'bool', (a, b) => +(a < b)], '<=': [OP.LE, 'int', 'bool', (a, b) => +(a <= b)],
  '>': [OP.GT, 'int', 'bool', (a, b) => +(a > b)], '>=': [OP.GE, 'int', 'bool', (a, b) => +(a >= b)],
  '==': [OP.EQ, 'any', 'bool', (a, b) => +(a === b)], '!=': [OP.NE, 'any', 'bool', (a, b) => +(a !== b)],
  and: [OP.BAND, 'bool', 'bool', (a, b) => a & b], or: [OP.BOR, 'bool', 'bool', (a, b) => a | b],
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
  const syms = new Map();
  const symList = [];
  let nslots = 0;
  const ioUsed = new Map();

  const err = (msg, node) => { throw new CompileError(msg, node?.line ?? 0, node?.col ?? 0); };

  // constant evaluation (returns {ty, v} or null)
  const constEval = (e) => {
    switch (e.k) {
      case 'num': return { ty: 'int', v: e.v };
      case 'bool': return { ty: 'bool', v: e.v };
      case 'name': { const s = syms.get(e.name); return s && s.kind === 'const' ? { ty: s.ty, v: s.value } : null; }
      case 'un': {
        const a = constEval(e.e);
        if (!a) return null;
        if (e.op === 'not') return a.ty === 'bool' ? { ty: 'bool', v: a.v ? 0 : 1 } : null;
        if (a.ty !== 'int') return null;
        return { ty: 'int', v: e.op === '-' ? I.neg(a.v) : I.bnot(a.v) };
      }
      case 'bin': {
        const a = constEval(e.a), b = constEval(e.b);
        if (!a || !b) return null;
        const [, , ret, fn] = BIN_OPS[e.op];
        return { ty: ret, v: fn(a.v, b.v) };
      }
      case 'call': {
        const bi = BUILTINS[e.name];
        if (!bi?.fold) return null;
        const vals = e.args.map(constEval);
        if (vals.some((v) => !v)) return null;
        return { ty: 'int', v: bi.fold(...vals.map((v) => v.v)) };
      }
    }
    return null;
  };

  // ---- declarations
  const declare = (d, sym) => {
    if (BUILTINS[d.name]) err(`'${d.name}' is a built-in function name`, d.tok);
    if (syms.has(d.name)) err(`'${d.name}' is already declared (line ${syms.get(d.name).line})`, d.tok);
    sym.name = d.name;
    sym.line = d.tok.line;
    sym.reads = 0;
    sym.writes = 0;
    syms.set(d.name, sym);
    symList.push(sym);
  };
  const initVals = []; // [slot, value]
  for (const d of prog.decls) {
    if (d.k === 'const') {
      const c = constEval(d.init);
      if (!c) err(`the value of const '${d.name}' must be a constant expression`, d.init);
      declare(d, { kind: 'const', ty: c.ty, value: c.v });
      continue;
    }
    if (d.k === 'timer') {
      declare(d, { kind: 'timer', ty: 'timer', slot: nslots, calls: 0 });
      nslots += 2;
      continue;
    }
    let ty = d.ty;
    let init = null;
    if (d.init) {
      init = constEval(d.init);
      if (!init) err(`the initial value of '${d.name}' must be a constant expression`, d.init);
      if (!ty) ty = init.ty;
      if (init.ty !== ty) err(`'${d.name}' is ${ty} but its initial value is ${init.ty}`, d.init);
    }
    const sym = { kind: d.k, ty, slot: nslots++ };
    if (d.k === 'input' || d.k === 'output') {
      const want = d.k === 'input' ? (ty === 'bool' ? IO.DI : IO.AI) : ty === 'bool' ? IO.DO : IO.AO;
      let key = d.slotTok.v, ok = true;
      if (d.io === null) { // named slot: look it up on the board
        const real = /^(DI|DO|AI|AO)([0-9]+)$/.exec(board.aliases?.[key] ?? '');
        if (real) {
          d.io = IO[real[1]]; d.chan = Number(real[2]); key = real[0];
          sym.alias = d.slotTok.v;
        } else {
          const names = Object.keys(board.aliases ?? {});
          err(`'${d.slotTok.v}' is not an IO slot on board '${board.name}' (use DI0, DO0, AI0, AO0 …${names.length ? `, or ${names.join(', ')}` : ''})`, d.slotTok);
          d.io = want; ok = false;
        }
      }
      const shown = sym.alias ? `${sym.alias} (${key})` : key;
      if (d.io !== want) {
        err(`${d.k} '${d.name}' is ${ty}, so it must use a ${IO_NAMES[want]} slot, not ${shown}`, d.slotTok);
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
    declare(d, sym);
    if (init && init.v !== 0) initVals.push([sym.slot, init.v]);
  }

  // cycle time
  let cycleMs = 100;
  if (prog.cycle) {
    const c = constEval(prog.cycle.expr);
    if (!c || c.ty !== 'int') err('cycle must be a constant time, e.g. cycle 50ms', prog.cycle);
    if (c.v < 1 || c.v > 65535) err('cycle must be between 1ms and 65535ms', prog.cycle);
    cycleMs = c.v;
  } else warn('no cycle time given, using cycle 100ms', { line: 1, col: 1 });

  // ---- expressions
  const hidden = []; // hidden slots for rise/fall, allocated after user slots
  const lineMap = [];

  const typeOf = (e) => {
    const c = constEval(e);
    if (c) return c.ty;
    switch (e.k) {
      case 'name': {
        const s = syms.get(e.name);
        if (!s) err(`'${e.name}' is not declared`, e);
        if (s.kind === 'timer') err(`timer '${e.name}' can only be used inside ton/tof/blink/elapsed`, e);
        return s.ty;
      }
      case 'un':
        if (e.op === 'not') { expectTy(e.e, 'bool', "'not'"); return 'bool'; }
        expectTy(e.e, 'int', `unary '${e.op}'`);
        return 'int';
      case 'bin': {
        const [, argTy, ret] = BIN_OPS[e.op];
        if (argTy === 'any') {
          const a = typeOf(e.a), b = typeOf(e.b);
          if (a !== b) err(`cannot compare ${a} with ${b}`, e);
        } else {
          expectTy(e.a, argTy, `'${e.op}'`);
          expectTy(e.b, argTy, `'${e.op}'`);
        }
        return ret;
      }
      case 'call': {
        const bi = BUILTINS[e.name];
        if (!bi) err(`unknown function '${e.name}' (built-ins: ${Object.keys(BUILTINS).join(', ')})`, e);
        if (e.args.length !== bi.args.length) err(`${e.name} takes ${bi.args.length} argument(s): ${bi.doc}`, e);
        bi.args.forEach((ty, i) => {
          if (ty === 'timer') {
            const a = e.args[i];
            const s = a.k === 'name' ? syms.get(a.name) : null;
            if (!s || s.kind !== 'timer') err(`argument ${i + 1} of ${e.name} must be a timer (declare it with 'timer name')`, a);
          } else expectTy(e.args[i], ty, `argument ${i + 1} of ${e.name}`);
        });
        return bi.ret;
      }
    }
    return err('bad expression', e);
  };
  const expectTy = (e, ty, what) => {
    const t = typeOf(e);
    if (t !== ty) err(`${what} needs ${ty === 'bool' ? 'a bool' : 'an int'}, got ${t}`, e);
  };

  const genExpr = (em, e) => {
    const c = constEval(e);
    if (c) { em.push(c.v); return; }
    switch (e.k) {
      case 'name': { const s = syms.get(e.name); s.reads++; em.load(s.slot); return; }
      case 'un':
        genExpr(em, e.e);
        em.op(e.op === 'not' ? OP.NOT : e.op === '-' ? OP.NEG : OP.BNOT);
        return;
      case 'bin':
        genExpr(em, e.a);
        genExpr(em, e.b);
        em.op(BIN_OPS[e.op][0]);
        return;
      case 'call': {
        const bi = BUILTINS[e.name];
        if (bi.args[0] === 'timer') {
          const t = syms.get(e.args[0].name);
          if (e.name === 'elapsed') { t.reads++; em.load(t.slot); return; }
          t.calls++;
          if (t.calls === 2) warn(`timer '${t.name}' is used by more than one ton/tof/blink call; they will share (and disturb) its state`, e);
          for (const a of e.args.slice(1)) genExpr(em, a);
          em.slotOp(bi.op, t.slot);
          return;
        }
        for (const a of e.args) genExpr(em, a);
        if (bi.slots) {
          const slot = { slot: -1 };
          hidden.push(slot);
          em.slotOp(bi.op, 0); // patched later
          slot.at = em.pc - 2;
          slot.em = em;
        } else em.op(bi.op);
        return;
      }
    }
  };

  const genBlock = (em, sec, body) => {
    for (const st of body) {
      if (st.k === 'assign') {
        lineMap.push({ sec, pc: em.pc, line: st.line });
        const s = syms.get(st.name);
        if (!s) err(`'${st.name}' is not declared`, st.tok);
        if (s.kind === 'input') err(`'${st.name}' is an input; inputs are read-only`, st.tok);
        if (s.kind === 'const') err(`'${st.name}' is a constant`, st.tok);
        if (s.kind === 'timer') err(`'${st.name}' is a timer; use ton/tof/blink with it`, st.tok);
        expectTy(st.expr, s.ty, `assignment to ${s.ty} '${st.name}'`);
        genExpr(em, st.expr);
        em.store(s.slot);
        s.writes++;
      } else {
        const ends = [];
        st.arms.forEach((arm, i) => {
          lineMap.push({ sec, pc: em.pc, line: arm.line });
          expectTy(arm.cond, 'bool', i === 0 ? "the 'if' condition" : "the 'elsif' condition");
          const c = constEval(arm.cond);
          if (c) warn(`condition is always ${c.v ? 'true' : 'false'}`, arm.cond);
          genExpr(em, arm.cond);
          const jz = em.jump(OP.JZ);
          genBlock(em, sec, arm.body);
          const last = i === st.arms.length - 1 && !st.elseBody;
          if (!last) ends.push(em.jump(OP.JMP));
          em.patch(jz);
        });
        if (st.elseBody) genBlock(em, sec, st.elseBody);
        for (const at of ends) em.patch(at);
      }
    }
  };

  const initEm = new Emitter();
  for (const [slot, v] of initVals) { initEm.push(v); initEm.store(slot); }
  const prologueLen = initEm.pc;
  if (prog.init) genBlock(initEm, 'init', prog.init);
  const loopEm = new Emitter();
  genBlock(loopEm, 'loop', prog.loop);

  // hidden slots (edge detectors)
  for (const h of hidden) {
    h.slot = nslots++;
    h.em.b[h.at] = h.slot & 0xff;
    h.em.b[h.at + 1] = h.slot >> 8;
  }
  if (nslots > 65535) err('too many variables', { line: 1, col: 1 });

  // warnings about usage
  for (const s of symList) {
    if (s.kind === 'output' && s.writes === 0 && !initVals.some(([sl]) => sl === s.slot)) warn(`output '${s.name}' is never assigned`, { line: s.line, col: 1 });
    if ((s.kind === 'var' || s.kind === 'input') && s.reads === 0) warn(`'${s.name}' is never read`, { line: s.line, col: 1 });
    if (s.kind === 'timer' && s.calls === 0) warn(`timer '${s.name}' is never used`, { line: s.line, col: 1 });
  }

  // ---- image
  const io = symList.filter((s) => s.io !== undefined);
  if (io.length > 255) err('too many IO variables (max 255)', { line: 1, col: 1 });
  const stackNeed = Math.max(initEm.max, loopEm.max, 1);
  if (stackNeed > 255) err('expression too deep', { line: 1, col: 1 });
  const init = initEm.b, loop = loopEm.b;
  if (init.length > 0xffff || loop.length > 0xffff) err('program too large', { line: 1, col: 1 });
  const len = HEADER_SIZE + io.length * 4 + init.length + loop.length + 4;
  const img = new Uint8Array(len);
  const w16 = (o, v) => { img[o] = v & 0xff; img[o + 1] = (v >> 8) & 0xff; };
  img[0] = 0x54; img[1] = 0x53; img[2] = IMAGE_VERSION; img[3] = io.length;
  w16(4, cycleMs); w16(6, nslots); w16(8, init.length); w16(10, loop.length);
  img[12] = stackNeed;
  let o = HEADER_SIZE;
  for (const s of io) { img[o] = s.io; img[o + 1] = s.chan; w16(o + 2, s.slot); o += 4; }
  const initOff = o;
  img.set(init, o); o += init.length;
  const loopOff = o;
  img.set(loop, o); o += loop.length;
  const c = crc32(img, o);
  img[o] = c & 0xff; img[o + 1] = (c >>> 8) & 0xff; img[o + 2] = (c >>> 16) & 0xff; img[o + 3] = c >>> 24;

  const symbols = symList.map((s) => ({
    name: s.name, kind: s.kind, type: s.ty, slot: s.slot, value: s.value, io: s.io, chan: s.chan, slotName: s.slotName, alias: s.alias, line: s.line,
  }));
  return {
    image: img,
    name: prog.name,
    cycleMs,
    symbols,
    lineMap,
    sections: { initOff, initLen: init.length, loopOff, loopLen: loop.length, prologueLen },
    stats: {
      imageBytes: len,
      codeBytes: init.length + loop.length,
      vars: nslots,
      stack: stackNeed,
      ramBytes: nslots * 4 + stackNeed * 4,
    },
  };
}
