// Structs: random programs checked against the same program written with
// plain arrays and explicit range checks, on the JS and the C VM; layout,
// defaults, inout, retain and messages.

import { compile } from '../ide/js/compiler.js';
import { VM } from '../ide/js/vm.js';
import { T, fromCells } from '../ide/js/num.js';

const TY = { float: T.F32, int: T.I32, bool: T.I32, int64: T.I64, uint: T.U32 };

// interesting index values: in range, just outside, and ones whose product
// with a stride wraps around 2^32 into the array
const VALS = [-1, 0, 1, 2, 3, 4, 5, 2147483647, -2147483648, 1431655766, -1431655765, 65535, 65536];

// One random program twice: with structs (A) and with plain arrays (B).
//   struct S { a : int = 3, b : int[3], c : int64 = 5 }, var s : S[4]
//   struct Q { p : S[2], k : int },                       var q : Q[3]
function structPair(rand) {
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const I = () => pick(['i', 'j', 'k', 'i', 'j', 'k', '0', '1']); // constants that fit every dimension
  const E = () => pick(['i', 'j', 'k', 'x', String(Math.floor(rand() * 100) - 50), `(x + ${Math.floor(rand() * 9)})`]);
  const opsA = [], opsB = [];
  const rdB = (S, ...ix) => (S === 's' ? ix : ix); // readability only
  // copy an S from one place to another in B, through temporaries
  const sRead = (pre, ix) => [`ta = ${pre}a_r(${ix})`, `tb0 = ${pre}b_r(${ix}, 0)`, `tb1 = ${pre}b_r(${ix}, 1)`, `tb2 = ${pre}b_r(${ix}, 2)`, `tc = ${pre}c_r(${ix})`];
  const sWrite = (pre, ix) => [`${pre}a_w(${ix}, ta)`, `${pre}b_w(${ix}, 0, tb0)`, `${pre}b_w(${ix}, 1, tb1)`, `${pre}b_w(${ix}, 2, tb2)`, `${pre}c_w(${ix}, tc)`];
  const n = 6 + Math.floor(rand() * 10);
  for (let o = 0; o < n; o++) {
    const [i1, i2, i3, e] = [I(), I(), I(), E()];
    switch (Math.floor(rand() * 14)) {
      case 0: opsA.push(`s[${i1}].a = ${e}`); opsB.push(`sa_w(${i1}, ${e})`); break;
      case 1: opsA.push(`s[${i1}].b[${i2}] = ${e}`); opsB.push(`sb_w(${i1}, ${i2}, ${e})`); break;
      case 2: opsA.push(`s[${i1}].c = int64(${e}) + s[${i2}].c`); opsB.push(`sc_w(${i1}, int64(${e}) + sc_r(${i2}))`); break;
      case 3: opsA.push(`x = s[${i1}].a + s[${i1}].b[${i2}] - int(s[${i2}].c)`); opsB.push(`x = sa_r(${i1}) + sb_r(${i1}, ${i2}) - int(sc_r(${i2}))`); break;
      case 4: opsA.push(`q[${i1}].p[${i2}].b[${i3}] = ${e}`); opsB.push(`qb_w(${i1}, ${i2}, ${i3}, ${e})`); break;
      case 5: opsA.push(`x = x + q[${i1}].p[${i2}].b[${i3}] + q[${i1}].k`); opsB.push(`x = x + qb_r(${i1}, ${i2}, ${i3}) + qk_r(${i1})`); break;
      case 6: opsA.push(`q[${i1}].k = ${e}`); opsB.push(`qk_w(${i1}, ${e})`); break;
      case 7: opsA.push(`s[${i1}] = s[${i2}]`); opsB.push(...sRead('s', i2), ...sWrite('s', i1)); break;
      case 8: opsA.push(`q[${i1}].p[${i2}] = s[${i3}]`); opsB.push(...sRead('s', i3), ...sWrite('q', `${i1}, ${i2}`)); break;
      case 9: opsA.push(`s[${i1}] = q[${i2}].p[${i3}]`); opsB.push(...sRead('q', `${i2}, ${i3}`), ...sWrite('s', i1)); break;
      case 10: case 11: {
        const [aP, bP] = rand() < 0.5 ? [`s[${i1}]`, ['s', i1]] : [`q[${i1}].p[${i2}]`, ['q', `${i1}, ${i2}`]];
        opsA.push(`bump(${aP}, ${e})`);
        opsB.push(...sRead(bP[0], bP[1]), `d = ${e}`, 'ta = ta + d', 'tb1 = tb1 + ta', 'tc = tc + int64(d)', ...sWrite(bP[0], bP[1]));
        break;
      }
      case 12: opsA.push(`s[${i1}] = mk(${e})`); opsB.push(`ta = ${e}`, 'tb0 = 0', 'tb1 = 0', 'tb2 = 0', 'tc = 5', ...sWrite('s', i1)); break;
      default: opsA.push(`s[${i1}].b[${i2}] = s[${i2}].b[${i1}] + q[${i3}].p[1].a`); opsB.push(`sb_w(${i1}, ${i2}, sb_r(${i2}, ${i1}) + qa_r(${i3}, 1))`);
    }
  }
  void rdB;
  const head = `cycle 10ms
var vals : int[${VALS.length}] = [${VALS.join(', ')}]
var n, i, j, k, x, chk : int
`;
  const tick = `  n = n + 1
  i = vals[(n * 7 + 3) % ${VALS.length}]
  j = vals[(n * 5 + 1) % ${VALS.length}]
  k = vals[(n * 11 + 6) % ${VALS.length}]
`;
  // the same checksum over every value, in both
  const chkA = `  chk = x
  for a = 0 to 3
    chk = chk * 31 + s[a].a + s[a].b[0] * 3 + s[a].b[1] * 5 + s[a].b[2] * 7 + int(s[a].c)
  end
  for a = 0 to 2
    chk = chk * 17 + q[a].k
    for b = 0 to 1
      chk = chk * 13 + q[a].p[b].a + q[a].p[b].b[0] * 3 + q[a].p[b].b[1] * 5 + q[a].p[b].b[2] * 7 + int(q[a].p[b].c)
    end
  end
`;
  const chkB = `  chk = x
  for a = 0 to 3
    chk = chk * 31 + s_a[a] + s_b[a * 3] * 3 + s_b[a * 3 + 1] * 5 + s_b[a * 3 + 2] * 7 + int(s_c[a])
  end
  for a = 0 to 2
    chk = chk * 17 + q_k[a]
    for b = 0 to 1
      chk = chk * 13 + q_a[a * 2 + b] + q_b[(a * 2 + b) * 3] * 3 + q_b[(a * 2 + b) * 3 + 1] * 5 + q_b[(a * 2 + b) * 3 + 2] * 7 + int(q_c[a * 2 + b])
    end
  end
`;
  const A = `${head}struct S
  a : int = 3
  b : int[3]
  c : int64 = 5
end
struct Q
  p : S[2]
  k : int
end
var s : S[4]
var q : Q[3]
func bump(inout v: S, d: int)
  v.a = v.a + d
  v.b[1] = v.b[1] + v.a
  v.c = v.c + int64(d)
end
func mk(a: int): S
  var r : S
  r.a = a
  return r
end
loop
${tick}${opsA.map((o) => `  ${o}\n`).join('')}${chkA}end
`;
  const fnB = (name, params, guard, body, ret) => `func ${name}(${params}): ${ret}\n  if ${guard} then\n    return ${body}\n  end\n  return ${ret === 'int64' ? 'int64(0)' : '0'}\nend\nfunc ${name.replace('_r', '_w')}(${params}, v: ${ret})\n  if ${guard} then\n    ${body} = v\n  end\nend\n`;
  const okI = (v, nn) => `(${v} >= 0 and ${v} < ${nn})`;
  const B = `${head}var s_a : int[4] = [3, 3, 3, 3]
var s_b : int[12]
var s_c : int64[4] = [5, 5, 5, 5]
var q_a : int[6] = [3, 3, 3, 3, 3, 3]
var q_b : int[18]
var q_c : int64[6] = [5, 5, 5, 5, 5, 5]
var q_k : int[3]
var ta, tb0, tb1, tb2, d : int
var tc : int64
${fnB('sa_r', 'i1: int', okI('i1', 4), 's_a[i1]', 'int')}${fnB('sb_r', 'i1: int, i2: int', `${okI('i1', 4)} and ${okI('i2', 3)}`, 's_b[i1 * 3 + i2]', 'int')}${fnB('sc_r', 'i1: int', okI('i1', 4), 's_c[i1]', 'int64')}${fnB('qa_r', 'i1: int, i2: int', `${okI('i1', 3)} and ${okI('i2', 2)}`, 'q_a[i1 * 2 + i2]', 'int')}${fnB('qb_r', 'i1: int, i2: int, i3: int', `${okI('i1', 3)} and ${okI('i2', 2)} and ${okI('i3', 3)}`, 'q_b[(i1 * 2 + i2) * 3 + i3]', 'int')}${fnB('qc_r', 'i1: int, i2: int', `${okI('i1', 3)} and ${okI('i2', 2)}`, 'q_c[i1 * 2 + i2]', 'int64')}${fnB('qk_r', 'i1: int', okI('i1', 3), 'q_k[i1]', 'int')}loop
${tick}${opsB.map((o) => `  ${o}\n`).join('')}${chkB}end
`;
  return { A, B };
}

