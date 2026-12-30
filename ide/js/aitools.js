// Tools an AI model can call to write TinyScan programs: read the language
// reference and the examples, compile, simulate and disassemble. The IDE's
// AI panel and the MCP server (tools/mcp-server.mjs) both use them, so a
// model sees the same tools in Claude, Gemini, ChatGPT or the IDE.
//
// None of them reaches a device: uploading stays a person's decision.
//
//   const tools = makeTools(ctx)
//   tools.list            -> [{ name, description, schema }]   (JSON Schema)
//   await tools.call(name, args) -> text for the model (throws ToolError on bad input)
//
// ctx: {
//   examples(): Promise<string[]>, example(name): Promise<string>,
//   board?(): board profile used when a call names none (default: Generic),
//   editor?: { get(): string, set(text): void }   (adds read_editor / write_editor)
// }

import { compile, DEFAULT_BOARD } from './compiler.js';
import { BOARDS, KINDS } from './boards.js';
import { VM } from './vm.js';
import { disassemble } from './disasm.js';
import { leafRows } from './symbols.js';
import { T, fromCells, toCells, formatValue } from './num.js';
import { IO } from './opcodes.js';
import { LANGUAGE_REFERENCE } from './langref.js';
import { VERSION } from './version.js';

export class ToolError extends Error {}

export const INSTRUCTIONS = `You help people write TinyScan programs. TinyScan (version ${VERSION}) is a small scan-cycle language for microcontrollers, like a PLC: a program declares inputs and outputs mapped to IO slots (DI, DO, AI, AO, PWM), variables and timers, and its loop block runs once every cycle. It is not C, Python or Structured Text: read the language reference (get_language_reference) before you write code, and copy the style of the examples.
Always check a program with compile before you show it or write it, and fix every error and warning. Use simulate to show that it behaves as asked (set inputs, watch outputs over time). Keep programs small: they run on tiny chips. Explain briefly what the program does and which slots it uses.
You cannot upload to a board; the person does that in the IDE.`;

const str = (description) => ({ type: 'string', description });
const int = (description) => ({ type: 'integer', description });
const BOARD_ARG = str('Board profile name from list_boards (sets which IO slots exist). Default: the current board, or "Generic".');

const BASE = [
  {
    name: 'get_language_reference',
    description: 'The TinyScan language reference: program structure, declarations, types, statements, built-in functions, timers, limits. Read it before writing code.',
    schema: { type: 'object', properties: {} },
  },
  {
    name: 'list_examples',
    description: 'Names of the example programs that come with TinyScan, with their first comment line.',
    schema: { type: 'object', properties: {} },
  },
  {
    name: 'get_example',
    description: 'The source of one example program.',
    schema: { type: 'object', properties: { name: str('Example name from list_examples, e.g. "heater".') }, required: ['name'] },
  },
  {
    name: 'list_boards',
    description: 'The board profiles: how many DI, DO, AI, AO and PWM slots each has, their pins, and named slots such as LED or BOOT.',
    schema: { type: 'object', properties: {} },
  },
  {
    name: 'compile',
    description: 'Compile a TinyScan program. Returns errors and warnings with line:column, or the image size, RAM use and the declared variables.',
    schema: { type: 'object', properties: { source: str('The whole program.'), board: BOARD_ARG }, required: ['source'] },
  },
  {
    name: 'simulate',
    description: 'Compile and run a program in the simulator for a number of cycles, with inputs you set (at the start or at given cycles), and report how the variables change. Timers run on simulated time (cycle count × cycle time).',
    schema: {
      type: 'object',
      properties: {
        source: str('The whole program.'),
        board: BOARD_ARG,
        cycles: int('How many cycles to run after init (1 to 20000, default 100).'),
        inputs: {
          type: 'array',
          description: 'Input values. Each is set before cycle number `cycle` runs and stays (cycle 0, the default, is before init; cycles are numbered from 1). bool: true/false; int: a number (AI: 0..1000).',
          items: {
            type: 'object',
            properties: { name: str('Input variable name.'), value: str('Value, e.g. "true", "500".'), cycle: int('Cycle from which it applies (default 0).') },
            required: ['name', 'value'],
          },
        },
        watch: { type: 'array', items: { type: 'string' }, description: 'Variable names to report (default: all; array elements as name[i]).' },
        every: int('Report every N cycles instead of only when a watched value changes.'),
      },
      required: ['source'],
    },
  },
  {
    name: 'disassemble',
    description: 'Compile a program and list its bytecode with source line numbers (for size questions or debugging the compiler).',
    schema: { type: 'object', properties: { source: str('The whole program.'), board: BOARD_ARG }, required: ['source'] },
  },
];

