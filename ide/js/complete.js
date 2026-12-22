// Autocomplete for the editor: what may be typed at the cursor.
//
// complete(text, pos, board) -> { from, to, items: [{ label, kind, detail, insert }] } or null
//
// It reads the declarations straight from the text, so it also works while
// the program doesn't compile. `insert` may hold "$0", where the cursor goes;
// lines after the first are indented like the cursor's line.

import { ALL_FUNCS, TYPE_WORDS, CONSTANTS, DEFAULT_BOARD } from './compiler.js';
import { KINDS } from './boards.js';

const SNIPPETS = [
  { label: 'struct', detail: 'struct Name … end', insert: 'struct $0\n  x : float\nend' },
  { label: 'if', detail: 'if … then … end', insert: 'if $0 then\n  \nend' },
  { label: 'elsif', detail: 'elsif … then', insert: 'elsif $0 then' },
  { label: 'for', detail: 'for i = 0 to 9 … end', insert: 'for i = 0 to $0\n  \nend' },
  { label: 'switch', detail: 'switch x case … end', insert: 'switch $0\ncase 0:\n  \nelse\n  \nend' },
  { label: 'func', detail: 'func name(x: int): int … end', insert: 'func $0(x: int): int\n  return x\nend' },
  { label: 'loop', detail: 'loop … end', insert: 'loop\n  $0\nend' },
  { label: 'init', detail: 'init … end', insert: 'init\n  $0\nend' },
];
// Words that start a line (statements and declarations).
const LINE_WORDS = ['program', 'cycle', 'input', 'output', 'var', 'const', 'timer', 'retain', 'struct', 'end', 'else', 'case', 'return'];
const DECL_RE = /^\s*(?:retain\s+)?(var|input|output|const|timer)\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(?::\s*(\w+)(\s*\[[^\]]*\])?)?(?:\s*@\s*(\w+))?/;

// The structs the program declares: name -> [{ name, type, arr }]
export function structsIn(text) {
  const out = new Map();
  let cur = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\/\/.*$/, '');
    const m = /^\s*struct\s+([A-Za-z_]\w*)\s*$/.exec(line);
    if (m) { cur = []; out.set(m[1], cur); continue; }
    if (!cur) continue;
    if (/^\s*end\b/.test(line)) { cur = null; continue; }
    const f = /^\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:\s*(\w+)\s*(\[[^\]]*\])?/.exec(line);
    if (f) for (const n of f[1].split(',')) cur.push({ name: n.trim(), type: f[2], arr: f[3]?.replace(/\s/g, '') ?? '' });
  }
  return out;
}

// the type of the place written just before a '.', like zones[i].p
function typeBefore(text, before, here) {
  const m = /([A-Za-z_]\w*)((?:\s*\[[^\[\]]*\]|\s*\.\s*[A-Za-z_]\w*)*)\s*\.\s*$/.exec(before);
  if (!m) return null;
  const structs = structsIn(text);
  const d = [...declared(text).values()].find((x) => x.label === m[1] && (!x.fn || x.fn === here));
  let ty = d?.type;
  for (const part of m[2].matchAll(/\.\s*([A-Za-z_]\w*)/g)) ty = structs.get(ty)?.find((f) => f.name === part[1])?.type;
  return structs.get(ty) ? ty : null;
}

// Every name the program declares, with what it is.
export function declared(text) {
  const out = new Map();
  const add = (name, kind, detail, inFn = fn, type) => { if (!out.has(name)) out.set(name, { label: name, kind, detail, fn: inFn, type }); };
  const lines = text.split('\n');
  let fn = null;
  for (const raw of lines) {
    const line = raw.replace(/\/\/.*$/, '');
    let m = /^\s*func\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?::\s*(\w+))?/.exec(line);
    if (m) {
      fn = m[1];
      add(m[1], 'func', `func ${m[1]}(${m[2].trim()})${m[3] ? ': ' + m[3] : ''}`, null);
      for (const p of m[2].split(',')) {
        const pm = /^\s*(?:inout\s+)?([A-Za-z_]\w*)\s*:\s*(\w+)/.exec(p);
        if (pm) add(pm[1], 'param', `${pm[2]} (parameter of ${fn})`, fn, pm[2]);
      }
      continue;
    }
    if (fn && /^end\b/.test(line)) fn = null; // a func's end is at column 0
    m = DECL_RE.exec(line);
    if (m) {
      const [, kind, names, type, arr, slot] = m;
      const vm = /=\s*([^\n]+)$/.exec(line);
      const t = kind === 'timer' ? 'timer' : (type ?? (vm && /^\s*-?\d+\.\d|^\s*-?\d+e/i.test(vm[1]) ? 'float' : vm && /^\s*(true|false)\b/.test(vm[1]) ? 'bool' : 'int'));
      const where = fn ? ` (in ${fn})` : '';
      for (const n of names.split(',').map((x) => x.trim())) {
        add(n, kind, kind === 'timer' ? 'timer' : `${/^\s*retain/.test(line) ? 'retain ' : ''}${kind} ${t}${arr ? arr.replace(/\s/g, '') : ''}${slot ? ' @ ' + slot : ''}${where}`, fn, t);
      }
      continue;
    }
    m = /^\s*for\s+([A-Za-z_]\w*)\s*=/.exec(line);
    if (m) add(m[1], 'for', 'int (for loop)');
  }
  return out;
}

