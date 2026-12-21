// TinyScan IDE: wires the editor, compiler, simulator and device link together.

import { compile, BUILTINS } from './compiler.js';
import { BOARDS, ALIAS_LABELS, boardByName, matchBoard } from './boards.js';
import { VM } from './vm.js';
import { IO, IO_NAMES, ERR, STATE_NAMES } from './opcodes.js';
import { Editor } from './editor.js';
import { disassemble } from './disasm.js';
import { SerialDevice, serialSupported, findPort } from './serial.js';

const $ = (s) => document.querySelector(s);
const STORE_KEY = 'tinyscan.source';
const BP_KEY = 'tinyscan.breakpoints';
const MAX_SOURCE_BYTES = 1 << 20;   // a source over 1 MB is not a TinyScan program

// Saved breakpoints come from localStorage, which anything on this origin can
// write: accept only an array of small line numbers.
function loadBreakpoints() {
  try {
    const v = JSON.parse(localStorage.getItem(BP_KEY) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((n) => Number.isInteger(n) && n > 0 && n < 1e6) : []);
  } catch { return new Set(); }
}

const S = {
  build: null,            // last successful compile
  diags: [],
  board: BOARDS[0],
  target: 'sim',
  vm: null,
  vmImage: null,
  pending: false,         // source changed while running
  running: false,
  paused: false,          // stopped mid-cycle at a breakpoint / step
  simMs: 0,
  speed: 1,
  breakpoints: loadBreakpoints(),
  inputs: { di: new Int32Array(256), ai: new Int32Array(256) },
  outputs: { do: new Int32Array(256), ao: new Int32Array(256) },
  plot: new Set(),
  history: [],            // [{t, vals: Int32Array}]
  prevVals: null,
  dev: null, link: null, devInfo: null, devStatus: null, devVars: null, devSynced: false, devForces: new Map(),
};

// ------------------------------------------------------------------ editor + compile
const editor = new Editor($('#editor'), {
  onChange: (v) => { localStorage.setItem(STORE_KEY, v); scheduleCompile(); },
  onToggleBreakpoint: (line) => {
    if (S.breakpoints.has(line)) S.breakpoints.delete(line); else S.breakpoints.add(line);
    localStorage.setItem(BP_KEY, JSON.stringify([...S.breakpoints]));
    editor.setBreakpoints(S.breakpoints);
  },
  onHover: (h) => showHover(h),
});
editor.setBreakpoints(S.breakpoints);

let compileTimer = 0;
function scheduleCompile() {
  clearTimeout(compileTimer);
  compileTimer = setTimeout(doCompile, 200);
}

function doCompile() {
  const r = compile(editor.value, S.board);
  S.diags = [...r.errors, ...r.warnings].sort((a, b) => a.line - b.line);
  editor.setDiagnostics(S.diags);
  renderProblems(r);
  if (r.ok) {
    const changed = !S.build || !sameBytes(S.build.image, r.image) || symbolsKey(S.build) !== symbolsKey(r);
    S.build = r;
    S.bpPcs = null;
    $('#bytecode').textContent = disassemble(r.image, r.symbols, r.lineMap);
    const st = r.stats;
    $('#stBuild').textContent = `${st.imageBytes} B image · ${st.ramBytes} B RAM · ${st.vars} slots · cycle ${r.cycleMs} ms`;
    if (changed) {
      if (S.target === 'sim') {
        if (S.running || S.paused) S.pending = true;
        else loadSim();
      } else S.devSynced = false;
      buildPanels();
    }
  } else {
    $('#stBuild').textContent = 'build failed';
  }
  updateButtons();
  renderAll();
}

const sameBytes = (a, b) => a && b && a.length === b.length && a.every((x, i) => x === b[i]);
const symbolsKey = (r) => r.symbols.map((s) => `${s.name}:${s.slot}`).join(',');

function renderProblems(r) {
  const ul = $('#problems');
  ul.innerHTML = '';
  const nErr = r.errors.length, nWarn = r.warnings.length;
  const badge = $('#probCount');
  badge.textContent = nErr || nWarn || '';
  badge.className = 'badge' + (!nErr && nWarn ? ' warn' : '');
  if (!S.diags.length) {
    ul.innerHTML = `<li class="okmsg">Compiled OK: ${r.stats.imageBytes} bytes, ${r.stats.vars} variable slots, stack depth ${r.stats.stack}.</li>`;
    return;
  }
  for (const d of S.diags) {
    const li = document.createElement('li');
    li.className = d.severity === 'error' ? 'e' : 'w';
    li.textContent = `line ${d.line}:${d.col}  ${d.msg}`;
    li.onclick = () => editor.goTo(d.line, d.col);
    ul.appendChild(li);
  }
}

// ------------------------------------------------------------------ simulator
const simIO = {
  read: (k, c) => (k === IO.DI ? S.inputs.di[c] : S.inputs.ai[c]),
  write: (k, c, v) => { if (k === IO.DO) S.outputs.do[c] = v; else S.outputs.ao[c] = v; },
};

