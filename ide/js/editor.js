// Lightweight code editor: a <textarea> with a syntax-highlighted layer
// behind it, a gutter with line numbers, breakpoints and diagnostics.
// No dependencies, so the IDE works offline as plain static files.
//
// Undo/redo is the editor's own (Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z): the browser's
// undo doesn't see edits made from script (auto-indent, Tab, loading a file).
// Typing is grouped into words; every other edit is one step.

import { KEYWORDS, BUILTINS, TYPE_WORDS, CONSTANTS } from './compiler.js';

const TYPES = new Set([...TYPE_WORDS, 'pwm', 'timer']);
const DECLS = new Set(['input', 'output', 'var', 'const', 'program', 'cycle', 'func']);

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// Highlight the whole text; returns an array of HTML strings, one per line.
export function highlight(text) {
  const out = [];
  let cur = '';
  const re = /(\/\/[^\n]*)|(\/\*[\s\S]*?(?:\*\/|$))|\b(0x[0-9a-fA-F_]+|0b[01_]+|[0-9][0-9_]*(?:\.[0-9][0-9_]*)?(?:[eE][+-]?[0-9]+)?)(ms|s|m|h)?\b|\b((?:DI|DO|AI|AO|PWM)[0-9]+|(?<=@\s*)[A-Za-z_][A-Za-z0-9_]*)\b|\b([a-zA-Z_][a-zA-Z0-9_]*)\b|(\n)/g;
  let last = 0;
  const emit = (cls, s) => {
    const parts = s.split('\n');
    parts.forEach((p, i) => {
      if (i > 0) { out.push(cur); cur = ''; }
      if (p) cur += cls ? `<span class="${cls}">${esc(p)}</span>` : esc(p);
    });
  };
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) emit('', text.slice(last, m.index));
    last = re.lastIndex;
    if (m[7]) { emit('', '\n'); continue; }
    if (m[1] || m[2]) emit('t-com', m[0]);
    else if (m[3] !== undefined) emit(m[4] ? 't-time' : 't-num', m[0]);
    else if (m[5]) emit('t-io', m[0]);
    else if (m[6]) {
      const w = m[6];
      if (w === 'true' || w === 'false') emit('t-num', w);
      else if (TYPES.has(w)) emit('t-type', w);
      else if (DECLS.has(w)) emit('t-decl', w);
      else if (w in CONSTANTS) emit('t-num', w);
      else if (KEYWORDS.has(w)) emit('t-kw', w);
      else if (BUILTINS[w]) emit('t-fn', w);
      else emit('t-id', w);
    }
  }
  if (last < text.length) emit('', text.slice(last));
  out.push(cur);
  return out;
}

export class Editor {
  constructor(root, { onChange, onToggleBreakpoint, onHover, onHistory } = {}) {
    this.root = root;
    this.onChange = onChange;
    this.onHistory = onHistory;
    this.hist = [];      // [{ v, s, e }]: text and selection after each step
    this.histAt = -1;    // the step shown
    this.lastKind = null;
    this.lastTime = 0;
    this.onToggleBreakpoint = onToggleBreakpoint;
    this.onHover = onHover;
    this.diags = new Map();
    this.breakpoints = new Set();
    this.execLine = null;
    root.classList.add('editor');
    root.innerHTML = '<div class="gutter"></div><div class="code"><pre class="hl" aria-hidden="true"></pre><textarea spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off"></textarea></div>';
    this.gutter = root.querySelector('.gutter');
    this.pre = root.querySelector('pre');
    this.ta = root.querySelector('textarea');
    this.ta.addEventListener('input', (e) => { this.record(e.inputType, e.data); this.render(); this.onChange?.(this.value); });
    // the browser's own undo (Edit menu, context menu): use ours instead
    this.ta.addEventListener('beforeinput', (e) => {
      if (e.inputType === 'historyUndo') { e.preventDefault(); this.undo(); }
      else if (e.inputType === 'historyRedo') { e.preventDefault(); this.redo(); }
    });
    this.ta.addEventListener('scroll', () => this.syncScroll());
    this.ta.addEventListener('keydown', (e) => this.key(e));
    this.ta.addEventListener('mousemove', (e) => this.hover(e));
    this.ta.addEventListener('mouseleave', () => this.onHover?.(null));
    this.gutter.addEventListener('click', (e) => {
      const d = e.target.closest('[data-line]');
      if (d) this.onToggleBreakpoint?.(Number(d.dataset.line));
    });
  }