const EDITOR = [
  {
    name: 'read_editor',
    description: 'The program currently in the IDE editor.',
    schema: { type: 'object', properties: {} },
  },
  {
    name: 'write_editor',
    description: 'Replace the person\'s program in the IDE editor with the finished program (they can undo it). Returns the compile result. Only write a program that compiles, and only the final one: never drafts, tests or probes (check those with compile and simulate, which take the source). Normally once per answer, as the last step.',
    schema: { type: 'object', properties: { source: str('The whole new program.') }, required: ['source'] },
  },
];

const TCODE = { int: T.I32, uint: T.U32, int64: T.I64, uint64: T.U64, float: T.F32, double: T.F64 };
const MAX_LINES = 200;

function boardOf(name, ctx) {
  if (!name) return ctx.board?.() ?? DEFAULT_BOARD;
  const b = BOARDS.find((x) => x.name.toLowerCase() === String(name).toLowerCase())
    ?? BOARDS.find((x) => x.name.toLowerCase().startsWith(String(name).toLowerCase()));
  if (!b) throw new ToolError(`no board "${name}"; use one of: ${BOARDS.map((x) => x.name).join(', ')}`);
  return b;
}

const needSource = (a) => {
  if (typeof a.source !== 'string' || !a.source.trim()) throw new ToolError('source (the whole program) is required');
  if (a.source.length > 100000) throw new ToolError('source is too long');
  return a.source;
};

function diagText(r) {
  const fmt = (d) => `  line ${d.line}:${d.col}  ${d.msg}`;
  const out = [];
  if (r.errors.length) out.push(`${r.errors.length} error(s):`, ...r.errors.map(fmt));
  if (r.warnings.length) out.push(`${r.warnings.length} warning(s):`, ...r.warnings.map(fmt));
  return out;
}

function compileText(r, board) {
  if (!r.ok) return ['Compile FAILED on board ' + board.name, ...diagText(r)].join('\n');
  const s = r.stats;
  const vars = r.symbols.filter((x) => !x.lib && x.kind !== 'const').map((x) =>
    `  ${x.retain ? 'retain ' : ''}${x.kind} ${x.name} : ${x.type}${x.arr ? `[${x.arr}]` : ''}${x.slotName ? ' @ ' + x.slotName : ''}`);
  return [
    `Compiled OK on board ${board.name}: ${s.imageBytes} bytes, ${s.vars} variable slots, stack ${s.stack}, cycle ${r.cycleMs} ms` +
      (r.version > 2 ? ', needs TinyScan 1.1 firmware (arrays with computed index, for or retain)' : ''),
    ...diagText(r),
    'Declared:', ...vars,
    ...structText(r),
  ].join('\n');
}

// the structs the variables use, with their fields
function structText(r) {
  const seen = new Map();
  const add = (l) => { if (seen.has(l.name)) return; seen.set(l.name, l); for (const f of l.fields) if (f.struct) add(f.struct); };
  for (const x of r.symbols) if (x.struct) add(x.struct);
  if (!seen.size) return [];
  return ['Structs:', ...[...seen.values()].map((l) => `  struct ${l.name} (${l.cells} slots): ${l.fields.map((f) => `${f.name} : ${f.type}${f.arr ? `[${f.arr}]` : ''}`).join(', ')}`)];
}