function loadSim() {
  S.pending = false;
  S.paused = false;
  editor.setExecLine(null);
  if (!S.build) { S.vm = null; return; }
  const keep = S.vm ? new Map(S.vm.forces) : new Map();
  S.vm = new VM(S.build.image, simIO);
  for (const [slot, v] of keep) if (slot < S.vm.vars.length) S.vm.force(slot, v);
  S.vmImage = S.build.image;
  S.simMs = 0;
  S.history = [];
  S.outputs.do.fill(0);
  S.outputs.ao.fill(0);
  S.vm.reset();
  if (S.vm.fault) log(`simulator fault in init: ${ERR[S.vm.fault]}`);
  S.prevVals = Int32Array.from(S.vm.vars);
}

// pc -> line for the loop section (statement starts)
function stmtPcs() {
  if (!S.bpPcs) {
    S.bpPcs = new Map();
    for (const m of S.build.lineMap) if (m.sec === 'loop') S.bpPcs.set(m.pc, m.line);
  }
  return S.bpPcs;
}

// Run the VM until the end of the cycle, a breakpoint (mode 'bp') or the next statement (mode 'line').
// Returns 'done', 'break' or 'fault'.
function advance(mode) {
  const vm = S.vm;
  const pcs = stmtPcs();
  let first = true;
  if (!vm.active) {
    if (!vm.begin('loop', vm.cycleMs)) return 'fault';
    S.simMs += vm.cycleMs;
  }
  for (;;) {
    const pc = vm.active.pc;
    const line = pcs.get(pc);
    if (line !== undefined && !(first && S.paused)) {
      if (mode === 'line' || (mode === 'bp' && S.breakpoints.has(line))) {
        S.paused = true;
        editor.setExecLine(line);
        return 'break';
      }
    }
    first = false;
    const r = vm.step();
    if (r === 'done') { S.paused = false; editor.setExecLine(null); sample(); return 'done'; }
    if (r === 'fault') { S.paused = false; editor.setExecLine(null); return 'fault'; }
  }
}

function sample() {
  const vals = Int32Array.from(S.vm.vars);
  S.history.push({ t: S.simMs, vals });
  if (S.history.length > 2000) S.history.splice(0, S.history.length - 2000);
}

let raf = 0, lastFrame = 0, simAcc = 0;
function simStart() {
  if (!S.vm) return;
  if (S.pending) loadSim();
  if (S.vm.fault) loadSim();
  S.running = true;
  lastFrame = performance.now();
  simAcc = 0;
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(simFrame);
  updateButtons();
}
function simStop() {
  S.running = false;
  cancelAnimationFrame(raf);
  updateButtons();
  renderAll();
}
function simFrame(now) {
  if (!S.running) return;
  const dt = Math.min(now - lastFrame, 250);
  lastFrame = now;
  simAcc += dt * S.speed;
  const cyc = S.vm.cycleMs;
  let n = 0;
  while (simAcc >= cyc && n < 20000) {
    simAcc -= cyc;
    n++;
    const r = advance('bp');
    if (r === 'break') { log(`breakpoint at line ${editor.execLine} (cycle ${S.vm.cycles + 1})`); simStop(); return; }
    if (r === 'fault') { log(`runtime fault at pc ${S.vm.faultPc}: ${ERR[S.vm.fault]}`); simStop(); return; }
  }
  renderAll();
  raf = requestAnimationFrame(simFrame);
}

// ------------------------------------------------------------------ device
async function devConnect(port = null) {
  if (S.dev) { await S.dev.disconnect(); devGone(); return; }
  if (!serialSupported()) { alert('Web Serial is not available. Use Chrome or Edge, from https:// or http://localhost.'); return; }
  try {
    S.dev = new SerialDevice();
    S.dev.onDisconnect = () => devGone();
    S.link = await S.dev.connect(115200, port);
    // Boards that reset when the port opens (ESP32, Uno) need a moment to boot.
    for (let attempt = 1; ; attempt++) {
      try { S.devInfo = await S.link.info(); break; } catch (e) {
        if (attempt >= 4) throw e;
        log(`no answer yet, retrying (${attempt})…`);
      }
    }
    const i = S.devInfo;
    log(`connected: protocol ${i.proto}, max program ${i.progMax} B, ${i.varsMax} vars, stack ${i.stackMax}, IO DI${i.ch[0]} DO${i.ch[1]} AI${i.ch[2]} AO${i.ch[3]}, state ${STATE_NAMES[i.state]}${i.protected ? `, write-protected (${i.locked ? 'locked: changes refused' : 'unlocked now'})` : ''}`);
    // A known board with the same slot counts keeps its named slots (BOOT, LED_R …).
    let devBoard = matchBoard(i.ch, S.board);
    if (devBoard) log(`board profile: ${devBoard.name}`);
    else {
      devBoard = { name: 'Connected device', DI: i.ch[0], DO: i.ch[1], AI: i.ch[2], AO: i.ch[3] };
      const k = BOARDS.findIndex((b) => b.name === devBoard.name);
      if (k >= 0) BOARDS[k] = devBoard; else BOARDS.push(devBoard);
    }
    fillBoards(BOARDS.indexOf(devBoard));
    S.board = devBoard;
    S.devSynced = false;
    setTarget('dev');
    doCompile();
    devPoll();
  } catch (e) {
    log(`connect failed: ${e.message}`);
    await S.dev?.disconnect();
    devGone();
  }
}