// the values of x and chk after each scan
function trace(src, n) {
  const r = compile(src);
  if (!r.ok) throw new Error(`${r.errors.map((e) => `${e.line}:${e.col} ${e.msg}`).join('\n')}\n${src}`);
  const vm = new VM(r.image, { read: () => 0, write() {} });
  const sx = r.symbols.find((s) => s.name === 'x'), sc = r.symbols.find((s) => s.name === 'chk');
  const out = [];
  for (let c = 0; c <= n; c++) {
    if ((c ? vm.cycle() : vm.reset()) === 'fault') throw new Error(`fault in\n${src}`);
    out.push(`${vm.vars[sx.slot]} ${vm.vars[sc.slot]}`);
  }
  return { r, out: out.join('\n') };
}

function prog(decl, body) {
  const r = compile(`cycle 100ms\n${decl}\nloop\n${body}\nend`);
  if (!r.ok) throw new Error(r.errors.map((e) => `${e.line}:${e.col} ${e.msg}`).join('\n'));
  const vm = new VM(r.image, { read: () => 0, write() {} });
  vm.reset();
  const get = (name, off = 0, type) => { const s = r.symbols.find((x) => x.name === name); return fromCells(TY[type ?? s.type], vm.vars[s.slot + off], vm.vars[s.slot + off + 1]); };
  return { r, vm, get, step: (k = 1) => { for (let i = 0; i < k; i++) vm.cycle(); } };
}
const errOf = (src) => { const r = compile(src); return r.ok ? { msg: '(compiled)' } : r.errors[0]; };