// one watched value: a variable, or one element of an array or struct
function watchList(r, names) {
  const all = [];
  for (const s of r.symbols) {
    // a function's parameters and locals share slots with other functions': no value between scans
    if (s.lib || s.kind === 'const' || s.kind === 'timer' || s.fn) continue;
    all.push(...leafRows(s, 16)); // arrays and structs: one value per row
  }
  if (!names?.length) return all;
  return names.flatMap((n) => {
    // a whole array or struct: all its rows
    const part = all.filter((x) => x.name.startsWith(`${n}.`) || x.name.startsWith(`${n}[`));
    if (part.length && !all.some((x) => x.name === n)) return part;
    const s = all.find((x) => x.name === n) ?? r.symbols.find((x) => x.name === n && x.kind === 'timer');
    if (!s && r.symbols.some((x) => x.name === n && x.fn)) throw new ToolError(`'${n}' belongs to a function and only has a value while it runs: watch a global it writes`);
    if (!s) throw new ToolError(`'${n}' is not a variable of this program`);
    return s;
  });
}

function valueOf(s, vars) {
  if (s.kind === 'timer') return `${vars[s.slot]}ms`;
  if (s.type === 'bool') return vars[s.slot] ? 'true' : 'false';
  const t = TCODE[s.type];
  return formatValue(t, fromCells(t, vars[s.slot], vars[s.slot + 1] ?? 0));
}

function parseInput(s, text) {
  const v = String(text).trim();
  if (s.type === 'bool') {
    if (/^(true|1|on)$/i.test(v)) return 1;
    if (/^(false|0|off)$/i.test(v)) return 0;
    throw new ToolError(`input ${s.name} is bool: use true or false, not "${v}"`);
  }
  const n = Number(v);
  if (!Number.isFinite(n)) throw new ToolError(`input ${s.name} needs a number, not "${v}"`);
  return toCells(TCODE[s.type] ?? T.I32, s.type === 'float' || s.type === 'double' ? n : Math.trunc(n))[0];
}

function simulate(a, ctx) {
  const board = boardOf(a.board, ctx);
  const r = compile(needSource(a), board);
  if (!r.ok) return compileText(r, board);
  const cycles = a.cycles === undefined ? 100 : Math.trunc(Number(a.cycles));
  if (!(cycles >= 1 && cycles <= 20000)) throw new ToolError('cycles must be 1 to 20000');
  const every = a.every === undefined ? 0 : Math.trunc(Number(a.every));
  if (!(every >= 0)) throw new ToolError('every must be a positive number');

  // inputs: { cycle -> [[kind, chan, value]] }, applied before that cycle
  const pins = { [IO.DI]: new Int32Array(256), [IO.AI]: new Int32Array(256) };
  const at = new Map();
  for (const inp of a.inputs ?? []) {
    const s = r.symbols.find((x) => x.name === inp?.name);
    if (!s || s.kind !== 'input') throw new ToolError(`'${inp?.name}' is not an input of this program (inputs: ${r.symbols.filter((x) => x.kind === 'input').map((x) => x.name).join(', ') || 'none'})`);
    const c = inp.cycle === undefined ? 0 : Math.trunc(Number(inp.cycle));
    if (!(c >= 0 && c <= cycles)) throw new ToolError(`input ${s.name}: cycle must be 0 to ${cycles}`);
    if (!at.has(c)) at.set(c, []);
    at.get(c).push([s.io, s.chan, parseInput(s, inp.value), s.name, inp.value]);
  }
  const apply = (c) => { for (const [k, ch, v] of at.get(c) ?? []) pins[k][ch] = v; };
  const watch = watchList(r, a.watch);
  const vm = new VM(r.image, { read: (k, ch) => pins[k]?.[ch] ?? 0, write: () => {} });
  const lines = [`Simulated on board ${board.name}, cycle ${r.cycleMs} ms, ${cycles} cycles (${(cycles * r.cycleMs / 1000).toFixed(3)} s).`];
  for (const [c, list] of [...at].sort((x, y) => x[0] - y[0])) lines.push(`  input at cycle ${c}: ${list.map((x) => `${x[3]}=${x[4]}`).join(', ')}`);
  apply(0);
  let res = vm.reset();
  const row = (label) => `${label}: ${watch.map((s) => `${s.name}=${valueOf(s, vm.vars)}`).join(' ')}`;
  let prev = watch.map((s) => valueOf(s, vm.vars));
  lines.push(row('after init'));
  let shown = 0, cut = false;
  for (let c = 1; c <= cycles && res !== 'fault'; c++) {
    apply(c);
    res = vm.cycle();
    const cur = watch.map((s) => valueOf(s, vm.vars));
    const changed = cur.some((v, i) => v !== prev[i]);
    if (every ? c % every === 0 || c === cycles : changed) {
      if (shown < MAX_LINES) {
        const t = `cycle ${c} (t=${c * r.cycleMs} ms)`;
        lines.push(every ? row(t) : `${t}: ${watch.map((s, i) => (cur[i] !== prev[i] ? `${s.name}=${cur[i]}` : null)).filter(Boolean).join(' ')}`);
        shown++;
      } else cut = true;
    }
    prev = cur;
  }
  if (cut) lines.push(`… (more than ${MAX_LINES} report lines; use watch or every to narrow it)`);
  if (res === 'fault') lines.push(`FAULT at cycle ${vm.cycles}: the program stopped (outputs off).`);
  lines.push(row('final'));
  if (r.warnings.length) lines.push(...diagText(r));
  return lines.join('\n');
}