// ------------------------------------------------------------------ firmware flashing
const exampleBoards = {};  // example name -> board profile it is written for
let flasher = null;   // the esptool-js bundle is large: load it only when needed
let manifest = null;
let flashing = false;

async function flashOpen() {
  const dlg = $('#flashDlg');
  if (!dlg.open) dlg.showModal();
  if (!serialSupported()) { flashStep('Web Serial is not available. Use Chrome or Edge, from https:// or http://localhost.', 'bad'); $('#flashGo').disabled = true; return; }
  try {
    flasher ??= await import('./flasher.js');
    manifest ??= await flasher.loadManifest();
    const v = manifest.baseCommit ? ` · firmware built from commit ${manifest.baseCommit}${manifest.built ? ` on ${manifest.built.slice(0, 10)}` : ''}` : '';
    $('#flashChips').textContent = `Supported chips: ${flasher.supportedChips(manifest).join(', ')}${v}`;
  } catch (e) {
    $('#flashChips').textContent = `No firmware available: ${e.message}`;
    $('#flashGo').disabled = true;
  }
}

function flashStep(text, cls) {
  $('#flashStep').textContent = text;
  if (cls) $('#flashBar').className = cls;
}

function flashLog(text) {
  const el = $('#flashLog');
  el.textContent += text.endsWith('\n') ? text : text + '\n';
  el.scrollTop = el.scrollHeight;
}

async function flashGo() {
  if (flashing || !manifest) return;
  let port;
  try { port = await navigator.serial.requestPort(); } catch { return; } // user cancelled the picker
  flashing = true;
  $('#flashGo').disabled = true; $('#flashClose').disabled = true;
  $('#flashLog').textContent = '';
  $('#flashBar').style.width = '0';
  flashStep('Starting…', '');
  // The port can't be shared: drop the debug link while flashing.
  const wasConnected = !!S.dev;
  if (S.dev) { await S.dev.disconnect(); devGone(); }
  try {
    const r = await flasher.flashFirmware(port, manifest, {
      log: flashLog,
      eraseAll: $('#flashErase').checked,
      onProgress: (f, label) => { $('#flashBar').style.width = `${Math.round(f * 100)}%`; if (label) flashStep(label); },
    });
    flashStep(`Done: TinyScan firmware installed on the ${r.chip}. Reconnecting…`, 'ok');
    log(`firmware flashed (${r.chip}: ${r.description})`);
    // The board restarts; a native-USB board re-enumerates and gets a new port object.
    await new Promise((res) => setTimeout(res, 1500));
    const again = await findPort(port);
    if (again) {
      await devConnect(again);
      flashStep(S.dev ? `Done: TinyScan firmware installed on the ${r.chip}, and the IDE is connected.` : `Done. Click Connect to talk to the board.`, 'ok');
    } else {
      flashStep(`Done: TinyScan firmware installed on the ${r.chip}. Click Connect and pick the board's port.`, 'ok');
    }
  } catch (e) {
    flashLog(`error: ${e.message ?? e}`);
    flashStep(`Flashing failed: ${e.message ?? e}. Put the board in download mode (hold BOOT, tap RESET, release BOOT) and try again.`, 'bad');
    if (wasConnected) log('the device link was closed for flashing; click Connect to reconnect');
  } finally {
    flashing = false;
    $('#flashGo').disabled = false; $('#flashClose').disabled = false;
  }
}

function devGone() {
  if (!S.dev) return;
  S.dev = null; S.link = null; S.devInfo = null; S.devStatus = null; S.devVars = null; S.devSynced = false;
  log('device disconnected');
  updateButtons();
  renderAll();
}

async function devUpload() {
  if (!S.link || !S.build) return;
  const st = S.build.stats, i = S.devInfo;
  if (st.imageBytes > i.progMax) return log(`program is ${st.imageBytes} B, device accepts ${i.progMax} B`);
  if (st.vars > i.varsMax) return log(`program needs ${st.vars} variable slots, device has ${i.varsMax}`);
  if (st.stack > i.stackMax) return log(`program needs stack ${st.stack}, device has ${i.stackMax}`);
  try {
    log(`uploading ${st.imageBytes} bytes…`);
    await S.link.upload(S.build.image, { run: true });
    S.devSynced = true;
    S.devForces.clear();
    log('upload OK, verified by the device, running');
  } catch (e) {
    log(`upload failed: ${e.message}`);
  }
  updateButtons();
}

let pollTimer = 0;
async function devPoll() {
  clearTimeout(pollTimer);
  if (!S.link) return;
  try {
    S.devStatus = await S.link.status();
    if (S.devSynced && S.build) {
      S.devVars = Int32Array.from(await S.link.readVars(0, S.build.stats.vars));
      if (S.target === 'dev') {
        S.history.push({ t: Date.now(), vals: S.devVars });
        if (S.history.length > 2000) S.history.splice(0, S.history.length - 2000);
      }
    }
    if (S.target === 'dev') renderAll();
  } catch (e) {
    log(`poll: ${e.message}`);
  }
  pollTimer = setTimeout(devPoll, 300);
}