// The board's IO slots, then its named ones (BOOT, LED …).
export function slotNames(board = DEFAULT_BOARD) {
  const out = [];
  for (const k of KINDS) for (let i = 0; i < (board[k] ?? 0); i++) {
    out.push({ label: `${k}${i}`, kind: 'slot', detail: board.pins?.[k]?.[i] ? `${k}${i} = ${board.pins[k][i]}` : `${k} slot ${i}` });
  }
  for (const [name, slot] of Object.entries(board.aliases ?? {})) out.push({ label: name, kind: 'slot', detail: `= ${slot}` });
  return out;
}

const PRIO = { input: 0, output: 0, var: 0, const: 0, timer: 0, param: 0, for: 0, func: 0, snippet: 1, keyword: 1, builtin: 2, type: 3, slot: 0 };

// The func the cursor is in (null at the top level).
function funcAt(text, pos) {
  let fn = null;
  for (const line of text.slice(0, pos).split('\n')) {
    const m = /^\s*func\s+([A-Za-z_]\w*)/.exec(line);
    if (m) fn = m[1];
    else if (fn && /^end\b/.test(line)) fn = null;
  }
  return fn;
}

export function complete(text, pos, board = DEFAULT_BOARD) {
  let from = pos;
  while (from > 0 && /\w/.test(text[from - 1])) from--;
  let to = pos;
  while (to < text.length && /\w/.test(text[to])) to++;
  const word = text.slice(from, pos);
  const lineStart = text.lastIndexOf('\n', from - 1) + 1;
  const before = text.slice(lineStart, from);
  if (/\/\//.test(before) || /^[0-9]/.test(word)) return null; // in a comment, or a number

  let items;
  const sty = /\.\s*$/.test(before) ? typeBefore(text, before, funcAt(text, lineStart)) : null;
  if (sty) items = structsIn(text).get(sty).map((f) => ({ label: f.name, kind: 'var', detail: `${f.type}${f.arr} (field of ${sty})` }));
  else if (/\.\s*$/.test(before)) return null; // a field of something we can't tell
  else if (/@\s*$/.test(before)) items = slotNames(board);
  else if (/:\s*$/.test(before) && !/^\s*case\b/.test(before)) items = [...TYPE_WORDS, 'pwm', ...structsIn(text).keys()].map((t) => ({ label: t, kind: 'type', detail: structsIn(text).has(t) ? 'struct' : 'type' }));
  else if (/^\s*(?:retain\s+)?(?:var|input|output|const|timer|func|program|struct)\s+$/.test(before) || /^\s*for\s+$/.test(before)) return null; // a new name
  else {
    const atLineStart = /^\s*$/.test(before);
    const here = funcAt(text, lineStart);
    const names = [...declared(text).values()].filter((d) => !d.fn || d.fn === here);
    items = [
      ...names,
      ...Object.entries(ALL_FUNCS).map(([k, v]) => ({ label: k, kind: 'builtin', detail: v.doc, insert: `${k}($0)` })),
      ...Object.keys(CONSTANTS).map((k) => ({ label: k, kind: 'const', detail: `built-in constant ${CONSTANTS[k].toFixed(6)}` })),
      ...[...TYPE_WORDS].map((t) => ({ label: t, kind: 'type', detail: `conversion: ${t}(x)`, insert: `${t}($0)` })),
      ...['and', 'or', 'not', 'true', 'false', 'then', 'to', 'step'].map((k) => ({ label: k, kind: 'keyword' })),
      ...(atLineStart ? [...SNIPPETS.map((s) => ({ ...s, kind: 'snippet' })), ...LINE_WORDS.map((k) => ({ label: k, kind: 'keyword' }))] : []),
    ];
  }
  const lw = word.toLowerCase();
  const seen = new Set();
  const list = items.filter((it) => {
    if (seen.has(it.label)) return false;
    if (lw && !it.label.toLowerCase().startsWith(lw) && !(lw.length >= 2 && it.label.toLowerCase().includes(lw))) return false;
    seen.add(it.label);
    return true;
  });
  const order = new Map(list.map((it, i) => [it, i]));
  const pre = (it) => (it.label === word ? -1 : it.label.startsWith(word) ? 0 : 1);
  list.sort((a, b) => pre(a) - pre(b) || (PRIO[a.kind] ?? 2) - (PRIO[b.kind] ?? 2) || order.get(a) - order.get(b));
  if (!list.length) return null;
  // the word is already complete and is the only choice: nothing to offer
  if (list.length === 1 && list[0].label === text.slice(from, to) && !list[0].insert) return null;
  return { from, to, items: list.slice(0, 50) };
}

// The text to insert for an item, and where the cursor ends up (offset in it).
// nextChar: the character after the word; a call that already has its
// "(" gets only the name.
export function expand(item, indent = '', nextChar = '') {
  let s = item.insert ?? item.label;
  if (nextChar === '(') s = s.replace(/\(\$0\)$/, '');
  s = s.replace(/\n/g, '\n' + indent);
  const at = s.indexOf('$0');
  if (at < 0) return { text: s, cursor: s.length };
  return { text: s.slice(0, at) + s.slice(at + 2), cursor: at };
}