export async function structTests({ t, eq, ok, cTrace, jsTrace }) {
  await t('structs: random programs match the same program on plain arrays, and C VM == JS VM', () => {
    let seed = 7;
    const rand = () => ((seed = (Math.imul(seed, 1103515245) + 12345) | 0) >>> 8) / 0x1000000;
    for (let k = 0; k < 60; k++) {
      const { A, B } = structPair(rand);
      const a = trace(A, 40), b = trace(B, 40);
      if (a.out !== b.out) {
        const la = a.out.split('\n'), lb = b.out.split('\n'), at = la.findIndex((l, i) => l !== lb[i]);
        throw new Error(`program ${k} differs at scan ${at}: ${la[at]} vs ${lb[at]}\n${A}`);
      }
      if (k < 20) eq(cTrace(a.r, [], 25, `struct${k}`), jsTrace(a.r, [], 25), `C VM, program ${k}`);
    }
  });

  await t('structs: layout, defaults, copies, function results and inout', () => {
    const p = prog(`struct Pt
  x : float = 1.5
  n : int64 = 7
  on : bool
end
struct Zone
  sp : float = 21.0
  hist : int[3] = [1, 2, 3]
  p : Pt
end
var zs : Zone[2]
var z, w : Zone
var y : float
var big : int64
func warmer(v: Zone, d: float): Zone
  var r = v
  r.sp = r.sp + d
  return r
end
func bump(inout v: Zone)
  v.hist[2] = v.hist[2] + 10
  v.p.n = v.p.n * 2
end`, ' z = warmer(zs[1], 0.5)\n bump(zs[0])\n w = z\n y = w.sp + zs[1].p.x\n big = zs[0].p.n');
    const L = p.r.symbols.find((s) => s.name === 'zs').struct;
    eq(L.fields.map((f) => [f.name, f.off, f.arr ?? 0]), [['sp', 0, 0], ['hist', 1, 3], ['p', 4, 0]], 'fields in order');
    eq([L.cells, L.fields[2].struct.fields.map((f) => f.off)], [10, [0, 2, 4]], 'int64 on an even cell, even size');
    p.step();
    eq([p.get('y'), String(p.get('big')), p.get('w', 0, 'float')], [23, '14', 21.5]);
    p.step(2);
    eq([p.get('zs', 3, 'int'), String(p.get('big'))], [33, '56'], 'inout copies back each scan');
  });

  await t('structs: outside an array reads 0 and writes nothing, also with wrapping indexes', () => {
    const p = prog('struct P\n  a : int = 5\n  b : int[3] = [1, 2, 3]\nend\nvar v : P[3]\nvar i, j : int\nvar r : int\nvar sum : int',
      ` v[i].b[j] = 99\n r = v[i].b[j]\n sum = 0\n for k = 0 to 2\n  sum = sum + v[k].a + v[k].b[0] + v[k].b[1] + v[k].b[2]\n end`);
    for (const [i, j] of [[3, 0], [-1, 2], [0, 3], [0, -1], [1431655766, 0], [-1431655765, 1], [2, 2147483647]]) {
      p.vm.vars[p.r.symbols.find((s) => s.name === 'i').slot] = i;
      p.vm.vars[p.r.symbols.find((s) => s.name === 'j').slot] = j;
      p.step();
      eq([p.get('r'), p.get('sum')], [0, 33], `v[${i}].b[${j}]`);
    }
  });

  await t('structs: retained, with their layout in the key; locals start at their defaults', () => {
    const r1 = compile('struct P\n  a : int = 1\n  b : float\nend\nretain var keep : P\nloop\n keep.a = keep.a + 1\nend');
    const r2 = compile('struct P\n  a : int = 1\n  c : float\nend\nretain var keep : P\nloop\n keep.a = keep.a + 1\nend');
    ok(r1.ok && r2.ok && r1.retain.cells === 2, JSON.stringify(r1.errors));
    ok(r1.retain.key !== r2.retain.key, 'a renamed field changes the key: old values are not restored into it');
    const p = prog('struct C\n  n : int = 4\n  t : float\nend\nvar out : int\nfunc f(x: int): int\n  var c : C\n  c.n = c.n + x\n  return c.n\nend', ' out = f(1) + f(2)');
    p.step(3);
    eq(p.get('out'), 11, 'a local struct starts afresh at every call');
  });

  await t('structs: clear compile errors', () => {
    const S = 'struct P\n  a : int\n  b : int[2]\nend\n';
    const E = (decl, body) => errOf(`${S}${decl}\nloop\n${body}\nend`).msg;
    ok(/struct P has no field 'c' \(fields: a, b\)/.test(E('var p : P\nvar y : int', ' y = p.c')), E('var p : P\nvar y : int', ' y = p.c'));
    ok(/'y' is int, not a struct/.test(E('var y : int', ' y = y.a')), 'not a struct');
    ok(/'p' is an array: pick an element first, e.g. p\[0\]\.a/.test(E('var p : P[2]\nvar y : int', ' y = p.a')), 'array then field');
    ok(/'p\.b' is an array: use one element/.test(E('var p : P\nvar y : int', ' y = p.b')), 'field array as a value');
    ok(/'Q' is not a type/.test(E('var q : Q', '')), 'unknown struct');
    ok(/cannot combine P with P|'\+' needs numbers, got P/.test(E('var p, r : P', ' p = p + r')), E('var p, r : P', ' p = p + r'));
    ok(/assignment to P 'p' needs P, got an integer constant/.test(E('var p : P', ' p = 1')), E('var p : P', ' p = 1'));
    ok(/starts with its fields' defaults/.test(E('var p : P = 1', '')), 'no initial value');
    ok(/IO variables are bool, int or \(outputs\) pwm, not P/.test(E('input p : P @ DI0', '')), 'no IO');
    ok(/struct 'P' is already declared/.test(E('struct P\n  z : int\nend', '')), 'twice');
    ok(/'R' is not a type/.test(errOf('struct Q\n  r : R\nend\nstruct R\n  a : int\nend\nloop\nend').msg), 'declared before use: no recursion');
    ok(/is 'inout': give a variable/.test(E('var y : int\nfunc f(inout v: int)\n  v = 1\nend', ' f(y + 1)')), 'inout needs a place');
    ok(/is 'inout' int, got float/.test(E('var y : float\nfunc f(inout v: int)\n  v = 1\nend', ' f(y)')), 'inout exact type');
    ok(/'i' is an input; inputs are read-only/.test(E('input i : int @ AI0\nfunc f(inout v: int)\n  v = 1\nend', ' f(i)')), 'inout input');
    ok(/take a field or element of what f\(…\) returns from a variable/.test(E('var y : int\nfunc f(): P\n  var r : P\n  return r\nend', ' y = f().a')), 'field of a call');
    // 'struct' and 'inout' are still names elsewhere
    ok(compile('var struct = 1\nvar inout = 2\nloop\n struct = inout + 1\nend').ok, 'old names still compile');
  });
}