async function devCmd(fn, what) {
  if (!S.link) return;
  try { await fn(); } catch (e) { log(`${what}: ${e.message}`); }
}

// ------------------------------------------------------------------ actions
function setTarget(t) {
  S.target = t;
  document.body.classList.toggle('dev', t === 'dev');
  $('#tgtSim').classList.toggle('on', t === 'sim');
  $('#tgtDev').classList.toggle('on', t === 'dev');
  $('#tgtSim').setAttribute('aria-checked', t === 'sim');
  $('#tgtDev').setAttribute('aria-checked', t === 'dev');
  if (t === 'dev' && S.running) simStop();
  updateButtons();
  buildPanels();
  renderAll();
}

const act = {
  run: () => (S.target === 'sim' ? simStart() : devCmd(() => S.link.run(), 'run')),
  pause: () => (S.target === 'sim' ? simStop() : devCmd(() => S.link.stop(), 'stop')),
  stepCycle: () => {
    if (S.target === 'dev') return devCmd(() => S.link.step(), 'step');
    if (!S.vm) return;
    if (S.running) simStop();
    if (S.pending) loadSim();
    const r = advance('none');
    if (r === 'fault') log(`runtime fault: ${ERR[S.vm.fault]}`);
    renderAll();
  },
  stepLine: () => {
    if (S.target === 'dev' || !S.vm) return;
    if (S.running) simStop();
    if (S.pending) loadSim();
    const r = advance('line');
    if (r === 'fault') log(`runtime fault: ${ERR[S.vm.fault]}`);
    renderAll();
  },
  reset: () => {
    if (S.target === 'dev') return devCmd(() => S.link.reset(), 'reset');
    const was = S.running;
    simStop();
    loadSim();
    if (was) simStart();
    renderAll();
  },
};

function updateButtons() {
  const sim = S.target === 'sim';
  const can = sim ? !!S.vm : !!S.link;
  const devRunning = S.devStatus?.state === 2;
  $('#btnRun').disabled = !can || (sim ? S.running : devRunning);
  $('#btnPause').disabled = !can || (sim ? !S.running : !devRunning);
  $('#btnStepCycle').disabled = !can || (!sim && devRunning);
  $('#btnStepLine').disabled = !sim || !S.vm;
  $('#btnReset').disabled = !can;
  $('#speed').disabled = !sim;
  $('#btnConnect').textContent = S.dev ? 'Disconnect' : 'Connect';
  $('#btnUpload').disabled = !S.link || !S.build;
}

// ------------------------------------------------------------------ panels
function currentVals() {
  if (S.target === 'dev') return S.devSynced ? S.devVars : null;
  return S.vm ? S.vm.vars : null;
}
function isForced(slot) {
  return S.target === 'dev' ? S.devForces.has(slot) : !!S.vm?.forces.has(slot);
}
function fmt(sym, v) {
  if (v === undefined || v === null) return '–';
  return sym.type === 'bool' ? (v ? 'true' : 'false') : String(v);
}

async function setForce(sym, on, value) {
  const v = sym.type === 'bool' ? (value ? 1 : 0) : value | 0;
  if (S.target === 'dev') {
    if (on) { await devCmd(() => S.link.force(sym.slot, v), 'force'); S.devForces.set(sym.slot, v); }
    else { await devCmd(() => S.link.unforce(sym.slot), 'unforce'); S.devForces.delete(sym.slot); }
  } else if (S.vm) {
    if (on) S.vm.force(sym.slot, v); else S.vm.unforce(sym.slot);
    if (on) S.vm.vars[sym.slot] = v;
  }
  renderAll();
}

async function writeVar(sym, v) {
  v = sym.type === 'bool' ? (v ? 1 : 0) : v | 0;
  if (S.target === 'dev') await devCmd(() => S.link.setVar(sym.slot, v), 'write');
  else if (S.vm) S.vm.vars[sym.slot] = v;
  renderAll();
}

function parseVal(sym, text) {
  const t = text.trim().toLowerCase();
  if (sym.type === 'bool') return t === 'true' || t === '1' || t === 'on' ? 1 : 0;
  const n = Number(t);
  return Number.isFinite(n) ? n | 0 : null;
}

function buildPanels() {
  buildIO();
  buildWatch();
}