export function makeTools(ctx = {}) {
  const list = ctx.editor ? [...BASE, ...EDITOR] : BASE;
  const handlers = {
    get_language_reference: () => LANGUAGE_REFERENCE,
    list_examples: async () => {
      const out = [];
      for (const n of await ctx.examples()) {
        const src = await ctx.example(n);
        out.push(`${n}: ${(/^\s*\/\/\s*(.*)$/m.exec(src)?.[1] ?? '').trim()}`);
      }
      return out.join('\n');
    },
    get_example: async (a) => {
      const names = await ctx.examples();
      if (!names.includes(a.name)) throw new ToolError(`no example "${a.name}"; examples: ${names.join(', ')}`);
      return ctx.example(a.name);
    },
    list_boards: () => BOARDS.map((b) => {
      const slots = KINDS.map((k) => `${b[k] ?? 0} ${k}`).join(', ');
      const pins = b.pins ? '\n  pins: ' + KINDS.filter((k) => b.pins[k].length).map((k) => b.pins[k].map((p, i) => `${k}${i}=${p}`).join(' ')).join(' | ') : '';
      const named = b.aliases ? `\n  named slots: ${Object.entries(b.aliases).map(([n, s]) => `${n}=${s}`).join(' ')}` : '';
      return `${b.name}: ${slots}${b.firmware ? ` (${b.firmware})` : ''}${pins}${named}`;
    }).join('\n'),
    compile: (a) => { const board = boardOf(a.board, ctx); return compileText(compile(needSource(a), board), board); },
    simulate: (a) => simulate(a, ctx),
    disassemble: (a) => {
      const board = boardOf(a.board, ctx);
      const r = compile(needSource(a), board);
      if (!r.ok) return compileText(r, board);
      return disassemble(r.image, r.symbols, r.lineMap, r.functions);
    },
    read_editor: () => ctx.editor.get() || '(the editor is empty)',
    write_editor: (a) => {
      const src = needSource(a);
      ctx.editor.set(src);
      const board = boardOf(undefined, ctx);
      return 'Written to the editor.\n' + compileText(compile(src, board), board);
    },
  };
  const byName = new Map(list.filter((t) => Object.hasOwn(handlers, t.name)).map((t) => [t.name, handlers[t.name]]));
  return {
    list,
    async call(name, args = {}) {
      if (!list.some((t) => t.name === name)) throw new ToolError(`unknown tool ${name}`);
      if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new ToolError('arguments must be an object');
      // A Map lookup, not handlers[name]: a name can only reach a handler
      // listed above, never an inherited method such as constructor.
      const run = byName.get(name);
      if (typeof run !== 'function') throw new ToolError(`unknown tool ${name}`);
      return String(await run(args));
    },
  };
}