  get value() { return this.ta.value; }
  // Replacing the text (open, example, new) is one undoable step.
  set value(v) {
    if (v === this.ta.value && this.hist.length) return;
    this.ta.value = v;
    this.ta.setSelectionRange(0, 0);
    this.record('set');
    this.render();
  }

  // ---- undo history
  get canUndo() { return this.histAt > 0; }
  get canRedo() { return this.histAt < this.hist.length - 1; }

  record(kind = 'edit', data = null) {
    const now = Date.now();
    const st = { v: this.ta.value, s: this.ta.selectionStart, e: this.ta.selectionEnd };
    if (this.hist[this.histAt]?.v === st.v) return;
    // typing and deleting runs are grouped: same kind, within a second, and a
    // word at a time (a space or newline starts a new step)
    const typing = kind === 'insertText' || kind === 'deleteContentBackward' || kind === 'deleteContentForward';
    const merge = typing && kind === this.lastKind && now - this.lastTime < 1000 && !(data && /\s/.test(data)) && this.histAt > 0;
    this.hist.length = this.histAt + 1; // drop the redo steps
    if (merge) this.hist[this.histAt] = st;
    else {
      this.hist.push(st);
      if (this.hist.length > 500) this.hist.shift();
      this.histAt = this.hist.length - 1;
    }
    this.lastKind = typing ? kind : null;
    this.lastTime = now;
    this.onHistory?.();
  }
  restore(i) {
    if (i < 0 || i >= this.hist.length) return;
    this.histAt = i;
    const st = this.hist[i];
    this.ta.value = st.v;
    this.ta.setSelectionRange(st.s, st.e);
    this.lastKind = null;
    this.render();
    this.onChange?.(this.value);
    this.onHistory?.();
  }
  undo() { this.restore(this.histAt - 1); this.ta.focus(); }
  redo() { this.restore(this.histAt + 1); this.ta.focus(); }

  setDiagnostics(list) {
    this.diags = new Map();
    for (const d of list) {
      const prev = this.diags.get(d.line);
      if (!prev || (prev.severity === 'warning' && d.severity === 'error')) this.diags.set(d.line, d);
    }
    this.render();
  }
  setBreakpoints(set) { this.breakpoints = set; this.renderGutter(); }
  setExecLine(line) {
    this.execLine = line;
    this.render();
    if (line) this.revealLine(line);
  }

  render() {
    const lines = highlight(this.ta.value);
    this.lineCount = lines.length;
    this.pre.innerHTML = lines.map((h, i) => {
      const n = i + 1;
      const d = this.diags.get(n);
      const cls = ['l'];
      if (d) cls.push(d.severity === 'error' ? 'l-err' : 'l-warn');
      if (this.execLine === n) cls.push('l-exec');
      return `<div class="${cls.join(' ')}">${h || ' '}</div>`;
    }).join('');
    this.renderGutter();
    this.syncScroll();
  }

  renderGutter() {
    let h = '';
    for (let n = 1; n <= (this.lineCount ?? 1); n++) {
      const d = this.diags.get(n);
      const cls = ['g'];
      if (this.breakpoints.has(n)) cls.push('g-bp');
      if (d) cls.push(d.severity === 'error' ? 'g-err' : 'g-warn');
      if (this.execLine === n) cls.push('g-exec');
      const title = d ? ` title="${esc(d.msg)}"` : ' title="click to toggle a breakpoint"';
      h += `<div class="${cls.join(' ')}" data-line="${n}"${title}>${n}</div>`;
    }
    h += '<div class="g-pad"></div>';
    this.gutter.innerHTML = h;
    this.syncScroll();
  }

