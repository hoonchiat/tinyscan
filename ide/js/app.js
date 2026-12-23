// TinyScan IDE: wires the editor, compiler, simulator and device link together.

import { compile, BUILTINS, ALL_FUNCS } from './compiler.js';
import { LIBRARY, GROUPS } from './hvac.js';
import { BOARDS, ALIAS_LABELS, boardByName, matchBoard } from './boards.js';
import { VM } from './vm.js';
import { IO, IO_NAMES, ERR, STATE_NAMES, IMAGE_VERSION, IMAGE_VERSION_MIN } from './opcodes.js';
import { T, F, fromCells, toCells, formatValue } from './num.js';
import { Editor } from './editor.js';
import { complete } from './complete.js';
import { initAI } from './aipanel.js';
import { disassemble } from './disasm.js';
import { leafRows, leafCount } from './symbols.js';
import { SerialDevice, serialSupported, findPort } from './serial.js';
import { VERSION } from './version.js';

const $ = (s) => document.querySelector(s);
const STORE_KEY = 'tinyscan.source';
const RETAIN_KEY = 'tinyscan.retain';
const BP_KEY = 'tinyscan.breakpoints';
const SPLIT_KEY = 'tinyscan.bottomHeight';
// set by js/prefs.js, which applies the saved theme and text size early
const PREFS = globalThis.TINYSCAN_PREFS ?? {};
const THEME_KEY = PREFS.THEME_KEY ?? 'tinyscan.theme';
const FONT_KEY = PREFS.FONT_KEY ?? 'tinyscan.fontScale';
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
  outputs: { do: new Int32Array(256), ao: new Int32Array(256), pwm: new Int32Array(256), pwmHz: new Int32Array(256) },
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
  complete: (text, pos) => complete(text, pos, S.board),
  onHistory: () => { $('#btnUndo').disabled = !editor.canUndo; $('#btnRedo').disabled = !editor.canRedo; },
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
    $('#bytecode').textContent = disassemble(r.image, r.symbols, r.lineMap, r.functions);
    const st = r.stats;
    const feat = featureNames(r.features);
    $('#stBuild').textContent = `${st.imageBytes} B image · ${st.ramBytes} B RAM · ${st.vars} slots · cycle ${r.cycleMs} ms${feat.length ? ' · uses ' + feat.join(', ') : ''}`;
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

// value types and math a program needs from the firmware (image header byte 13)
const featureNames = (f) => [[F.INT64, '64-bit ints'], [F.FLOAT, 'float'], [F.DOUBLE, 'double'], [F.MATH, 'math']].filter(([b]) => f & b).map(([, n]) => n);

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
  write: (k, c, v, hz) => {
    if (k === IO.DO) S.outputs.do[c] = v;
    else if (k === IO.PWM) { S.outputs.pwm[c] = v; S.outputs.pwmHz[c] = hz; }
    else S.outputs.ao[c] = v;
  },
};

// The simulator's retained variables, kept in localStorage like a device
// keeps them in flash: { "<key>": [cells…] } for the last few programs.
// Anything on this origin can write there, so the values are checked.
const simRetain = {
  all() {
    try {
      const o = JSON.parse(localStorage.getItem(RETAIN_KEY) ?? '{}');
      return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
    } catch { return {}; }
  },
  load(n, key) {
    const v = simRetain.all()[key];
    return Array.isArray(v) && v.length === n && v.every((x) => Number.isInteger(x) && x >= -(2 ** 31) && x < 2 ** 32) ? v : null;
  },
  save(cells, key) {
    const o = simRetain.all();
    delete o[key];
    o[key] = cells;
    const keys = Object.keys(o);
    for (const k of keys.slice(0, Math.max(0, keys.length - 8))) delete o[k];
    try { localStorage.setItem(RETAIN_KEY, JSON.stringify(o)); } catch { /* full: not kept */ }
  },
};

function loadSim({ cold = false } = {}) {
  S.pending = false;
  S.paused = false;
  editor.setExecLine(null);
  S.vm?.saveRetained();
  if (!S.build) { S.vm = null; return; }
  const keep = S.vm ? new Map(S.vm.forces) : new Map();
  S.vm = new VM(S.build.image, simIO, undefined, simRetain);
  for (const [slot, v] of keep) if (slot < S.vm.vars.length) S.vm.force(slot, v);
  S.vmImage = S.build.image;
  S.simMs = 0;
  S.history = [];
  S.outputs.do.fill(0);
  S.outputs.ao.fill(0);
  S.outputs.pwm.fill(0);
  S.outputs.pwmHz.fill(0);
  S.vm.reset({ cold });
  if (cold) S.vm.saveRetained();
  if (S.vm.fault) log(`simulator fault in init: ${ERR[S.vm.fault]}`);
  S.prevVals = Int32Array.from(S.vm.vars);
}

// 'section:pc' -> line for statement starts in the loop and in functions
function stmtPcs() {
  if (!S.bpPcs) {
    S.bpPcs = new Map();
    for (const m of S.build.lineMap) if (m.sec !== 'init') S.bpPcs.set(`${m.sec}:${m.pc}`, m.line);
  }
  return S.bpPcs;
}
// the function the paused VM is in, or null
// A function's parameters and locals share memory with other functions'
// (the compiler overlaps frames of functions that never run at once): their
// values mean something only while it, or a function it called, is running.
function liveFns() {
  const a = S.paused ? S.vm?.active : null;
  if (!a || !S.build) return new Set();
  return new Set([a.sec, ...a.frames.map((f) => f.sec)].filter((x) => x?.startsWith('f')).map((x) => S.build.functions[Number(x.slice(1))]?.name));
}
const isLive = (s, fns = liveFns()) => !s.fn || s.kind === 'timer' || fns.has(s.fn);