function buildIO() {
  const box = $('#io');
  box.innerHTML = '';
  $('#ioTarget').textContent = S.target === 'sim' ? '· simulator' : '· device (live)';
  const syms = S.build?.symbols.filter((s) => s.io !== undefined) ?? [];
  if (!syms.length) { box.innerHTML = '<div class="empty">No inputs or outputs declared.</div>'; return; }
  for (const s of syms) {
    const el = document.createElement('div');
    el.className = 'io';
    el.dataset.slot = s.slot;
    const slot = s.alias ? `${s.alias} · ${s.slotName}` : s.slotName;
    el.innerHTML = `<div class="nm"><span>${s.name}</span><span title="${ALIAS_LABELS[s.alias] ?? ''}">${slot}</span></div><div class="row"></div>`;
    const row = el.querySelector('.row');
    const sim = S.target === 'sim';
    if (s.io === IO.DI) {
      const sw = document.createElement('button');
      sw.className = 'sw';
      sw.title = sim ? 'click to toggle' : 'device input (force it in the watch list)';
      sw.disabled = !sim;
      sw.onclick = () => { S.inputs.di[s.chan] ^= 1; renderAll(); };
      const push = document.createElement('button');
      push.textContent = 'push';
      push.title = 'momentary: on while held';
      push.disabled = !sim;
      push.onpointerdown = () => { S.inputs.di[s.chan] = 1; renderAll(); };
      push.onpointerup = push.onpointerleave = () => { if (S.inputs.di[s.chan]) { S.inputs.di[s.chan] = 0; renderAll(); } };
      row.append(sw, push);
    } else if (s.io === IO.AI) {
      const r = document.createElement('input');
      r.type = 'range'; r.min = 0; r.max = 4095; r.disabled = !sim;
      const n = document.createElement('input');
      n.type = 'number'; n.disabled = !sim;
      r.oninput = () => { S.inputs.ai[s.chan] = Number(r.value); renderAll(); };
      n.onchange = () => { S.inputs.ai[s.chan] = Number(n.value) | 0; renderAll(); };
      row.append(r, n);
    } else if (s.io === IO.DO) {
      row.innerHTML = '<div class="led"></div><span class="val"></span>';
    } else {
      row.innerHTML = '<div class="barv"><div></div></div><span class="val"></span>';
    }
    box.appendChild(el);
  }
  // The on-board RGB LED, mixed from whichever of LED_R/G/B the program uses.
  if (syms.some((s) => /^LED_[RGB]$/.test(s.alias ?? ''))) {
    const el = document.createElement('div');
    el.className = 'io rgb';
    el.innerHTML = '<div class="nm"><span>RGB LED</span><span>on board</span></div><div class="row"><div class="swatch"></div><span class="val"></span></div>';
    box.appendChild(el);
  }
}

function buildWatch() {
  const tb = $('#watch tbody');
  tb.innerHTML = '';
  for (const s of S.build?.symbols ?? []) {
    if (s.kind === 'timer' || s.kind === 'const') continue;
    const tr = document.createElement('tr');
    tr.dataset.slot = s.slot;
    tr.innerHTML = `<td title="slot ${s.slot}">${s.name}</td><td class="k">${s.kind === 'var' ? '' : s.kind} ${s.type}</td><td class="v" title="click to change"></td>` +
      '<td><input type="checkbox" class="fc" title="force"> <input type="text" class="fv" placeholder="value"></td><td><input type="checkbox" class="pl"></td>';
    const vcell = tr.querySelector('.v');
    vcell.onclick = () => {
      if (s.kind === 'input' && S.target === 'sim') return; // inputs come from the IO panel
      const vals = currentVals();
      const cur = vals ? fmt(s, vals[s.slot]) : '';
      const nv = prompt(`New value for ${s.name} (${s.type})`, cur);
      if (nv === null) return;
      const v = parseVal(s, nv);
      if (v !== null) writeVar(s, v);
    };
    const fc = tr.querySelector('.fc'), fv = tr.querySelector('.fv');
    fc.onchange = () => {
      const vals = currentVals();
      const txt = fv.value || (vals ? fmt(s, vals[s.slot]) : '0');
      fv.value = txt;
      const v = parseVal(s, txt);
      setForce(s, fc.checked, v ?? 0);
    };
    fv.onchange = () => { if (fc.checked) setForce(s, true, parseVal(s, fv.value) ?? 0); };
    const pl = tr.querySelector('.pl');
    pl.checked = S.plot.has(s.name);
    pl.onchange = () => { if (pl.checked) S.plot.add(s.name); else S.plot.delete(s.name); drawTrace(); };
    tb.appendChild(tr);
  }
}