  syncScroll() {
    this.pre.style.transform = `translate(${-this.ta.scrollLeft}px, ${-this.ta.scrollTop}px)`;
    this.gutter.scrollTop = this.ta.scrollTop;
  }

  metrics() {
    const cs = getComputedStyle(this.ta);
    if (!this._cw) {
      const s = document.createElement('span');
      s.style.font = cs.font;
      s.style.visibility = 'hidden';
      s.style.position = 'absolute';
      s.textContent = 'x'.repeat(100);
      document.body.appendChild(s);
      this._cw = s.getBoundingClientRect().width / 100;
      s.remove();
    }
    return { lh: parseFloat(cs.lineHeight), padT: parseFloat(cs.paddingTop), padL: parseFloat(cs.paddingLeft), cw: this._cw };
  }

  revealLine(line) {
    const { lh, padT } = this.metrics();
    const y = padT + (line - 1) * lh;
    const h = this.ta.clientHeight;
    if (y < this.ta.scrollTop || y + lh > this.ta.scrollTop + h) this.ta.scrollTop = Math.max(0, y - h / 3);
    this.syncScroll();
  }

  goTo(line, col = 1) {
    const lines = this.ta.value.split('\n');
    let pos = 0;
    for (let i = 0; i < line - 1 && i < lines.length; i++) pos += lines[i].length + 1;
    pos += Math.max(0, col - 1);
    this.ta.focus();
    this.ta.setSelectionRange(pos, pos);
    this.revealLine(line);
  }

  hover(e) {
    if (!this.onHover) return;
    const r = this.ta.getBoundingClientRect();
    const { lh, padT, padL, cw } = this.metrics();
    const line = Math.floor((e.clientY - r.top + this.ta.scrollTop - padT) / lh);
    const col = Math.floor((e.clientX - r.left + this.ta.scrollLeft - padL) / cw);
    const text = this.ta.value.split('\n')[line];
    if (text === undefined || col < 0 || col >= text.length || !/\w/.test(text[col])) { this.onHover(null); return; }
    let a = col, b = col;
    while (a > 0 && /\w/.test(text[a - 1])) a--;
    while (b < text.length && /\w/.test(text[b])) b++;
    this.onHover({ word: text.slice(a, b), x: e.clientX, y: e.clientY });
  }

  key(e) {
    const ta = this.ta;
    const { selectionStart: s, selectionEnd: en, value: v } = ta;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault();
      if (e.shiftKey) this.redo(); else this.undo();
    } else if (mod && !e.altKey && (e.key === 'y' || e.key === 'Y')) {
      e.preventDefault();
      this.redo();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const ls = v.lastIndexOf('\n', s - 1) + 1;
      if (s !== en || e.shiftKey) {
        // indent / outdent the selected lines
        const le = v.indexOf('\n', en - 1) === -1 ? v.length : v.indexOf('\n', Math.max(en - 1, ls));
        const block = v.slice(ls, le).split('\n');
        const nb = block.map((l) => (e.shiftKey ? l.replace(/^ {1,2}/, '') : '  ' + l)).join('\n');
        ta.setRangeText(nb, ls, le, 'select');
      } else ta.setRangeText('  ', s, en, 'end');
      this.record(s !== en || e.shiftKey ? 'indent' : 'insertText', ' ');
      this.render();
      this.onChange?.(this.value);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const ls = v.lastIndexOf('\n', s - 1) + 1;
      const line = v.slice(ls, s);
      let ind = /^\s*/.exec(line)[0];
      if (/^\s*(loop|init|else)\s*(\/\/.*)?$/.test(line) || /\bthen\s*(\/\/.*)?$/.test(line)) ind += '  ';
      ta.setRangeText('\n' + ind, s, en, 'end');
      this.record('insertText', '\n');
      this.render();
      this.onChange?.(this.value);
    }
  }
}