function pausedIn() {
  const sec = S.paused ? S.vm?.active?.sec : null;
  return sec?.startsWith('f') ? S.build.functions[Number(sec.slice(1))]?.name ?? null : null;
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
    const line = pcs.get(`${vm.active.sec}:${vm.active.pc}`);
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
  S.vm?.saveRetained();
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
    if (r === 'break') { const fn = pausedIn(); log(`breakpoint at line ${editor.execLine}${fn ? ` in ${fn}()` : ''} (cycle ${S.vm.cycles + 1})`); simStop(); return; }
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
    log(`connected: protocol ${i.proto}, max program ${i.progMax} B, ${i.varsMax} vars, stack ${i.stackMax}, IO DI${i.ch[0]} DO${i.ch[1]} AI${i.ch[2]} AO${i.ch[3]} PWM${i.ch[4]}, state ${STATE_NAMES[i.state]}${i.protected ? `, write-protected (${i.locked ? 'locked: changes refused' : 'unlocked now'})` : ''}`);
    if (i.imageVersion < IMAGE_VERSION) log(`this firmware is TinyScan 1.0: it runs programs without arrays, for loops and retained variables. Install the new firmware (Flash…) for those.`);
    if (i.imageVersion < IMAGE_VERSION_MIN) log(`this firmware runs programs of version ${i.imageVersion}; this IDE makes version ${IMAGE_VERSION_MIN} and up. Install the new firmware (Flash…) to upload.`);
    else log(`firmware supports: ${['32-bit ints', ...featureNames(i.features)].join(', ')}; calls ${i.callMax} deep${i.retainMax ? `; ${i.retainMax} retained cells` : ''}`);
    // A known board with the same slot counts keeps its named slots (BOOT, LED_R …).
    let devBoard = matchBoard(i.ch, S.board);
    if (devBoard) log(`board profile: ${devBoard.name}`);
    else {
      devBoard = { name: 'Connected device', DI: i.ch[0], DO: i.ch[1], AI: i.ch[2], AO: i.ch[3], PWM: i.ch[4] };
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
  try {
    flasher ??= await import('./flasher.js');
    manifest ??= await flasher.loadManifest();
    const stm = Object.entries(manifest.targets).filter(([, t]) => t.family === 'stm32');
    const pico = Object.entries(manifest.targets).filter(([, t]) => t.family === 'uf2');
    const esp = flasher.supportedChips(manifest);
    const sel = $('#flashTarget'), was = sel.value;
    sel.replaceChildren();
    if (esp.length) sel.append(new Option(`${esp.join(' or ')} (detected automatically)`, 'esp'));
    for (const [k, t] of stm) sel.append(new Option(`${t.chip} (through its serial bootloader)`, k));
    for (const [k, t] of pico) sel.append(new Option(`${t.board}, ${t.chip} (a file for its USB drive)`, k));
    // start with the chip of the board selected in the IDE
    const want = /^GD32F303/.test(S.board.name) ? 'gd32f303' : /^STM32F103/.test(S.board.name) ? 'stm32f103'
      : /^RP2040/.test(S.board.name) ? 'rp2040' : /^RP2350/.test(S.board.name) ? 'rp2350' : /^YD-RP2040/.test(S.board.name) ? 'ydrp2040' : null;
    sel.value = was && !want ? was : (want && manifest.targets[want] ? want : sel.options[0]?.value);
    flashTargetChanged();
  } catch (e) {
    $('#flashChips').textContent = `No firmware available: ${e.message}`;
    $('#flashGo').disabled = true;
  }
}

const flashFamily = () => manifest?.targets[$('#flashTarget').value]?.family;
const flashIsStm = () => flashFamily() === 'stm32';
function flashTargetChanged() {
  const fam = flashFamily(), t = manifest.targets[$('#flashTarget').value];
  $('#flashStepsEsp').hidden = !!fam;
  $('#flashStepsStm').hidden = fam !== 'stm32';
  $('#flashStepsUf2').hidden = fam !== 'uf2';
  $('#flashBootselRow').hidden = fam !== 'uf2' || !serialSupported();
  // only the Pico's file can be saved without Web Serial (Firefox, Safari)
  const noSerial = !serialSupported() && fam !== 'uf2';
  $('#flashGo').disabled = noSerial;
  if (noSerial) flashStep('Web Serial is not available. Use Chrome or Edge, from https:// or http://localhost.', 'bad');
  else if (!flashing) flashStep('Ready.', '');
  $('#flashEraseRow').hidden = fam === 'uf2';
  $('#flashGo').textContent = fam === 'uf2' ? 'Save firmware' : 'Flash';
  if (fam === 'uf2') {
    $('#flashDrive').textContent = t.drive;
    for (const el of document.querySelectorAll('.flashDrive2')) el.textContent = t.drive;
    $('#flashFile').textContent = t.fileName;
  }
  const all = [...new Set(Object.values(manifest.targets).map((x) => x.chip))];
  const m = fam ? t : manifest;
  const v = m.baseCommit ? ` · this firmware was built from commit ${m.baseCommit}${m.built ? ` on ${m.built.slice(0, 10)}` : ''}` : '';
  $('#flashChips').textContent = `Supported chips: ${all.join(', ')}${v}`;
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

// Raspberry Pi Pico / Pico 2: check the UF2 file and save it; the person
// drags it onto the boot ROM's drive. Optionally restart a Pico that runs
// TinyScan into BOOTSEL first, and connect when it comes back.
async function flashBootsel() {
  if (flashing || !serialSupported()) return;
  const t = manifest.targets[$('#flashTarget').value];
  let port;
  try { port = await navigator.serial.requestPort(); } catch { return; } // picker cancelled
  flashing = true;
  $('#flashGo').disabled = true; $('#flashBootsel').disabled = true;
  try {
    if (S.dev) { await S.dev.disconnect(); devGone(); }
    flashStep('Restarting the board into BOOTSEL…', '');
    const uf2 = await import('./uf2.js');
    await uf2.rebootToBootsel(port);
    flashLog(`asked the board to restart into BOOTSEL: the ${t.drive} drive should appear in a few seconds`);
    flashStep(`The board is restarting into BOOTSEL. When the ${t.drive} drive appears, click Save firmware.`, '');
  } catch (e) {
    flashLog(`error: ${e.message ?? e}`);
    flashStep(`Could not restart it: ${e.message ?? e}. Put the board in BOOTSEL mode with its button instead (step 1).`, 'bad');
  } finally {
    flashing = false;
    $('#flashGo').disabled = false; $('#flashBootsel').disabled = false;
  }
}

async function flashUf2() {
  const target = $('#flashTarget').value, t = manifest.targets[target];
  const uf2 = await import('./uf2.js');
  flashing = true;
  $('#flashGo').disabled = true;
  $('#flashBar').style.width = '0';
  flashStep('Checking the firmware file…', '');
  let watch = null;
  try {
    const { data, info } = await uf2.loadUf2(manifest, target);
    flashLog(`${t.files[0].path}: ${info.blocks} blocks, flash 0x${info.start.toString(16)}–0x${info.end.toString(16)} (${((info.end - info.start) / 1024).toFixed(0)} KB), SHA-256 checked`);
    // the ports there are now: the board, flashed, comes back as a new one
    const before = serialSupported() ? new Set(await navigator.serial.getPorts()) : null;
    const how = await uf2.saveToPlace(data, t.fileName);
    const back = before ? '; the IDE connects when it is back' : '';
    if (how === 'cancelled') { flashStep('Not saved.', ''); return; }
    $('#flashBar').style.width = '100%';
    if (how === 'downloaded') {
      flashStep(`Saved ${t.fileName} to your downloads. Drag it onto the ${t.drive} drive${before ? '; the IDE connects when the board restarts with TinyScan' : ''}.`, 'ok');
    } else if (how === 'gone') {
      flashStep(`Written: the drive went away as the board restarted with the new firmware${back}.`, 'ok');
    } else {
      flashStep(`Saved ${t.fileName}. If you chose the ${t.drive} drive, the board is now restarting with TinyScan${before ? ' (the IDE connects when it is back)' : ''}; if not, drag the file onto the drive.`, 'ok');
    }
    flashLog(`${how} ${t.fileName} (${data.length} bytes)`);
    if (before) watch = waitForNewPico(before);
  } catch (e) {
    flashLog(`error: ${e.message ?? e}`);
    flashStep(`Failed: ${e.message ?? e}.`, 'bad');
  } finally {
    flashing = false;
    $('#flashGo').disabled = false;
  }
  const port = await watch;
  if (port && !S.dev) {
    flashLog('the board is back as a serial port: connecting');
    await devConnect(port);
    if (S.dev) flashStep(`Done: TinyScan runs on the ${t.board}, and the IDE is connected.`, 'ok');
  }
}

// A Raspberry Pi (USB vendor 0x2E8A) serial port the IDE may use that was not
// there before: the board, restarted with the new firmware. Only ports the
// person allowed earlier are visible; gives up after 3 minutes or when the
// dialog closes.
async function waitForNewPico(before) {
  const t0 = Date.now();
  while (Date.now() - t0 < 180000 && $('#flashDlg').open) {
    await new Promise((r) => setTimeout(r, 1000));
    const ports = await navigator.serial.getPorts();
    // forget a port that went away (the board went into BOOTSEL), so its return counts
    for (const p of before) if (!ports.includes(p)) before.delete(p);
    const fresh = !S.dev && ports.find((p) => !before.has(p) && p.getInfo().usbVendorId === 0x2e8a && !p.readable);
    if (fresh) { await new Promise((r) => setTimeout(r, 1000)); return fresh; } // let it boot
  }
  return null;
}

async function flashGo() {
  if (flashing || !manifest) return;
  if (flashFamily() === 'uf2') return flashUf2();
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
  const target = $('#flashTarget').value, stm = flashIsStm();
  const onProgress = (f, label) => { $('#flashBar').style.width = `${Math.round(f * 100)}%`; if (label) flashStep(label); };
  try {
    if (stm) {
      const { flashStm32 } = await import('./stmflash.js');
      const r = await flashStm32(port, manifest, target, { log: flashLog, eraseAll: $('#flashErase').checked, onProgress });
      log(`firmware flashed (${r.chip}: ${r.description})`);
      flashStep(`Done: TinyScan firmware installed on the ${r.chip} and started. Connecting…`, 'ok');
      // same adapter, same port: the firmware answers at 115200 8N1
      await new Promise((res) => setTimeout(res, 300));
      await devConnect(port);
      flashStep(`Done: TinyScan firmware installed on the ${r.chip}${S.dev ? ', and the IDE is connected' : ''}. Set BOOT0 back to 0 so it starts TinyScan at the next power-up.`, 'ok');
    } else {
      const r = await flasher.flashFirmware(port, manifest, { log: flashLog, eraseAll: $('#flashErase').checked, onProgress });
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
    }
  } catch (e) {
    flashLog(`error: ${e.message ?? e}`);
    flashStep(stm ? `Flashing failed: ${e.message ?? e}.` : `Flashing failed: ${e.message ?? e}. Put the board in download mode (hold BOOT, tap RESET, release BOOT) and try again.`, 'bad');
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
  if (S.build.version > i.imageVersion) {
    return log(`the device's firmware is too old for this program (it runs version ${i.imageVersion}; arrays, for loops and retained variables need version ${S.build.version}): install the new firmware with Flash…`);
  }
  if (S.build.retain.cells > i.retainMax) return log(`the program retains ${S.build.retain.cells} cells, the device keeps ${i.retainMax}`);
  const missing = featureNames(S.build.features & ~i.features);
  if (missing.length) return log(`the program uses ${missing.join(', ')}, which this firmware was built without (TS_CFG_* options)`);
  if (st.calls > i.callMax) return log(`program calls functions ${st.calls} deep, device allows ${i.callMax}`);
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
  reset: (cold = false) => {
    if (S.target === 'dev') return devCmd(() => S.link.reset({ cold }), cold ? 'cold reset' : 'reset');
    const was = S.running;
    simStop();
    loadSim({ cold });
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
  $('#btnCold').disabled = !can || !S.build?.retain.cells;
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
// Values live in 32-bit slots: int64, uint64 and double take two (low word
// first), float is its bit pattern. These convert between slots and values.
const TCODE = { int: T.I32, uint: T.U32, int64: T.I64, uint64: T.U64, float: T.F32, double: T.F64 };
const nCells = (sym) => (sym.type in TCODE ? (sym.type === 'int64' || sym.type === 'uint64' || sym.type === 'double' ? 2 : 1) : 1);
function symVal(sym, vals) {
  if (!vals) return undefined;
  const t = TCODE[sym.type];
  return t === undefined ? vals[sym.slot] : fromCells(t, vals[sym.slot], vals[sym.slot + 1] ?? 0);
}
function fmt(sym, v) {
  if (v === undefined || v === null) return '–';
  if (sym.type === 'bool') return v ? 'true' : 'false';
  return sym.type in TCODE ? formatValue(TCODE[sym.type], v) : String(v);
}
const constVal = (s) => (typeof s.value === 'string' ? BigInt(s.value) : s.value);
const cellsOf = (sym, v) => (sym.type === 'bool' ? [v ? 1 : 0] : sym.type in TCODE ? toCells(TCODE[sym.type], v) : [v | 0]);

async function setForce(sym, on, value) {
  const cells = cellsOf(sym, value);
  for (let k = 0; k < cells.length; k++) {
    const slot = sym.slot + k, v = cells[k];
    if (S.target === 'dev') {
      if (on) { await devCmd(() => S.link.force(slot, v), 'force'); S.devForces.set(slot, v); }
      else { await devCmd(() => S.link.unforce(slot), 'unforce'); S.devForces.delete(slot); }
    } else if (S.vm) {
      if (on) { S.vm.force(slot, v); S.vm.vars[slot] = v; } else S.vm.unforce(slot);
    }
  }
  renderAll();
}

async function writeVar(sym, value) {
  const cells = cellsOf(sym, value);
  for (let k = 0; k < cells.length; k++) {
    if (S.target === 'dev') await devCmd(() => S.link.setVar(sym.slot + k, cells[k]), 'write');
    else if (S.vm) S.vm.vars[sym.slot + k] = cells[k];
  }
  renderAll();
}

// text -> value of the symbol's type, or null; ints wrap like the device's
function parseVal(sym, text) {
  const t = text.trim().toLowerCase().replace(/_/g, '');
  if (sym.type === 'bool') return t === 'true' || t === '1' || t === 'on' ? 1 : 0;
  if (sym.type === 'float' || sym.type === 'double') {
    if (t === 'nan') return NaN;
    if (t === 'inf' || t === '-inf') return t[0] === '-' ? -Infinity : Infinity;
    const n = Number(t);
    return t && Number.isFinite(n) ? (sym.type === 'float' ? Math.fround(n) : n) : null;
  }
  const m = /^(-?)(0x[0-9a-f]+|0b[01]+|\d+)$/.exec(t);
  if (!m) return null;
  const b = m[1] ? -BigInt(m[2]) : BigInt(m[2]);
  if (sym.type === 'int64') return BigInt.asIntN(64, b);
  if (sym.type === 'uint64') return BigInt.asUintN(64, b);
  return sym.type === 'uint' ? Number(BigInt.asUintN(32, b)) : Number(BigInt.asIntN(32, b));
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
      r.type = 'range'; r.min = 0; r.max = 1000; r.disabled = !sim; // standard range: 0..1000 = full scale
      const n = document.createElement('input');
      n.type = 'number'; n.disabled = !sim;
      r.oninput = () => { S.inputs.ai[s.chan] = Number(r.value); renderAll(); };
      n.onchange = () => { S.inputs.ai[s.chan] = Number(n.value) | 0; renderAll(); };
      row.append(r, n);
    } else if (s.io === IO.DO) {
      row.innerHTML = '<div class="led"></div><span class="val"></span>';
    } else if (s.io === IO.PWM) {
      row.innerHTML = '<div class="barv"><div></div></div><span class="val"></span><span class="hz"></span>';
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

// Watch rows: one per variable, one per element of an array or field of a
// struct (the first 64 of each variable).
const WATCH_ELEMS = 64;
function watchSyms() {
  const out = [];
  for (const s of S.build?.symbols ?? []) {
    if (s.kind === 'timer' || s.kind === 'const' || s.lib) continue;
    const rows = leafRows(s, WATCH_ELEMS);
    const n = leafCount(s);
    if (n > rows.length) rows[rows.length - 1] = { ...rows[rows.length - 1], more: n };
    out.push(...rows);
  }
  return out;
}
const kindText = (s) => [s.retain ? 'retain' : '', s.kind === 'var' ? '' : s.kind === 'loopvar' ? 'for' : s.kind].filter(Boolean).join(' ');

function buildWatch() {
  const tb = $('#watch tbody');
  tb.innerHTML = '';
  // rows by number, not slot: functions that never run at once share slots
  S.watch = new Map();
  for (const [i, s] of watchSyms().entries()) {
    S.watch.set(i, s);
    const tr = document.createElement('tr');
    tr.dataset.row = i;
    const more = s.more ? ` (first ${WATCH_ELEMS} of ${s.more})` : '';
    tr.innerHTML = `<td title="slot ${s.slot}">${s.name}${more}</td><td class="k">${kindText(s)} ${s.io === IO.PWM ? 'pwm' : s.type}</td><td class="v" title="click to change"></td>` +
      '<td><input type="checkbox" class="fc" title="force"> <input type="text" class="fv" placeholder="value"></td><td><input type="checkbox" class="pl"></td>';
    const vcell = tr.querySelector('.v');
    vcell.onclick = () => {
      if (s.kind === 'input' && S.target === 'sim') return; // inputs come from the IO panel
      if (!isLive(s)) return; // a function's value, while it is not running
      const vals = currentVals();
      const cur = vals ? fmt(s, symVal(s, vals)) : '';
      const nv = prompt(`New value for ${s.name} (${s.type})`, cur);
      if (nv === null) return;
      const v = parseVal(s, nv);
      if (v !== null) writeVar(s, v);
    };
    const fc = tr.querySelector('.fc'), fv = tr.querySelector('.fv');
    // a function's parameters and locals share slots with other functions': not forceable
    if (s.fn && s.kind !== 'timer') { fc.disabled = fv.disabled = true; fc.title = 'a function\'s own values cannot be forced'; }
    fc.onchange = () => {
      const vals = currentVals();
      const txt = fv.value || (vals ? fmt(s, symVal(s, vals)) : '0');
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
    let hz;
    if (sim) {
      v = s.io === IO.DI ? S.inputs.di[s.chan] : s.io === IO.AI ? S.inputs.ai[s.chan] : s.io === IO.DO ? S.outputs.do[s.chan]
        : s.io === IO.PWM ? S.outputs.pwm[s.chan] : S.outputs.ao[s.chan];
      hz = S.outputs.pwmHz[s.chan];
    } else { v = vals?.[s.slot]; hz = vals?.[s.slot + 1]; }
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
      // a PWM output's frequency: 0 means the firmware's default (1 kHz on the ESP32 port)
      if (s.io === IO.PWM) el.querySelector('.hz').textContent = hz === undefined ? '' : hz > 0 ? `${hz} Hz` : 'default Hz';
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
  const fns = liveFns();
  for (const tr of document.querySelectorAll('#watch tbody tr')) {
    const s = S.watch?.get(Number(tr.dataset.row));
    if (!s || !syms.length) continue;
    const slot = s.slot; // the build failed (e.g. after a board change): keep the old row
    const cell = tr.querySelector('.v');
    cell.textContent = vals && isLive(s, fns) ? fmt(s, symVal(s, vals)) : '–';
    cell.title = isLive(s, fns) ? 'click to change' : `only while ${s.fn} runs`;
    let changed = false;
    for (let k = 0; k < nCells(s); k++) if (S.prevVals && vals && S.prevVals[slot + k] !== vals[slot + k]) changed = true;
    cell.classList.toggle('changed', changed);
    tr.classList.toggle('forced', isForced(slot));
    tr.querySelector('.fc').checked = isForced(slot);
  }
  if (vals) S.prevVals = Int32Array.from(vals);
  // status
  const pill = $('#stState');
  if (S.target === 'sim') {
    const state = !S.vm ? 'no program' : S.vm.fault ? 'fault' : S.paused ? 'paused' : S.running ? 'running' : 'stopped';
    const fn = pausedIn();
    pill.textContent = state + (fn ? ` in ${fn}()` : '') + (S.pending ? ' · edited, reset to reload' : '');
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
  const syms = (S.build ? watchSyms() : []).filter((s) => S.plot.has(s.name));
  // the theme's colours, read from the stylesheet
  const css = getComputedStyle(document.documentElement);
  const muted = css.getPropertyValue('--muted').trim() || '#8a93a3';
  const colors = css.getPropertyValue('--plot').split(',').map((c) => c.trim()).filter(Boolean);
  const k = Number(css.getPropertyValue('--k')) || 1;
  g.font = `${Math.round(11 * k)}px ui-monospace, monospace`;
  if (!syms.length || !S.history.length) {
    g.fillStyle = muted;
    g.fillText('Tick 📈 next to variables in the Watch list, then run (device values are sampled every 300 ms).', 10, 20);
    return;
  }
  const hist = S.history.slice(-Math.floor(w - 90));
  const lane = Math.min(60, (h - 10) / syms.length);
  syms.forEach((s, i) => {
    const y0 = 5 + i * lane, y1 = y0 + lane - 8;
    g.fillStyle = muted;
    g.fillText(s.name, 6, y0 + lane / 2);
    g.strokeStyle = colors[i % colors.length];
    g.lineWidth = 1.5;
    // plotted as doubles: exact for 32-bit values, close enough for 64-bit ones
    const pts = hist.map((p) => { const v = Number(symVal(s, p.vals)); return Number.isFinite(v) ? v : null; });
    let lo = 0, hi = 1;
    if (s.type !== 'bool') {
      lo = Infinity; hi = -Infinity;
      for (const v of pts) if (v !== null) { if (v < lo) lo = v; if (v > hi) hi = v; }
      if (lo === Infinity) { lo = 0; hi = 1; }
      if (lo === hi) { lo -= 1; hi += 1; }
      const lbl = (v) => (Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(4))));
      g.fillText(lbl(hi), w - 60, y0 + 9);
      g.fillText(lbl(lo), w - 60, y1);
    }
    g.beginPath();
    let prevY = null;
    pts.forEach((v, k) => {
      const x = 80 + k;
      if (v === null) { prevY = null; return; } // NaN, inf: a gap
      const y = y1 - ((v - lo) / (hi - lo)) * (y1 - y0);
      if (prevY === null) g.moveTo(x, y);
      else if (s.type === 'bool') { g.lineTo(x, prevY); g.lineTo(x, y); }
      else g.lineTo(x, y);
      prevY = y;
    });
    g.stroke();
  });
}

// ------------------------------------------------------------------ theme and text size
// Theme: Auto follows the system (in style.css, so the page never flashes
// the wrong colours), or Dark / Light as chosen. Text size scales every font
// in the IDE through --k. Both are remembered in this browser.
const THEMES = PREFS.THEMES ?? ['auto', 'dark', 'light'];
const THEME_TEXT = { auto: ['◐ Auto', 'Auto (follows the system)'], dark: ['☾ Dark', 'Dark'], light: ['☀ Light', 'Light'] };
const FONT_STEPS = PREFS.FONT_STEPS ?? [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8, 2];
// localStorage can be refused (private windows, storage turned off): then the
// choice lasts until the page closes
const savePref = (k, v) => { try { localStorage.setItem(k, v); } catch { /* not kept */ } };
function applyTheme(t) {
  if (!THEMES.includes(t)) t = 'auto';
  if (t === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  const next = THEMES[(THEMES.indexOf(t) + 1) % THEMES.length];
  $('#btnTheme').textContent = THEME_TEXT[t][0];
  $('#btnTheme').title = `Theme: ${THEME_TEXT[t][1]}. Click for ${THEME_TEXT[next][1]}.`;
  return t;
}
function applyFont(k) {
  if (!FONT_STEPS.includes(k)) k = 1;
  document.documentElement.style.setProperty('--k', String(k));
  $('#btnFontDown').disabled = k === FONT_STEPS[0];
  $('#btnFontUp').disabled = k === FONT_STEPS[FONT_STEPS.length - 1];
  const pct = `Text size ${Math.round(k * 100)} %`;
  $('#btnFontDown').title = `Smaller text (${pct})`;
  $('#btnFontUp').title = `Larger text (${pct})`;
  editor.fontChanged();
  return k;
}
{
  let theme = applyTheme(PREFS.theme ?? 'auto');
  let font = applyFont(PREFS.font ?? 1);
  $('#btnTheme').addEventListener('click', () => {
    theme = applyTheme(THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length]);
    savePref(THEME_KEY, theme);
    drawTrace();
  });
  const step = (d) => {
    font = applyFont(FONT_STEPS[Math.min(FONT_STEPS.length - 1, Math.max(0, FONT_STEPS.indexOf(font) + d))]);
    savePref(FONT_KEY, String(font));
    drawTrace();
  };
  $('#btnFontDown').addEventListener('click', () => step(-1));
  $('#btnFontUp').addEventListener('click', () => step(1));
  // the system's choice changed while the theme is Auto: the canvas redraws
  matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', () => drawTrace());
}

// ------------------------------------------------------------------ editor / bottom panel splitter
const BOTTOM_DEFAULT = 230;
let bottomH = Number(localStorage.getItem(SPLIT_KEY)) || BOTTOM_DEFAULT;
// keep at least 80 px of editor and 34 px of panel (the tab row)
function setBottom(h) {
  const left = $('.left').clientHeight || window.innerHeight;
  bottomH = Math.round(Math.max(34, Math.min(h, left - 80)));
  $('#bottom').style.height = `${bottomH}px`;
  $('#split').setAttribute('aria-valuenow', String(bottomH));
}
function initSplit() {
  const sp = $('#split');
  setBottom(bottomH);
  const save = () => { localStorage.setItem(SPLIT_KEY, String(bottomH)); drawTrace(); };
  sp.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    sp.setPointerCapture(e.pointerId);
    sp.classList.add('drag');
    const y0 = e.clientY, h0 = bottomH;
    const move = (ev) => setBottom(h0 + y0 - ev.clientY);
    const up = () => { sp.removeEventListener('pointermove', move); sp.removeEventListener('pointerup', up); sp.classList.remove('drag'); save(); };
    sp.addEventListener('pointermove', move);
    sp.addEventListener('pointerup', up);
  });
  sp.addEventListener('dblclick', () => { setBottom(BOTTOM_DEFAULT); save(); });
  sp.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 100 : 20;
    if (e.key === 'ArrowUp') setBottom(bottomH + step);
    else if (e.key === 'ArrowDown') setBottom(bottomH - step);
    else if (e.key === 'Home') setBottom(10000);
    else if (e.key === 'End') setBottom(0);
    else return;
    e.preventDefault();
    save();
  });
}

// ------------------------------------------------------------------ hover values
function showHover(h) {
  const tip = $('#hoverTip');
  if (!h || !S.build) { tip.hidden = true; return; }
  // a function's own names first while paused in it, else of the function
  // the word is in; then globals, then any function's
  const inFn = S.build.functions?.find((f) => !f.prelude && f.line <= h.line && h.line <= f.endLine)?.name;
  const fn = pausedIn() ?? inFn, sy = S.build.symbols.filter((x) => !x.lib);
  const s = (fn && sy.find((x) => x.name === `${fn}.${h.word}`)) ?? sy.find((x) => x.name === h.word) ?? sy.find((x) => x.fn && x.name === `${x.fn}.${h.word}`);
  const bi = ALL_FUNCS[h.word];
  let text = null;
  if (s) {
    const vals = currentVals();
    if (s.kind === 'const') text = `const ${s.name} : ${s.type} = ${fmt(s, constVal(s))}`;
    else if (s.kind === 'timer') text = `timer ${s.name}: elapsed ${vals ? vals[s.slot] : '–'} ms`;
    else if (s.struct) {
      // a struct, or an array of them: the first values by name
      const rows = leafRows(s, 8), live = vals && isLive(s);
      const items = rows.map((x) => `${x.name.slice(s.name.length).replace(/^\./, '')} = ${live ? fmt(x, symVal(x, vals)) : '–'}`);
      text = `${kindText(s) || 'var'} ${s.name} : ${s.type}${s.arr ? `[${s.arr}]` : ''} = {${items.join(', ')}${leafCount(s) > rows.length ? ', …' : ''}}`;
    } else if (s.arr) {
      const w = s.cells / s.arr, n = Math.min(s.arr, 16);
      const items = vals ? Array.from({ length: n }, (_, i) => fmt(s, symVal({ ...s, slot: s.slot + i * w }, vals))) : ['–'];
      text = `${kindText(s) || 'var'} ${s.name} : ${s.type}[${s.arr}] = [${items.join(', ')}${s.arr > n ? ', …' : ''}]`;
    } else text = `${kindText(s) || 'var'} ${s.name} : ${s.io === IO.PWM ? 'pwm' : s.type}${s.slotName ? ' @ ' + s.slotName : ''} = ${vals && isLive(s) ? fmt(s, symVal(s, vals)) : isLive(s) ? '–' : `– (only while ${s.fn} runs)`}`;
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
<p class="muted">TinyScan ${VERSION} · full guides in the repository's docs/ folder (USER_GUIDE.md, LANGUAGE.md, IO_MAP.md).</p>
<h3>Program structure</h3>
<pre>program name          // optional
cycle 50ms            // scan interval (1ms … 65535ms)

input  btn  : bool @ DI0     // inputs are read from the pin at the start of each cycle
input  boot : bool @ BOOT    // named slot: BOOT, LED_R/G/B (ESP32), LED (Uno, Pico, STM32F103, GD32F303)
input  pot  : int  @ AI0     // analog in: 0..1000 on every board
output led  : bool @ DO0     // outputs are written to the pin at the end of each cycle
output dim  : int  @ AO0     // analog out: 0..1000 = 0..100 %
output fan  : pwm  @ PWM0    // PWM: duty 0..1000, frequency with pwm_freq(fan, hz)
var    n    = 0              // keeps its value between cycles
var    a, b : bool
var    t    : float = 21.5
const  LIMIT = 100
var    t8   : int[8]         // an array: t8[0] … t8[7] (out of range: reads 0, writes nothing)
var    k    : int[3] = [1, 2, 3]
retain var total : int64     // keeps its value through a power cut (saved when it changes, every few minutes)
timer  t1, t2

func half(x: float): float   // functions: before init/loop
  return x / 2.0
end

init          // optional: runs once at start / reset
  n = 10
end

loop          // runs once every cycle, top to bottom
  ...
end</pre>
Slot names are the same on every board (DI0, DO0, AI0, AO0, PWM0 …): see docs/IO_MAP.md for each board's pins.
<h3>Statements</h3>
<pre>x = expression
if cond then … elsif cond then … else … end
switch x
case 1, 2:  …          // one or more values
case 3 .. 9: …         // a range
else …
end
return / return value  // in a func; return in loop ends this cycle
f(a, b)                // call a func and drop its result</pre>
for i = 0 to 9 … end         // i counts 0, 1 … 9
for i = 10 to 0 step -2 … end  // constant first, last and step
There is no while loop on purpose: a for loop's count is fixed, so every scan cycle always finishes.
Functions can call functions declared above them, not themselves (no recursion); <code>var</code> inside a func is local.
<h3>Types and values</h3>
<table>
<tr><td><code>bool</code></td><td>true / false</td></tr>
<tr><td><code>int</code>, <code>uint</code></td><td>32-bit signed / unsigned; wrap on overflow; x / 0 = 0</td></tr>
<tr><td><code>int64</code>, <code>uint64</code></td><td>64-bit signed / unsigned (2 slots)</td></tr>
<tr><td><code>float</code>, <code>double</code></td><td>32-bit / 64-bit floating point (double: 2 slots)</td></tr>
</table>
Numbers: <code>42</code>, <code>0x2A</code>, <code>0b1010</code>, <code>1_000</code>, <code>1.5</code>, <code>2.5e-3</code>, constants <code>PI</code>, <code>E</code>.
Times are ints in ms: <code>250ms</code>, <code>2s</code>, <code>1.5s</code>, <code>5m</code>, <code>1h</code>.
Types mix only where nothing is lost (int → int64 or double; uint → int64, uint64 or double; float → double). Otherwise convert:
<code>int(x)</code>, <code>uint(x)</code>, <code>int64(x)</code>, <code>uint64(x)</code>, <code>float(x)</code>, <code>double(x)</code>, <code>bool(x)</code>.
Float → int truncates and saturates (NaN → 0).
<h3>Operators (low → high)</h3>
<code>or</code> · <code>and</code> · <code>not</code> · <code>== != &lt; &lt;= &gt; &gt;=</code> · <code>| ^</code> · <code>&amp;</code> · <code>&lt;&lt; &gt;&gt;</code> · <code>+ -</code> · <code>* / %</code> · unary <code>- ~</code>.
Both sides of <code>and</code>/<code>or</code> are always evaluated.
<h3>Built-in functions</h3>
<table>${Object.values(BUILTINS).map((b) => `<tr><td><code>${b.doc.split(':')[0]}</code></td><td>${b.doc.split(':').slice(1).join(':') || ''}</td></tr>`).join('')}</table>
<h3>HVAC library</h3>
Air side, chiller plant and control blocks (see the <code>ahu</code>, <code>chiller</code>, <code>ahu_opt</code>, <code>rtu</code>, <code>fcu</code> and <code>chiller2</code> examples). Times in ms (<code>30s</code>, <code>5m</code>).
Psychrometric functions use SI units (°C); the ones ending in <code>_ip</code> use I-P units (°F).
Control blocks remember things between scans: each call has its own memory, so call them every scan (not inside an <code>if</code>).
${Object.entries(GROUPS).map(([g, title]) => `<h4>${title}</h4><table>${Object.values(LIBRARY).filter((b) => b.group === g).map((b) => `<tr><td><code>${b.doc.split(':')[0]}</code></td><td>${b.doc.split(':').slice(1).join(':') || ''}</td></tr>`).join('')}</table>`).join('')}
<h3>Debugging</h3>
Click a line number to set a breakpoint (simulator), also inside a func. <b>Step line</b> runs to the next statement, <b>Step cycle</b> runs one scan.
Hover a name to see its value. In the watch list click a value to change it, or tick <b>Force</b> to hold it.
Undo / redo: <b>Ctrl+Z</b> / <b>Ctrl+Y</b> (or Ctrl+Shift+Z).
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
  $('#ver').textContent = `v${VERSION}`;
  $('#ver').title = `TinyScan ${VERSION}`;
  let examples = ['blink', 'heater', 'conveyor'];
  try { examples = await (await fetch('examples/index.json')).json(); } catch { /* defaults */ }
  // Entries are names, or { name, board } for examples that need a board's named slots.
  examples = examples.map((e) => { if (typeof e === 'string') return e; exampleBoards[e.name] = e.board; return e.name; });
  $('#example').innerHTML = '<option value="">Examples…</option>' + examples.map((e) => `<option>${e}</option>`).join('');
  $('#example').onchange = (e) => { if (e.target.value) loadExample(e.target.value); e.target.value = ''; };
  initAI({
    getSource: () => editor.value,
    setSource: (text) => { editor.value = text; localStorage.setItem(STORE_KEY, text); doCompile(); },
    board: () => S.board,
    examples: async () => examples,
    example: async (name) => {
      if (!examples.includes(name)) throw new Error(`no example ${name}`);
      const r = await fetch(`examples/${name}.tsn`);
      if (!r.ok) throw new Error(r.statusText);
      return r.text();
    },
  });

  $('#board').onchange = (e) => { S.board = BOARDS[Number(e.target.value)]; S.build = null; doCompile(); };
  $('#tgtSim').onclick = () => setTarget('sim');
  $('#tgtDev').onclick = () => setTarget('dev');
  $('#btnRun').onclick = act.run;
  $('#btnPause').onclick = act.pause;
  $('#btnStepCycle').onclick = act.stepCycle;
  $('#btnStepLine').onclick = act.stepLine;
  $('#btnReset').onclick = () => act.reset(false);
  $('#btnCold').onclick = () => act.reset(true);
  $('#speed').onchange = (e) => { S.speed = Number(e.target.value); };
  $('#btnConnect').onclick = () => devConnect();
  $('#btnFlash').onclick = flashOpen;
  $('#flashGo').onclick = flashGo;
  $('#flashTarget').onchange = flashTargetChanged;
  $('#flashBootsel').onclick = flashBootsel;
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
  $('#btnUndo').onclick = () => editor.undo();
  $('#btnRedo').onclick = () => editor.redo();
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
  window.addEventListener('resize', () => { setBottom(bottomH); drawTrace(); });
  initSplit();

  const saved = localStorage.getItem(STORE_KEY);
  if (saved) { editor.value = saved; doCompile(); } else await loadExample('heater');
  setTarget('sim');
}

init();