function renderAll() {
  const vals = currentVals();
  const syms = S.build?.symbols ?? [];
  // IO panel
  for (const el of document.querySelectorAll('#io .io')) {
    const s = syms.find((x) => x.slot === Number(el.dataset.slot));
    if (!s) continue;
    const sim = S.target === 'sim';
    let v;
    if (sim) v = s.io === IO.DI ? S.inputs.di[s.chan] : s.io === IO.AI ? S.inputs.ai[s.chan] : s.io === IO.DO ? S.outputs.do[s.chan] : S.outputs.ao[s.chan];
    else v = vals?.[s.slot];
    el.classList.toggle('forced', isForced(s.slot));
    if (s.io === IO.DI) el.querySelector('.sw').classList.toggle('on', !!v);
    else if (s.io === IO.AI) {
      const [r, n] = el.querySelectorAll('input');
      if (document.activeElement !== r) r.value = v ?? 0;
      if (document.activeElement !== n) n.value = v ?? 0;
    } else if (s.io === IO.DO) {
      el.querySelector('.led').classList.toggle('on', !!v);
      el.querySelector('.val').textContent = v === undefined ? '–' : v ? 'ON' : 'off';
    } else {
      el.querySelector('.barv div').style.width = `${Math.max(0, Math.min(100, ((v ?? 0) / 1000) * 100))}%`;
      el.querySelector('.val').textContent = v ?? '–';
    }
  }
  const rgb = document.querySelector('#io .rgb');
  if (rgb) {
    const c = ['LED_R', 'LED_G', 'LED_B'].map((a) => {
      const s = syms.find((x) => x.alias === a);
      if (!s) return 0;
      const v = S.target === 'sim' ? S.outputs.ao[s.chan] : vals?.[s.slot] ?? 0;
      return Math.round(Math.max(0, Math.min(1000, v)) * 255 / 1000);
    });
    const sw = rgb.querySelector('.swatch');
    sw.style.background = `rgb(${c.join(',')})`;
    sw.style.boxShadow = c.some((x) => x) ? `0 0 12px rgb(${c.join(',')})` : 'none';
    rgb.querySelector('.val').textContent = c.some((x) => x) ? `#${c.map((x) => x.toString(16).padStart(2, '0')).join('')}` : 'off';
  }
  // watch
  for (const tr of document.querySelectorAll('#watch tbody tr')) {
    const slot = Number(tr.dataset.slot);
    const s = syms.find((x) => x.slot === slot);
    if (!s) continue; // the build failed (e.g. after a board change): keep the old row
    const cell = tr.querySelector('.v');
    const v = vals?.[slot];
    cell.textContent = vals ? fmt(s, v) : '–';
    cell.classList.toggle('changed', !!(S.prevVals && vals && S.prevVals[slot] !== v));
    tr.classList.toggle('forced', isForced(slot));
    tr.querySelector('.fc').checked = isForced(slot);
  }
  if (vals) S.prevVals = Int32Array.from(vals);
  // status
  const pill = $('#stState');
  if (S.target === 'sim') {
    const state = !S.vm ? 'no program' : S.vm.fault ? 'fault' : S.paused ? 'paused' : S.running ? 'running' : 'stopped';
    pill.textContent = state + (S.pending ? ' · edited, reset to reload' : '');
    pill.className = 'pill ' + (state === 'fault' ? 'fault' : state === 'paused' ? 'paused' : state === 'running' ? 'running' : '');
    $('#stCycle').textContent = S.vm ? `cycle ${S.vm.cycles}` : '';
    $('#stTime').textContent = S.vm ? `t = ${(S.simMs / 1000).toFixed(2)} s` : '';
  } else {
    const ds = S.devStatus;
    const state = !S.link ? 'not connected' : ds ? STATE_NAMES[ds.state] : '…';
    pill.textContent = 'device ' + state + (S.link && !S.devSynced ? ' · upload to watch' : '');
    pill.className = 'pill ' + (ds?.state === 3 ? 'fault' : ds?.state === 2 ? 'running' : '');
    $('#stCycle').textContent = ds ? `cycle ${ds.cycles}` : '';
    $('#stTime').textContent = ds ? `scan ${ds.lastUs} µs (max ${ds.maxUs} µs)` : '';
  }
  $('#stDevice').textContent = S.devInfo ? `device: ${S.devInfo.progMax} B program, ${S.devInfo.varsMax} vars` : serialSupported() ? 'no device' : 'Web Serial not available in this browser';
  updateButtons();
  if (!$('#tab-trace').hidden) drawTrace();
}

// ------------------------------------------------------------------ trace
function drawTrace() {
  const cv = $('#trace');
  const dpr = devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  cv.width = w * dpr; cv.height = h * dpr;
  const g = cv.getContext('2d');
  g.scale(dpr, dpr);
  g.clearRect(0, 0, w, h);
  const syms = (S.build?.symbols ?? []).filter((s) => S.plot.has(s.name));
  g.font = '11px ui-monospace, monospace';
  if (!syms.length || !S.history.length) {
    g.fillStyle = '#8a93a3';
    g.fillText('Tick 📈 next to variables in the Watch list, then run (device values are sampled every 300 ms).', 10, 20);
    return;
  }
  const hist = S.history.slice(-Math.floor(w - 90));
  const lane = Math.min(60, (h - 10) / syms.length);
  const colors = ['#4fb3ff', '#5fd38d', '#f2c14e', '#ff6b6b', '#c792ea', '#89ddff', '#f78c6c'];
  syms.forEach((s, i) => {
    const y0 = 5 + i * lane, y1 = y0 + lane - 8;
    g.fillStyle = '#8a93a3';
    g.fillText(s.name, 6, y0 + lane / 2);
    g.strokeStyle = colors[i % colors.length];
    g.lineWidth = 1.5;
    let lo = 0, hi = 1;
    if (s.type === 'int') {
      lo = Infinity; hi = -Infinity;
      for (const p of hist) { const v = p.vals[s.slot]; if (v < lo) lo = v; if (v > hi) hi = v; }
      if (lo === hi) { lo -= 1; hi += 1; }
      g.fillText(String(hi), w - 60, y0 + 9);
      g.fillText(String(lo), w - 60, y1);
    }
    g.beginPath();
    hist.forEach((p, k) => {
      const x = 80 + k;
      const y = y1 - ((p.vals[s.slot] - lo) / (hi - lo)) * (y1 - y0);
      if (k === 0) g.moveTo(x, y);
      else if (s.type === 'bool') { g.lineTo(x, g._lastY ?? y); g.lineTo(x, y); }
      else g.lineTo(x, y);
      g._lastY = y;
    });
    g.stroke();
  });
}

// ------------------------------------------------------------------ hover values
function showHover(h) {
  const tip = $('#hoverTip');
  if (!h || !S.build) { tip.hidden = true; return; }
  const s = S.build.symbols.find((x) => x.name === h.word);
  const bi = BUILTINS[h.word];
  let text = null;
  if (s) {
    const vals = currentVals();
    if (s.kind === 'const') text = `const ${s.name} = ${fmt(s, s.value)}`;
    else if (s.kind === 'timer') text = `timer ${s.name}: elapsed ${vals ? vals[s.slot] : '–'} ms`;
    else text = `${s.kind} ${s.name} : ${s.type}${s.slotName ? ' @ ' + s.slotName : ''} = ${vals ? fmt(s, vals[s.slot]) : '–'}`;
  } else if (bi) text = bi.doc;
  if (!text) { tip.hidden = true; return; }
  tip.textContent = text;
  tip.style.left = `${h.x + 12}px`;
  tip.style.top = `${h.y + 14}px`;
  tip.hidden = false;
}

// ------------------------------------------------------------------ misc UI
function log(msg) {
  const el = $('#log');
  const t = new Date().toLocaleTimeString();
  el.textContent += `[${t}] ${msg}\n`;
  el.parentElement.scrollTop = el.parentElement.scrollHeight;
}

function download(name, data, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const progName = () => S.build?.name || 'program';

function exportHeader() {
  const img = S.build.image;
  const id = progName().replace(/\W/g, '_');
  let s = `/* TinyScan image of '${progName()}': ${img.length} bytes, cycle ${S.build.cycleMs} ms */\n`;
  s += '#include <stdint.h>\n\n';
  for (const sym of S.build.symbols) if (sym.slot !== undefined && sym.kind !== 'timer') s += `#define TS_VAR_${id.toUpperCase()}_${sym.name.toUpperCase()} ${sym.slot}\n`;
  s += `\nstatic const uint8_t ts_image_${id}[${img.length}] = {`;
  img.forEach((b, i) => { s += (i % 16 ? ' ' : '\n  ') + '0x' + b.toString(16).padStart(2, '0') + ','; });
  s += '\n};\n';
  return s;
}

function fillBoards(sel = 0) {
  const b = $('#board');
  b.innerHTML = BOARDS.map((x, i) => `<option value="${i}">Board: ${x.name}</option>`).join('');
  b.value = String(sel);
}

const HELP = `
<h3>Program structure</h3>
<pre>program name          // optional
cycle 50ms            // scan interval (1ms … 65535ms)

input  btn  : bool @ DI0     // inputs are read from the pin at the start of each cycle
input  boot : bool @ BOOT    // named slot of the board: BOOT, LED_R/G/B (ESP32), LED (Uno)
input  temp : int  @ AI0
output led  : bool @ DO0     // outputs are written to the pin at the end of each cycle
output pwm  : int  @ AO0
var    n    = 0               // keeps its value between cycles
var    a, b : bool
const  LIMIT = 100
timer  t1, t2

init          // optional: runs once at start / reset
  n = 10
end

loop          // runs once every cycle, top to bottom
  ...
end</pre>
<h3>Statements</h3>
<pre>x = expression
if cond then … elsif cond then … else … end</pre>
There are no while/for loops on purpose: every scan cycle always finishes.
<h3>Types and values</h3>
<code>int</code> (32-bit, wraps on overflow; x / 0 = 0) and <code>bool</code>. Numbers: <code>42</code>, <code>0x2A</code>, <code>0b1010</code>, <code>1_000</code>.
Times are ints in ms: <code>250ms</code>, <code>2s</code>, <code>5m</code>, <code>1h</code>.
<h3>Operators (low → high)</h3>
<code>or</code> · <code>and</code> · <code>not</code> · <code>== != &lt; &lt;= &gt; &gt;=</code> · <code>| ^</code> · <code>&amp;</code> · <code>&lt;&lt; &gt;&gt;</code> · <code>+ -</code> · <code>* / %</code> · unary <code>- ~</code>.
Both sides of <code>and</code>/<code>or</code> are always evaluated.
<h3>Built-in functions</h3>
<table>${Object.values(BUILTINS).map((b) => `<tr><td><code>${b.doc.split(':')[0]}</code></td><td>${b.doc.split(':').slice(1).join(':') || ''}</td></tr>`).join('')}</table>
<h3>Debugging</h3>
Click a line number to set a breakpoint (simulator). <b>Step line</b> runs to the next statement, <b>Step cycle</b> runs one scan.
Hover a name to see its value. In the watch list click a value to change it, or tick <b>Force</b> to hold it.
`;

// ------------------------------------------------------------------ init
async function loadExample(name) {
  try {
    // An example made for a board's named slots switches to that board
    // (unless the current board has them, or a device is connected).
    const want = boardByName(exampleBoards[name]);
    if (want && !S.dev && !S.board.aliases?.LED_R) { S.board = want; fillBoards(BOARDS.indexOf(want)); }
    const r = await fetch(`examples/${name}.tsn`);
    if (!r.ok) throw new Error(r.statusText);
    editor.value = await r.text();
    localStorage.setItem(STORE_KEY, editor.value);
    S.breakpoints.clear();
    editor.setBreakpoints(S.breakpoints);
    S.build = null;
    if (S.running) simStop();
    doCompile();
  } catch (e) { log(`could not load example: ${e.message}`); }
}

async function init() {
  fillBoards();
  $('#help').innerHTML = HELP;
  let examples = ['blink', 'heater', 'conveyor'];
  try { examples = await (await fetch('examples/index.json')).json(); } catch { /* defaults */ }
  // Entries are names, or { name, board } for examples that need a board's named slots.
  examples = examples.map((e) => { if (typeof e === 'string') return e; exampleBoards[e.name] = e.board; return e.name; });
  $('#example').innerHTML = '<option value="">Examples…</option>' + examples.map((e) => `<option>${e}</option>`).join('');
  $('#example').onchange = (e) => { if (e.target.value) loadExample(e.target.value); e.target.value = ''; };

  $('#board').onchange = (e) => { S.board = BOARDS[Number(e.target.value)]; S.build = null; doCompile(); };
  $('#tgtSim').onclick = () => setTarget('sim');
  $('#tgtDev').onclick = () => setTarget('dev');
  $('#btnRun').onclick = act.run;
  $('#btnPause').onclick = act.pause;
  $('#btnStepCycle').onclick = act.stepCycle;
  $('#btnStepLine').onclick = act.stepLine;
  $('#btnReset').onclick = act.reset;
  $('#speed').onchange = (e) => { S.speed = Number(e.target.value); };
  $('#btnConnect').onclick = () => devConnect();
  $('#btnFlash').onclick = flashOpen;
  $('#flashGo').onclick = flashGo;
  $('#flashClose').onclick = () => $('#flashDlg').close();
  $('#flashDlg').addEventListener('cancel', (e) => { if (flashing) e.preventDefault(); });
  $('#btnUpload').onclick = devUpload;
  $('#btnClearTrace').onclick = () => { S.history = []; drawTrace(); };
  $('#btnNew').onclick = () => {
    if (!confirm('Start a new program? The current text will be replaced.')) return;
    editor.value = 'program untitled\ncycle 100ms\n\ninput  button : bool @ DI0\noutput led    : bool @ DO0\n\nloop\n  led = button\nend\n';
    localStorage.setItem(STORE_KEY, editor.value);
    doCompile();
  };
  $('#btnOpen').onclick = () => $('#fileInput').click();
  $('#fileInput').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    e.target.value = '';
    if (f.size > MAX_SOURCE_BYTES) return log(`${f.name}: ${f.size} bytes is too big for a TinyScan source (limit ${MAX_SOURCE_BYTES}).`);
    editor.value = await f.text();
    localStorage.setItem(STORE_KEY, editor.value);
    doCompile();
  };
  $('#btnSave').onclick = () => download(`${progName()}.tsn`, editor.value, 'text/plain');
  $('#btnExport').onclick = (e) => { e.stopPropagation(); $('#exportMenu').hidden = !$('#exportMenu').hidden; };
  document.addEventListener('click', () => { $('#exportMenu').hidden = true; });
  for (const b of document.querySelectorAll('[data-export]')) {
    b.onclick = () => {
      if (!S.build) return alert('Fix the build errors first.');
      if (b.dataset.export === 'tsb') download(`${progName()}.tsb`, S.build.image, 'application/octet-stream');
      else download(`${progName()}.h`, exportHeader(), 'text/x-c');
    };
  }
  for (const b of document.querySelectorAll('#bottomTabs button')) {
    b.onclick = () => {
      for (const x of document.querySelectorAll('#bottomTabs button')) x.classList.toggle('on', x === b);
      for (const x of document.querySelectorAll('.tab-body')) x.hidden = x.id !== `tab-${b.dataset.tab}`;
      if (b.dataset.tab === 'trace') drawTrace();
    };
  }
  window.addEventListener('keydown', (e) => {
    if (e.key === 'F5') { e.preventDefault(); act.run(); }
    else if (e.key === 'F6') { e.preventDefault(); act.pause(); }
    else if (e.key === 'F10') { e.preventDefault(); act.stepCycle(); }
    else if (e.key === 'F11') { e.preventDefault(); act.stepLine(); }
    else if (e.key === 'r' && (e.ctrlKey || e.metaKey) && !e.shiftKey) { e.preventDefault(); act.reset(); }
    else if (e.key === 's' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('#btnSave').click(); }
  });
  window.addEventListener('resize', () => drawTrace());

  const saved = localStorage.getItem(STORE_KEY);
  if (saved) { editor.value = saved; doCompile(); } else await loadExample('heater');
  setTarget('sim');
}

init();
