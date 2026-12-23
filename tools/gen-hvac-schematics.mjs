#!/usr/bin/env node
// Schematics for the HVAC I/O interface board in docs/HVAC_EXAMPLES.md: the
// power supply, the four channel types (contact input, relay output, 4-20 mA
// input, 0-10 V output), the connection of each MCU board, and the field
// wiring of each application. The board and field sheets come from the
// allocations in tools/hvac-boards.mjs.
//
//   node tools/gen-hvac-schematics.mjs     writes docs/wiring/hvac-*.svg

import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOARDS, APPS, VARIANTS, channels } from './hvac-boards.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

class Sheet {
  constructor(w, h, title, no, of) {
    Object.assign(this, { w, h, title, no, of, el: [] });
  }
  add(s) { this.el.push(s); }
  line(x1, y1, x2, y2, cls = 'w') { this.add(`<line class="${cls}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`); }
  wire(...p) {
    const pts = []; for (let i = 0; i < p.length; i += 2) pts.push(`${p[i]},${p[i + 1]}`);
    this.add(`<polyline class="w" points="${pts.join(' ')}"/>`);
  }
  dot(x, y) { this.add(`<circle class="dot" cx="${x}" cy="${y}" r="3"/>`); }
  text(x, y, s, o = {}) {
    const a = o.anchor ?? 'start', cls = o.cls ?? 't';
    this.add(`<text class="${cls}" x="${x}" y="${y}" text-anchor="${a}"${o.rot ? ` transform="rotate(${o.rot} ${x} ${y})"` : ''}>${esc(s)}</text>`);
  }
  label(x, y, dir, ref, val) { // component labels
    if (dir === 'h') { this.text(x, y - 10, ref, { anchor: 'middle', cls: 'ref' }); this.text(x, y + 20, val, { anchor: 'middle', cls: 'val' }); }
    else { this.text(x + 12, y - 2, ref, { cls: 'ref' }); this.text(x + 12, y + 11, val, { cls: 'val' }); }
  }
  // two-terminal parts: (x, y) is the first pin; 'h' runs right, 'v' runs down. Returns the far pin.
  res(x, y, dir, ref, val, len = 60) {
    const m = len / 2;
    if (dir === 'h') { this.line(x, y, x + m - 15, y); this.add(`<rect class="sym" x="${x + m - 15}" y="${y - 5}" width="30" height="10"/>`); this.line(x + m + 15, y, x + len, y); this.label(x + m, y - 2, 'h', ref, val); return [x + len, y]; }
    this.line(x, y, x, y + m - 15); this.add(`<rect class="sym" x="${x - 5}" y="${y + m - 15}" width="10" height="30"/>`); this.line(x, y + m + 15, x, y + len); this.label(x, y + m, 'v', ref, val); return [x, y + len];
  }
  ptc(x, y, dir, ref, val, len = 60) {
    const e = this.res(x, y, dir, ref, val, len), m = len / 2;
    if (dir === 'h') this.add(`<polyline class="sym" points="${x + m - 18},${y + 10} ${x + m + 14},${y - 10} ${x + m + 20},${y - 10}"/>`);
    else this.add(`<polyline class="sym" points="${x - 10},${y + m + 18} ${x + 10},${y + m - 14} ${x + 10},${y + m - 20}"/>`);
    return e;
  }
  fuse(x, y, dir, ref, val, len = 60) {
    const e = this.res(x, y, dir, ref, val, len), m = len / 2;
    if (dir === 'h') this.line(x + m - 15, y, x + m + 15, y, 'sym'); else this.line(x, y + m - 15, x, y + m + 15, 'sym');
    return e;
  }
  cap(x, y, dir, ref, val, pol = false, len = 40) {
    const m = len / 2;
    if (dir === 'h') {
      this.line(x, y, x + m - 3, y); this.line(x + m - 3, y - 10, x + m - 3, y + 10, 'sym');
      if (pol) this.add(`<path class="sym" d="M ${x + m + 5} ${y - 10} Q ${x + m + 1} ${y} ${x + m + 5} ${y + 10}"/>`), this.text(x + m - 10, y - 8, '+', { cls: 'val' });
      else this.line(x + m + 3, y - 10, x + m + 3, y + 10, 'sym');
      this.line(x + m + (pol ? 3 : 3), y, x + len, y); this.label(x + m, y - 6, 'h', ref, val); return [x + len, y];
    }
    this.line(x, y, x, y + m - 3); this.line(x - 10, y + m - 3, x + 10, y + m - 3, 'sym');
    if (pol) this.add(`<path class="sym" d="M ${x - 10} ${y + m + 5} Q ${x} ${y + m + 1} ${x + 10} ${y + m + 5}"/>`), this.text(x - 16, y + m - 6, '+', { cls: 'val' });
    else this.line(x - 10, y + m + 3, x + 10, y + m + 3, 'sym');
    this.line(x, y + m + 3, x, y + len); this.label(x + 2, y + m, 'v', ref, val); return [x, y + len];
  }
  // diode: dir r/l/u/d = anode to cathode; kind d | z (TVS) | s (Schottky) | led
  diode(x, y, dir, ref, val, kind = 'd', len = 40) {
    const v = { r: [1, 0], l: [-1, 0], d: [0, 1], u: [0, -1] }[dir], [dx, dy] = v, px = -dy, py = dx;
    const a = (t, s = 0) => `${x + dx * t + px * s},${y + dy * t + py * s}`;
    const m = len / 2;
    this.add(`<polyline class="w" points="${a(0)} ${a(m - 7)}"/>`);
    this.add(`<polygon class="sym" points="${a(m - 7, -8)} ${a(m - 7, 8)} ${a(m + 7, 0)}"/>`);
    this.add(`<polyline class="sym" points="${a(m + 7, -8)} ${a(m + 7, 8)}"/>`);
    if (kind === 'z') this.add(`<polyline class="sym" points="${a(m + 3, -11)} ${a(m + 7, -8)}"/><polyline class="sym" points="${a(m + 7, 8)} ${a(m + 11, 11)}"/>`);
    if (kind === 's') this.add(`<polyline class="sym" points="${a(m + 3, -11)} ${a(m + 3, -8)} ${a(m + 7, -8)}"/><polyline class="sym" points="${a(m + 7, 8)} ${a(m + 11, 8)} ${a(m + 11, 11)}"/>`);
    if (kind === 'led') this.add(`<polyline class="sym" points="${a(m - 2, -12)} ${a(m + 6, -20)}"/><polyline class="sym" points="${a(m + 4, -10)} ${a(m + 12, -18)}"/>`);
    this.add(`<polyline class="w" points="${a(m + 7)} ${a(len)}"/>`);
    const lx = x + dx * m, ly = y + dy * m;
    if (dy === 0) this.label(lx, ly - 6, 'h', ref, val); else this.label(lx + 4, ly, 'v', ref, val);
    return [x + dx * len, y + dy * len];
  }
  gnd(x, y, name = 'GND') {
    this.line(x, y, x, y + 8); this.line(x - 10, y + 8, x + 10, y + 8, 'sym'); this.line(x - 6, y + 12, x + 6, y + 12, 'sym'); this.line(x - 2, y + 16, x + 2, y + 16, 'sym');
    if (name !== 'GND') this.text(x + 13, y + 15, name, { cls: 'net' });
  }
  pwr(x, y, net) { this.line(x, y, x, y - 10); this.line(x - 10, y - 10, x + 10, y - 10, 'sym'); this.text(x, y - 15, net, { anchor: 'middle', cls: 'net' }); }
  net(x, y, name, side = 'r') { // net label at a wire end
    const w = name.length * 6.6 + 10, d = side === 'r' ? 1 : -1;
    const x2 = x + d * 8;
    this.add(`<polygon class="flag" points="${x},${y} ${x2},${y - 8} ${x2 + d * w},${y - 8} ${x2 + d * w},${y + 8} ${x2},${y + 8}"/>`);
    this.text(x2 + d * (w / 2), y + 4, name, { anchor: 'middle', cls: 'net' });
  }
  term(x, y, label, side = 'l') { // field terminal (screw)
    this.add(`<circle class="term" cx="${x}" cy="${y}" r="6"/><line class="sym" x1="${x - 4}" y1="${y + 4}" x2="${x + 4}" y2="${y - 4}"/>`);
    this.text(side === 'l' ? x - 10 : x + 10, y + 4, label, { anchor: side === 'l' ? 'end' : 'start', cls: 'term' });
  }
  box(x, y, w, h, ref, val, cls = 'ic') {
    this.add(`<rect class="${cls}" x="${x}" y="${y}" width="${w}" height="${h}"/>`);
    if (ref) this.text(x + w / 2, y - 18, ref, { anchor: 'middle', cls: 'ref' });
    if (val) this.text(x + w / 2, y - 6, val, { anchor: 'middle', cls: 'val' });
  }
  pin(x, y, side, num, name, len = 20) { // IC pin from the box edge outward; returns the pin end
    const d = side === 'l' ? -1 : 1;
    this.line(x, y, x + d * len, y);
    if (num !== '') this.text(x + d * len / 2, y - 3, num, { anchor: 'middle', cls: 'pnum' });
    this.text(x - d * 4, y + 4, name, { anchor: side === 'l' ? 'start' : 'end', cls: 'pname' });
    return [x + d * len, y];
  }
  npn(x, y, ref, val, flip = false) { // base pin at (x, y), body to its right (left with flip); returns {c, e}
    if (flip) return this.npnFlip(x, y, ref, val);
    const cx = x + 30;
    this.add(`<circle class="sym" cx="${cx}" cy="${y}" r="17"/>`);
    this.line(x, y, cx - 6, y); this.line(cx - 6, y - 10, cx - 6, y + 10, 'sym');
    this.line(cx - 6, y - 4, cx + 6, y - 14, 'sym'); this.line(cx + 6, y - 14, cx + 6, y - 30);
    this.line(cx - 6, y + 4, cx + 6, y + 14, 'sym'); this.line(cx + 6, y + 14, cx + 6, y + 30);
    this.add(`<polygon class="fill" points="${cx + 6},${y + 14} ${cx - 2},${y + 13} ${cx + 3},${y + 7}"/>`);
    this.text(cx + 20, y - 2, ref, { cls: 'ref' }); this.text(cx + 20, y + 11, val, { cls: 'val' });
    return { c: [cx + 6, y - 30], e: [cx + 6, y + 30] };
  }
  npnFlip(x, y, ref, val) {
    const cx = x - 30;
    this.add(`<circle class="sym" cx="${cx}" cy="${y}" r="17"/>`);
    this.line(x, y, cx + 6, y); this.line(cx + 6, y - 10, cx + 6, y + 10, 'sym');
    this.line(cx + 6, y - 4, cx - 6, y - 14, 'sym'); this.line(cx - 6, y - 14, cx - 6, y - 30);
    this.line(cx + 6, y + 4, cx - 6, y + 14, 'sym'); this.line(cx - 6, y + 14, cx - 6, y + 30);
    this.add(`<polygon class="fill" points="${cx - 6},${y + 14} ${cx + 2},${y + 13} ${cx - 3},${y + 7}"/>`);
    this.text(cx - 22, y - 2, ref, { anchor: 'end', cls: 'ref' }); this.text(cx - 22, y + 11, val, { anchor: 'end', cls: 'val' });
    return { c: [cx - 6, y - 30], e: [cx - 6, y + 30] };
  }
  opamp(x, y, ref, val, nums = ['3', '2', '1', '8', '4']) { // + input at (x, y-20), - input at (x, y+20)
    this.add(`<polygon class="sym" points="${x + 10},${y - 40} ${x + 10},${y + 40} ${x + 80},${y}"/>`);
    this.line(x, y - 20, x + 10, y - 20); this.line(x, y + 20, x + 10, y + 20);
    this.text(x + 14, y - 16, '+', { cls: 'pname' }); this.text(x + 14, y + 24, '−', { cls: 'pname' });
    this.text(x + 4, y - 24, nums[0], { cls: 'pnum' }); this.text(x + 4, y + 16, nums[1], { cls: 'pnum' });
    this.line(x + 80, y, x + 95, y); this.text(x + 84, y - 4, nums[2], { cls: 'pnum' });
    this.line(x + 45, y - 23, x + 45, y - 45); this.text(x + 49, y - 34, nums[3], { cls: 'pnum' });
    this.line(x + 45, y + 23, x + 45, y + 45); this.text(x + 49, y + 40, nums[4], { cls: 'pnum' });
    this.text(x + 30, y - 52, ref, { cls: 'ref' }); this.text(x + 30, y + 62, val, { cls: 'val' });
    return { p: [x, y - 20], n: [x, y + 20], o: [x + 95, y], vp: [x + 45, y - 45], vn: [x + 45, y + 45] };
  }
  buffer(x, y, ref, val, nin, nout) { // input at (x, y), output at (x + 70, y)
    this.add(`<polygon class="sym" points="${x + 15},${y - 18} ${x + 15},${y + 18} ${x + 52},${y}"/>`);
    this.add(`<polyline class="sym" points="${x + 22},${y + 5} ${x + 30},${y + 5} ${x + 30},${y - 5} ${x + 38},${y - 5}"/><polyline class="sym" points="${x + 26},${y + 5} ${x + 26},${y - 5} ${x + 34},${y - 5}"/>`);
    this.line(x, y, x + 15, y); this.line(x + 52, y, x + 70, y);
    this.text(x + 4, y - 4, nin, { cls: 'pnum' }); this.text(x + 58, y - 4, nout, { cls: 'pnum' });
    this.text(x + 18, y - 26, ref, { cls: 'ref' }); this.text(x + 18, y + 32, val, { cls: 'val' });
    return [x + 70, y];
  }
  contact(x, y, dir, label, nc = false) { // switch contact; 'v' runs down from (x,y) 50 px
    if (dir === 'v') {
      this.line(x, y, x, y + 15); this.line(x, y + 35, x, y + 50);
      this.line(x, y + 35, x - 12, y + 15, 'sym');
      if (nc) this.line(x - 12, y + 15, x + 4, y + 15, 'sym');
      if (label) this.text(x - 16, y + 30, label, { anchor: 'end', cls: 'val' });
      return [x, y + 50];
    }
    this.line(x, y, x + 15, y); this.line(x + 35, y, x + 50, y);
    this.line(x + 15, y, x + 35, y - 12, 'sym');
    if (nc) this.line(x + 35, y - 12, x + 35, y + 4, 'sym');
    if (label) this.text(x + 25, y - 18, label, { anchor: 'middle', cls: 'val' });
    return [x + 50, y];
  }
  coil(x, y, ref, val) { // vertical coil, top pin (x, y), bottom (x, y + 60)
    this.line(x, y, x, y + 15); this.add(`<rect class="sym" x="${x - 12}" y="${y + 15}" width="24" height="30"/>`); this.line(x - 12, y + 45, x + 12, y + 15, 'sym'); this.line(x, y + 45, x, y + 60);
    this.text(x + 18, y + 28, ref, { cls: 'ref' }); this.text(x + 18, y + 41, val, { cls: 'val' });
    return [x, y + 60];
  }
  opto(x, y, ref, val) { // box at (x, y) 90 x 80; pins 1 A (left top), 2 K (left bottom), 4 C (right top), 3 E (right bottom)
    this.box(x, y, 90, 80, ref, val, 'ic');
    const ax = x + 25;
    this.line(x - 20, y + 20, ax, y + 20); this.line(ax, y + 20, ax, y + 30);
    this.add(`<polygon class="sym" points="${ax - 8},${y + 30} ${ax + 8},${y + 30} ${ax},${y + 44}"/>`); this.line(ax - 8, y + 44, ax + 8, y + 44, 'sym');
    this.line(ax, y + 44, ax, y + 60); this.line(x - 20, y + 60, ax, y + 60);
    this.add(`<polyline class="sym" points="${ax + 12},${y + 34} ${ax + 22},${y + 34}"/><polyline class="sym" points="${ax + 12},${y + 42} ${ax + 22},${y + 42}"/>`);
    const tx = x + 58;
    this.line(tx, y + 28, tx, y + 52, 'sym'); this.line(tx, y + 34, tx + 12, y + 24, 'sym'); this.line(tx, y + 46, tx + 12, y + 56, 'sym');
    this.line(tx + 12, y + 24, tx + 12, y + 20); this.line(tx + 12, y + 20, x + 110, y + 20);
    this.line(tx + 12, y + 56, tx + 12, y + 60); this.line(tx + 12, y + 60, x + 110, y + 60);
    this.text(x - 16, y + 16, '1', { cls: 'pnum' }); this.text(x - 16, y + 56, '2', { cls: 'pnum' });
    this.text(x + 100, y + 16, '4', { cls: 'pnum' }); this.text(x + 100, y + 56, '3', { cls: 'pnum' });
    return { a: [x - 20, y + 20], k: [x - 20, y + 60], c: [x + 110, y + 20], e: [x + 110, y + 60] };
  }
  edge(x, y, w, h, label) { // the controller board's edge
    this.add(`<rect class="edge" x="${x}" y="${y}" width="${w}" height="${h}"/>`);
    this.text(x + 8, y + 16, label, { cls: 'note' });
  }
  notes(x, y, lines, w = 520) {
    const h = lines.length * 16 + 14;
    this.add(`<rect class="notebox" x="${x}" y="${y}" width="${w}" height="${h}"/>`);
    lines.forEach((l, i) => this.text(x + 10, y + 20 + i * 16, l, { cls: i === 0 ? 'nhead' : 'note' }));
    return y + h;
  }
  svg() {
    const tb = `<g class="tb"><rect class="frame" x="10" y="10" width="${this.w - 20}" height="${this.h - 20}"/>
<rect class="tbox" x="${this.w - 530}" y="${this.h - 80}" width="520" height="70"/>
<line class="frame" x1="${this.w - 530}" y1="${this.h - 52}" x2="${this.w - 10}" y2="${this.h - 52}"/>
<text class="tbt" x="${this.w - 520}" y="${this.h - 60}">${esc(this.title)}</text>
<text class="note" x="${this.w - 520}" y="${this.h - 36}">TinyScan HVAC I/O interface · docs/HVAC_EXAMPLES.md</text>
<text class="note" x="${this.w - 520}" y="${this.h - 20}">Reference design, not certified: see the compliance notes</text>
<text class="note" x="${this.w - 20}" y="${this.h - 20}" text-anchor="end">Sheet ${this.no} of ${this.of}</text></g>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${this.w}" height="${this.h}" viewBox="0 0 ${this.w} ${this.h}" font-family="Helvetica, Arial, sans-serif">
<style>
.w{stroke:#000;stroke-width:1.6;fill:none}.sym{stroke:#000;stroke-width:1.6;fill:none}.fill{fill:#000}.dot{fill:#000}
.ic{fill:#fffbe6;stroke:#7a5c00;stroke-width:1.6}.mcu{fill:#eef4ff;stroke:#1f4e9e;stroke-width:1.8}.field{fill:#f2f2f2;stroke:#555;stroke-width:1.4}
.term{fill:#fff;stroke:#000;stroke-width:1.4}.flag{fill:#e8f4e8;stroke:#2e7d32;stroke-width:1.2}
.edge{fill:none;stroke:#1565c0;stroke-width:1.4;stroke-dasharray:8 5}.iso{stroke:#c62828;stroke-width:1.4;stroke-dasharray:4 4}
.notebox{fill:#fafafa;stroke:#999;stroke-width:1}.frame{fill:none;stroke:#333;stroke-width:1.5}.tbox{fill:#fff;stroke:#333;stroke-width:1.5}
.t{font-size:12px}.ref{font-size:11px;font-weight:bold}.val{font-size:11px;fill:#333}.net{font-size:11px;font-weight:bold;fill:#1b5e20}
.term{font-size:11px}.pnum{font-size:9px;fill:#7a5c00}.pname{font-size:10px;fill:#333}.note{font-size:11px;fill:#333}.nhead{font-size:12px;font-weight:bold}
.tbt{font-size:14px;font-weight:bold}.h{font-size:14px;font-weight:bold}
text.term{fill:#000;stroke:none}
</style>
<rect width="100%" height="100%" fill="#fff"/>
${this.el.join('\n')}
${tb}
</svg>
`;
  }
}

const N = 12; // sheets
const out = {};

// ---- 1 Power ---------------------------------------------------------------------
{
  const s = new Sheet(1500, 860, 'Power supply and protection', 1, N);
  s.text(30, 45, 'POWER: 24 V DC (NEC Class 2 / SELV) in, protected 24 V rail, 5 V for the MCU board', { cls: 'h' });
  // PS1
  s.box(40, 120, 150, 130, 'PS1', 'Mean Well HDR-30-24', 'field');
  s.text(115, 150, '24 V DC 1.5 A', { anchor: 'middle', cls: 'val' }); s.text(115, 166, 'NEC Class 2 / LPS', { anchor: 'middle', cls: 'val' });
  s.text(115, 182, 'UL 62368-1, CE', { anchor: 'middle', cls: 'val' });
  for (const [i, n] of ['L', 'N', 'PE'].entries()) { s.line(40, 200 + i * 15, 22, 200 + i * 15); s.text(46, 204 + i * 15, n, { cls: 'pname' }); }
  s.text(30, 270, 'Mains: by the panel builder,', { cls: 'note' }); s.text(30, 284, 'fused per the PSU datasheet', { cls: 'note' });
  s.line(190, 140, 250, 140); s.text(200, 135, '+V', { cls: 'pname' });
  s.line(190, 230, 250, 230); s.text(200, 225, '−V', { cls: 'pname' });
  s.edge(235, 70, 1230, 500, 'Controller board');
  s.term(250, 140, '', 'r'); s.term(250, 230, '', 'r'); s.term(250, 300, '', 'r');
  s.text(250, 125, 'J1-1 +24V', { anchor: 'middle', cls: 'term' }); s.text(250, 255, 'J1-2 0V', { anchor: 'middle', cls: 'term' }); s.text(250, 325, 'J1-3 FE', { anchor: 'middle', cls: 'term' });
  s.wire(256, 140, 280, 140);
  let p = s.fuse(280, 140, 'h', 'F1', '1 A T, UL 248-14');
  p = s.diode(p[0] + 20, 140, 'r', 'D1', 'SS34', 's'); s.wire(340, 140, 360, 140);
  // choke
  s.add('<rect class="sym" x="420" y="128" width="50" height="114" rx="4"/>');
  s.add('<path class="sym" d="M 420 140 q 6 -10 12 0 q 6 -10 12 0 q 6 -10 12 0 q 6 -10 14 0"/><path class="sym" d="M 420 230 q 6 10 12 0 q 6 10 12 0 q 6 10 12 0 q 6 10 14 0"/>');
  s.line(440, 160, 440, 210, 'sym'); s.line(450, 160, 450, 210, 'sym');
  s.text(445, 104, 'L1', { anchor: 'middle', cls: 'ref' }); s.text(445, 118, 'CM choke ≥ 1 A', { anchor: 'middle', cls: 'val' });
  s.wire(380, 140, 420, 140); s.wire(256, 230, 420, 230);
  s.wire(470, 140, 560, 140); s.wire(470, 230, 560, 230);
  s.dot(560, 140); s.dot(560, 230);
  s.diode(560, 230, 'u', 'D2', 'SMBJ33A', 'z', 90);
  s.wire(560, 140, 660, 140); s.dot(630, 140);
  s.cap(630, 140, 'v', 'C1', '100 µF 50 V', true, 90); s.wire(560, 230, 740, 230); s.dot(630, 230);
  s.dot(730, 140); s.cap(730, 140, 'v', 'C2', '1 µF 50 V', false, 90); s.dot(730, 230);
  s.wire(660, 140, 800, 140); s.dot(820, 140); s.pwr(820, 140, '+24V'); s.wire(740, 230, 800, 230); s.dot(800, 230);
  s.gnd(800, 230, '0V = GND');
  s.text(600, 290, 'The +24V rail feeds the relay coils, the op-amps of the', { cls: 'note' });
  s.text(600, 304, '0–10 V outputs, the contact wetting (F2) and the 4–20 mA', { cls: 'note' });
  s.text(600, 318, 'loop supplies (each with its own ~30 mA limiter).', { cls: 'note' });
  // buck
  s.wire(800, 140, 880, 140); s.dot(880, 140); s.cap(880, 140, 'v', 'C4', '1 µF 50 V', false, 90); s.wire(880, 230, 1150, 230);
  s.wire(880, 140, 950, 140);
  s.box(950, 115, 130, 80, 'U1', 'RECOM R-78E5.0-1.0');
  s.pin(950, 140, 'l', '1', '+Vin', 0); s.pin(1080, 140, 'r', '3', '+Vout', 0); s.line(1015, 195, 1015, 230); s.text(1019, 210, '2', { cls: 'pnum' }); s.text(1015, 188, 'GND', { anchor: 'middle', cls: 'pname' });
  s.dot(1015, 230);
  s.wire(1080, 140, 1300, 140); s.dot(1150, 140); s.cap(1150, 140, 'v', 'C3', '10 µF 25 V', false, 90); s.dot(1150, 230);
  s.dot(1230, 140); s.res(1230, 140, 'v', 'R1', '10 kΩ'); s.diode(1230, 200, 'd', 'LED1', 'green', 'led', 30); s.wire(1230, 230, 1150, 230);
  s.net(1300, 140, '+5V');
  // FE
  s.wire(256, 300, 330, 300); s.dot(330, 300); s.wire(330, 300, 330, 330); s.res(330, 330, 'v', 'R2', '1 MΩ'); s.wire(330, 390, 330, 410);
  s.wire(330, 300, 400, 300, 400, 330); s.cap(400, 330, 'v', 'C5', '4.7 nF 1 kV', false, 60); s.wire(400, 390, 400, 410, 330, 410);
  s.gnd(365, 410, '0V');
  s.text(250, 450, 'FE: functional earth to the DIN rail / panel earth bar.', { cls: 'note' });
  s.text(250, 464, 'Drains RF and ESD; not a protective earth (SELV device).', { cls: 'note' });
  // board power
  s.text(30, 610, 'MCU BOARD SUPPLY', { cls: 'h' });
  s.box(100, 650, 220, 120, 'A1', 'ESP32-C6 / ESP32-S3 DevKitC-1', 'mcu');
  s.wire(60, 680, 100, 680); s.net(60, 680, '+5V', 'l'); s.text(110, 684, '5V', { cls: 'pname' });
  s.wire(70, 720, 100, 720); s.gnd(70, 720); s.text(110, 724, 'G (GND)', { cls: 'pname' });
  s.wire(320, 750, 380, 750); s.net(380, 750, '3V3'); s.text(310, 754, '3V3 out', { anchor: 'end', cls: 'pname' });
  s.text(100, 800, 'Do not plug USB in while +5V is applied, unless the', { cls: 'note' }); s.text(100, 814, 'board has a diode (check your board revision).', { cls: 'note' });
  s.box(620, 650, 220, 120, 'A1', 'Raspberry Pi Pico / Pico 2', 'mcu');
  s.net(470, 680, '+5V', 'l'); s.wire(470, 680, 500, 680); s.diode(500, 680, 'r', 'D3', 'SS14', 's', 60); s.wire(560, 680, 620, 680); s.text(630, 684, 'VSYS (39)', { cls: 'pname' });
  s.wire(560, 720, 620, 720); s.gnd(580, 720); s.text(630, 724, 'GND (38)', { cls: 'pname' });
  s.wire(840, 750, 900, 750); s.net(900, 750, '3V3'); s.text(830, 754, '3V3(OUT) (36)', { anchor: 'end', cls: 'pname' });
  s.text(620, 800, 'D3 lets USB (VBUS) and +5V both be connected,', { cls: 'note' }); s.text(620, 814, 'as the Pico datasheet shows.', { cls: 'note' });
  s.notes(1000, 600, ['Notes', 'The board is SELV: 24 V DC from a Class 2 / LPS supply.', 'No mains on this board. Relay contacts switch 24 V AC', 'control circuits of listed equipment (UL 508A panel).', '3V3 load: pull-ups, clamps, buffers: about 20 mA.', 'Surge/EFT: F1, D2, L1 and C1 at the input (IEC 61000-4-4/5).', 'Keep L1 and D2 at J1; C2, C4 close to U1.'], 440);
  out['hvac-power'] = s;
}

// ---- 2 Digital input ----------------------------------------------------------------
{
  const s = new Sheet(1500, 760, 'Contact input channel DIn (one per input)', 2, N);
  s.text(30, 45, 'DIGITAL INPUT: dry contact wetted from 24 V, optocoupler to the GPIO (true = contact closed)', { cls: 'h' });
  s.box(40, 150, 175, 200, '', '', 'field'); s.text(115, 140, 'Field (≤ 30 m cable)', { anchor: 'middle', cls: 'val' });
  s.contact(115, 200, 'v', ''); s.text(132, 230, 'contact', { cls: 'val' }); s.text(132, 244, '(NO, or NC', { cls: 'val' }); s.text(132, 258, 'for safeties)', { cls: 'val' });
  s.wire(115, 200, 115, 180, 240, 180); s.wire(115, 250, 115, 290, 240, 290);
  s.edge(225, 80, 1240, 470, 'Controller board');
  s.term(240, 180, '', 'r'); s.text(240, 167, 'Jn-1 24V (wetting)', { anchor: 'middle', cls: 'term' });
  s.term(240, 290, '', 'r'); s.text(240, 315, 'Jn-2 DIn', { anchor: 'middle', cls: 'term' });
  // wetting supply
  s.wire(246, 180, 300, 180); s.ptc(300, 180, 'h', 'F2', 'MF-R020 (shared)', 80); s.wire(380, 180, 420, 180); s.net(420, 180, '+24V');
  s.text(300, 215, 'one PTC for all inputs\' wetting terminals', { cls: 'note' });
  // input side
  s.wire(246, 290, 330, 290); s.dot(330, 290); s.diode(330, 380, 'u', 'D10', 'SMAJ33A', 'z', 90); s.wire(330, 380, 330, 400); s.gnd(330, 400, '0V');
  s.res(330, 290, 'h', 'R10', '4.7 kΩ 1206', 100); s.wire(430, 290, 480, 290);
  const o = s.opto(620, 270, 'U10', 'LTV-817 (5 kV, UL 1577)');
  s.wire(480, 290, 600, 290);
  s.wire(480, 290, 480, 300); s.res(480, 300, 'v', 'R11', '22 kΩ', 60); s.wire(480, 360, 480, 380); s.dot(480, 380); s.dot(480, 290);
  s.wire(555, 290, 555, 300); s.diode(555, 370, 'u', 'D11', '1N4148W', 'd', 70); s.wire(555, 370, 555, 380);
  s.wire(480, 380, 600, 380); s.dot(555, 290); s.dot(555, 380); s.wire(600, 330, 600, 380);
  s.wire(480, 380, 480, 410); s.gnd(480, 410, '0V');
  s.line(675, 255, 675, 365, 'iso'); s.text(679, 252, 'creepage ≥ 5 mm', { cls: 'note' });
  // output side
  s.wire(730, 290, 860, 290); s.dot(860, 290);
  s.wire(730, 330, 760, 330, 760, 400); s.gnd(760, 400);
  s.wire(860, 290, 860, 270); s.res(860, 210, 'v', 'R12', '10 kΩ', 60); s.wire(860, 210, 860, 195); s.pwr(860, 195, '3V3');
  s.wire(860, 290, 860, 300); s.cap(860, 300, 'v', 'C10', '100 nF', false, 60); s.wire(860, 360, 860, 400); s.gnd(860, 400);
  s.res(860, 290, 'h', 'R13', '1 kΩ', 100); s.wire(960, 290, 1020, 290); s.net(1020, 290, 'DIn → GPIO');
  s.notes(30, 580, ['How it works', 'Contact closed: about 5 mA through the LED, the transistor pulls the GPIO low:', 'the firmware reads true (internal pull-up plus R12). Open: R12 pulls high.', 'R11 keeps leakage of solid-state outputs and long cables below the LED threshold.', 'D10 clamps surges and ESD (IEC 61000-4-2/-4/-5); R10 limits the current into it.'], 620);
  s.notes(700, 580, ['Notes', 'The optocoupler gives noise and surge immunity. The 0V and GND are one net', '(SELV, one supply); for true isolation feed the wetting from a separate supply.', 'NC safety contacts (fire, freeze, trips) use the same channel: open = trip.', 'ESP32 boards: never wire a field contact to the BOOT pin (DI4).'], 600);
  out['hvac-di'] = s;
}

// ---- 3 Relay output ------------------------------------------------------------------
{
  const s = new Sheet(1500, 1000, 'Relay output channels DO0–DO7', 3, N);
  s.text(30, 45, 'RELAY OUTPUTS: 8-channel driver, 24 V relays with reinforced insulation, contacts to the equipment\'s 24 V AC control circuits', { cls: 'h' });
  s.edge(20, 70, 1050, 740, 'Controller board');
  const ux = 170, uy = 330;
  s.box(ux, uy, 140, 330, 'U20', 'TBD62083APG');
  const outY = [];
  for (let i = 0; i < 8; i++) {
    const y = uy + 30 + i * 36;
    s.pin(ux, y, 'l', String(i + 1), `IN${i + 1}`, 40); s.net(ux - 40, y, `DO${i}`, 'l');
    s.pin(ux + 140, y, 'r', String(18 - i), `OUT${i + 1}`, 40); outY.push(y);
  }
  s.pin(ux, uy + 315, 'l', '9', 'GND', 40); s.wire(ux - 40, uy + 315, ux - 40, uy + 330); s.gnd(ux - 40, uy + 330);
  s.line(ux + 125, uy, ux + 125, uy - 40); s.text(ux + 129, uy - 6, '10 COM', { cls: 'pnum' }); s.pwr(ux + 125, uy - 40, '+24V');
  s.cap(60, 720, 'v', 'C20', '100 nF', false, 40); s.wire(60, 720, 60, 712); s.pwr(60, 712, '+24V'); s.gnd(60, 760);
  s.text(90, 790, 'U20: COM (pin 10) to +24V enables its clamp diodes; unused inputs to GND.', { cls: 'note' });
  // relay coils K20..K23 on OUT1..OUT4 (each OUT goes right, then up to its coil: no crossings)
  const cols = [470, 620, 770, 920];
  cols.forEach((x, i) => {
    const k = 20 + i;
    s.wire(ux + 180, outY[i], x, outY[i], x, 270);
    s.coil(x, 210, `K${k}`, 'G2RL-1A DC24'); s.dot(x, 210); s.dot(x, 270);
    s.wire(x, 210, x, 190); s.pwr(x, 190, '+24V');
    s.wire(x, 210, x - 45, 210); s.diode(x - 45, 210, 'd', '', '', 'led', 30); s.res(x - 45, 240, 'v', '', '', 30); s.wire(x - 45, 270, x, 270);
    s.text(x - 52, 182, `LD${k} + R${k} 4.7k`, { anchor: 'middle', cls: 'val' });
  });
  for (let i = 4; i < 8; i++) { s.net(ux + 180, outY[i], `to K${20 + i} (same)`, 'r'); }
  // contacts
  s.text(450, 520, 'Contacts (same relays, shown apart):', { cls: 'nhead' });
  cols.forEach((x, i) => {
    const k = 20 + i, y0 = 560;
    s.term(x, y0, `DO${i} C`, 'l'); s.wire(x, y0 + 6, x, y0 + 20); s.dot(x, y0 + 20);
    s.contact(x, y0 + 20, 'v', ''); s.text(x + 8, y0 + 50, `K${k}`, { cls: 'ref' });
    s.dot(x, y0 + 70); s.wire(x, y0 + 70, x, y0 + 84); s.term(x, y0 + 90, `DO${i} NO`, 'l');
    s.wire(x, y0 + 20, x + 45, y0 + 20, x + 45, y0 + 25); s.res(x + 45, y0 + 25, 'v', '', '', 40); s.wire(x + 45, y0 + 65, x + 45, y0 + 70, x, y0 + 70);
    s.text(x + 55, y0 + 42, `RV${k}`, { cls: 'ref' }); s.text(x + 55, y0 + 56, 'S07K30', { cls: 'val' });
  });
  s.text(450, 700, 'K: 5 kV / 8 mm coil–contact (reinforced, EN 60730-1). RV: S07K275 if a contact switches 230 V AC.', { cls: 'note' });
  s.text(450, 716, 'Each contact has its own C terminal: no shared commons between equipment circuits.', { cls: 'note' });
  // field: typical load
  s.text(1080, 110, 'Field: typical load (in the equipment)', { cls: 'nhead' });
  s.box(1170, 160, 140, 50, 'T1', '24 V AC control transformer', 'field'); s.text(1240, 190, 'Class 2', { anchor: 'middle', cls: 'val' });
  s.text(1186, 224, 'X1', { cls: 'pname' }); s.text(1286, 224, 'X2', { cls: 'pname' });
  s.wire(1200, 210, 1200, 230); s.fuse(1200, 230, 'v', 'F', '2 A', 60); s.wire(1200, 290, 1200, 330, 1116, 330);
  s.term(1110, 330, 'DOn C', 'l'); s.term(1110, 420, 'DOn NO', 'l');
  s.wire(1116, 420, 1280, 420); s.dot(1280, 420); s.coil(1280, 420, 'KM', 'contactor'); s.dot(1280, 480);
  s.wire(1280, 420, 1360, 420); s.cap(1360, 420, 'v', 'RC', '100 Ω + 100 nF', false, 60); s.wire(1360, 480, 1280, 480);
  s.wire(1280, 480, 1280, 510, 1420, 510, 1420, 230, 1290, 230, 1290, 210);
  s.text(1080, 550, 'RC snubber at the contactor coil (or the', { cls: 'note' }); s.text(1080, 564, 'suppressor module the contactor maker sells).', { cls: 'note' });
  s.notes(1080, 600, ['2-pole variant (chiller2 on Pico)', 'K22/K23 are G2RL-2 DC24: one pole starts the', 'chilled water pump, the other the condenser', 'water pump of the same chiller.'], 380);
  s.notes(20, 830, ['Notes', 'Contacts are rated 250 V AC, but on this board use them for SELV / Class 2 (24 V AC) control circuits only.', 'Switching mains needs a separate, listed relay or contactor in the equipment or panel (UL 508A, EN 61439).', 'Relays are off at power-up and while the MCU boots (U20 input pull-downs); off is the safe state.'], 900);
  out['hvac-do'] = s;
}

// ---- 4 Analog input --------------------------------------------------------------------
{
  const s = new Sheet(1500, 900, '4–20 mA input channel AIn and potentiometer input', 4, N);
  s.text(30, 45, '4–20 mA INPUT: current-limited loop supply, 100 Ω shunt (0.4–2.0 V), filter and clamp to the ADC', { cls: 'h' });
  s.box(40, 170, 160, 220, '', '', 'field'); s.text(120, 160, 'Field: 2-wire transmitter', { anchor: 'middle', cls: 'val' });
  s.add('<circle class="sym" cx="120" cy="280" r="34"/>'); s.text(120, 276, 'TT / PT', { anchor: 'middle', cls: 'ref' }); s.text(120, 292, '4–20 mA', { anchor: 'middle', cls: 'val' });
  s.wire(120, 246, 120, 230, 200, 230, 200, 260, 260, 260); s.wire(120, 314, 120, 360, 260, 360);
  s.text(126, 235, '+', { cls: 'ref' }); s.text(126, 330, '−', { cls: 'ref' });
  s.text(40, 420, 'STP cable, shield to FE at the', { cls: 'note' }); s.text(40, 434, 'controller end only', { cls: 'note' });
  s.edge(245, 70, 1220, 520, 'Controller board');
  s.term(260, 260, '', 'r'); s.text(260, 246, 'Jn-1 +24V loop', { anchor: 'middle', cls: 'term' });
  s.term(260, 360, '', 'r'); s.text(260, 385, 'Jn-2 AIn', { anchor: 'middle', cls: 'term' });
  // loop supply current limiter: Q30 passes, Q31 takes its base drive when R31 drops 0.65 V
  s.wire(266, 260, 330, 260); s.dot(330, 260); s.diode(330, 320, 'u', 'D30', 'SMAJ30A', 'z', 60); s.gnd(330, 320, '0V');
  s.wire(330, 260, 604, 260);
  const q1 = s.npn(640, 160, 'Q30', 'BCP56', true);
  s.wire(q1.c[0], q1.c[1], q1.c[0], 110); s.pwr(q1.c[0], 110, '+24V');
  s.wire(q1.e[0], q1.e[1], q1.e[0], 200); s.dot(604, 200);
  s.res(604, 200, 'v', 'R31', '22 Ω', 60); s.dot(604, 260);
  s.wire(640, 160, 720, 160); s.dot(720, 160); s.res(720, 90, 'v', 'R30', '4.7 kΩ', 70); s.pwr(720, 90, '+24V');
  const q2 = s.npn(660, 230, 'Q31', 'BC846B');
  s.wire(660, 230, 640, 230, 640, 200, 604, 200);
  s.wire(q2.c[0], q2.c[1], q2.c[0], 180, 720, 180, 720, 160);
  s.wire(q2.e[0], q2.e[1], q2.e[0], 260, 604, 260);
  s.text(760, 214, 'Limit ≈ 0.65 V / 22 Ω ≈ 30 mA: a shorted', { cls: 'note' }); s.text(760, 228, 'loop or transmitter cannot overheat', { cls: 'note' }); s.text(760, 242, 'R32 or the cable.', { cls: 'note' });
  // transmitter + terminal at y 260; - terminal (AIn) at y 360
  // signal side
  s.wire(266, 360, 640, 360); s.dot(450, 360); s.diode(450, 450, 'u', 'D31', 'SMAJ30A', 'z', 90); s.wire(450, 450, 450, 460); s.gnd(450, 460, '0V');
  s.dot(640, 360); s.res(640, 360, 'v', 'R32', '100 Ω 0.1 % 25 ppm', 80); s.wire(640, 440, 640, 460); s.gnd(640, 460, 'AGND');
  s.res(640, 360, 'h', 'R33', '10 kΩ', 120); s.wire(760, 360, 900, 360); s.dot(820, 360); s.dot(900, 360);
  s.cap(820, 360, 'v', 'C30', '100 nF', false, 80); s.wire(820, 440, 820, 460); s.gnd(820, 460, 'AGND');
  // BAT54S
  s.wire(900, 360, 900, 330); s.diode(900, 330, 'u', '', '', 's', 50); s.wire(900, 280, 900, 270); s.pwr(900, 270, '3V3');
  s.diode(900, 410, 'u', 'D32', 'BAT54S', 's', 50); s.wire(900, 410, 900, 460); s.gnd(900, 460, 'AGND');
  s.text(910, 300, '(one package:', { cls: 'note' }); s.text(910, 314, ' 3 = common)', { cls: 'note' });
  s.wire(900, 360, 1020, 360); s.net(1020, 360, 'AIn → ADC');
  s.text(560, 520, '4 mA = 0.40 V, 20 mA = 2.00 V, 3.6 mA (fault) = 0.36 V. Counts per board: see the board tables.', { cls: 'note' });
  // potentiometer
  s.text(30, 582, 'POTENTIOMETER INPUT (fcu setpoint knob)', { cls: 'h' });
  s.box(40, 640, 150, 160, '', '', 'field'); s.text(115, 632, 'Field: 10 kΩ pot', { anchor: 'middle', cls: 'val' });
  s.res(115, 660, 'v', '', '', 120); s.text(60, 704, 'RP', { cls: 'ref' }); s.text(48, 718, '10 kΩ', { cls: 'val' }); s.wire(115, 660, 115, 650, 260, 650); s.wire(115, 780, 115, 790, 260, 790);
  s.add('<polygon class="fill" points="128,720 140,714 140,726"/>'); s.wire(140, 720, 260, 720);
  s.term(260, 650, 'REF', 'r'); s.term(260, 720, 'AIn', 'r'); s.term(260, 790, '0V', 'r');
  s.edge(245, 610, 900, 230, '');
  s.wire(266, 650, 340, 650); s.res(340, 650, 'h', 'R34', '470 Ω', 80); s.wire(420, 650, 460, 650); s.pwr(460, 650, '3V3');
  s.wire(266, 720, 520, 720); s.dot(330, 720); s.diode(330, 790, 'u', 'D33', 'SMAJ5.0A', 'z', 70); s.gnd(330, 790);
  s.res(520, 720, 'h', 'R35', '10 kΩ', 100); s.wire(620, 720, 760, 720); s.dot(680, 720); s.cap(680, 720, 'v', 'C31', '100 nF', false, 60); s.gnd(680, 780);
  s.text(700, 700, 'D34 BAT54S to 3V3 / GND as above', { cls: 'note' });
  s.net(760, 720, 'AIn → ADC');
  s.wire(266, 790, 300, 790, 300, 810); s.gnd(300, 810);
  s.notes(1180, 600, ['Notes', 'AGND: the shunts\' returns run to the MCU', 'board\'s GND in a star (Pico: AGND, pin 33).', '3-wire / 4-wire transmitters: power from', '+24V loop, signal to AIn, 0V to J1-2.', '0–10 V transmitters: replace R32 with a', '27 kΩ / 10 kΩ divider (see WIRING.md) and', 'set RAW_ZERO 0, RAW_FAULT −1.'], 300);
  out['hvac-ai'] = s;
}

// ---- 5 Analog output --------------------------------------------------------------------
{
  const s = new Sheet(1500, 760, '0–10 V output channel AOn (from AO or PWM slots)', 5, N);
  s.text(30, 45, '0–10 V OUTPUT: 1 kHz PWM, Schmitt buffer, 2-pole RC filter, op-amp gain 3.05 from +24V', { cls: 'h' });
  s.edge(20, 70, 1150, 470, 'Controller board');
  s.net(130, 260, 'AOn/PWMn', 'l'); s.text(40, 290, '(GPIO)', { cls: 'note' });
  s.buffer(130, 260, 'U40A', 'SN74LVC2G17', '1', '6');
  s.text(150, 310, 'VCC 5 = 3V3, GND 2', { cls: 'pnum' });
  s.wire(200, 260, 230, 260); s.res(230, 260, 'h', 'R40', '10 kΩ'); s.dot(290, 260); s.cap(290, 260, 'v', 'C40', '1 µF X7R', false, 70); s.gnd(290, 330);
  s.res(290, 260, 'h', 'R41', '10 kΩ'); s.dot(350, 260); s.cap(350, 260, 'v', 'C41', '1 µF X7R', false, 70); s.gnd(350, 330);
  s.wire(350, 260, 440, 260);
  const u = s.opamp(440, 280, 'U41A', 'LM2904B');
  s.wire(u.vp[0], u.vp[1], u.vp[0], 200); s.pwr(u.vp[0], 200, '+24V');
  s.wire(u.vp[0], 215, 560, 215); s.cap(560, 215, 'v', 'C42', '100 nF', false, 40); s.gnd(560, 255);
  s.wire(u.vn[0], u.vn[1], u.vn[0], 340); s.gnd(u.vn[0], 340);
  s.wire(u.n[0], u.n[1], 420, u.n[1], 420, 400); s.dot(420, 400);
  s.res(420, 400, 'v', 'R43', '9.76 kΩ 0.1 %', 60); s.gnd(420, 460);
  s.wire(420, 400, 420, 380); s.wire(420, 380, 420, 380);
  s.wire(420, 400, 540, 400); s.res(540, 400, 'h', 'R42', '20.0 kΩ 0.1 %', 80); s.wire(620, 400, 640, 400, 640, 280);
  s.wire(u.o[0], u.o[1], 680, 280); s.dot(640, 280);
  s.res(680, 280, 'h', 'R44', '100 Ω'); s.wire(740, 280, 820, 280); s.dot(820, 280);
  s.diode(820, 370, 'u', 'D40', 'SMAJ15A', 'z', 90); s.gnd(820, 370);
  s.wire(820, 280, 1150, 280); s.term(1150, 280, '', 'r'); s.text(1150, 266, 'Jn-1 AOn', { anchor: 'middle', cls: 'term' });
  s.wire(1050, 360, 1150, 360); s.gnd(1050, 360); s.term(1150, 360, '', 'r'); s.text(1150, 385, 'Jn-2 0V', { anchor: 'middle', cls: 'term' });
  s.box(1250, 230, 180, 170, '', '', 'field'); s.text(1340, 222, 'Field: actuator or VFD', { anchor: 'middle', cls: 'val' });
  s.wire(1156, 280, 1260, 280); s.text(1270, 284, 'Y (0–10 V), Ri ≥ 1 kΩ', { cls: 'pname' });
  s.wire(1156, 360, 1260, 360); s.text(1270, 364, 'M / ⊥ (common)', { cls: 'pname' });
  s.text(1260, 320, 'own 24 V AC/DC supply', { cls: 'val' });
  s.text(700, 430, 'Gain = 1 + R42 / R43 = 3.05: 3.3 V (100 %) → 10.06 V', { cls: 'note' });
  s.text(700, 444, 'Ripple at 1 kHz below 2 mV; settles in about 60 ms', { cls: 'note' });
  s.notes(30, 560, ['How it works', 'The PWM duty (0..1000) is averaged by R40/C40, R41/C41 and amplified by U41.', 'U40 isolates the GPIO from the filter: on the ESP32-C6 the PWM pins (GPIO4/5)', 'are strapping pins and must not see a load at reset. Accuracy follows the', '3V3 rail (±2 %); for better, power U40 from a 3.0 V reference and set gain 3.33.'], 620);
  s.notes(700, 560, ['Notes', '2–10 V actuators: set AO_ZERO = 200 in the program.', 'U41 output is short-circuit protected; R44 isolates cable capacitance.', 'Actuators with their own 24 V AC: join only the signal common (M) to 0V,', 'never the 24 V AC hot side.'], 520);
  out['hvac-ao'] = s;
}

// ---- 6..8 Board connections ----------------------------------------------------------
const boardSheet = (key, no) => {
  const b = BOARDS[key];
  const s = new Sheet(1500, 920, `${b.board}: connections`, no, N);
  s.text(30, 45, `MCU BOARD: ${b.board}, plugged into female headers on the interface board`, { cls: 'h' });
  const rows = [];
  for (const kind of ['DI', 'DO', 'AI', 'AO', 'PWM']) b.pins[kind].forEach((pin, i) => rows.push([kind, `${kind}${i}`, pin]));
  const left = rows.filter((r) => r[0] === 'DI' || r[0] === 'AI'), right = rows.filter((r) => r[0] !== 'DI' && r[0] !== 'AI');
  const h = Math.max(left.length, right.length) * 34 + 140;
  s.box(560, 110, 300, h, 'A1', b.board, 'mcu');
  const dest = { DI: 'sheet 2', DO: 'sheet 3 (U20 IN)', AI: 'sheet 4', AO: 'sheet 5', PWM: 'sheet 5 (as AO)' };
  left.forEach(([kind, slot, pin], i) => {
    const y = 160 + i * 34; const p = s.pin(560, y, 'l', '', pin, 120);
    s.net(p[0], y, slot, 'l'); s.text(p[0] - 90, y + 4, dest[kind], { anchor: 'end', cls: 'note' });
  });
  right.forEach(([kind, slot, pin], i) => {
    const y = 160 + i * 34; const p = s.pin(860, y, 'r', '', pin, 120);
    const usedLed = key === 'pico' && slot === 'DO7';
    s.net(p[0], y, usedLed ? 'DO7 (on-board LED only)' : slot, 'r');
    if (!usedLed) s.text(p[0] + 100, y + 4, dest[kind], { cls: 'note' });
  });
  const yb = 110 + h - 70;
  const pw = key === 'pico' ? [['VSYS (39)', '+5V via D3 (sheet 1)'], ['GND (3, 8, 13, 18, 23, 28, 38)', 'GND'], ['3V3(OUT) (36)', '3V3'], ['AGND (33)', 'AGND (sheet 4)']]
    : [['5V', '+5V (sheet 1)'], ['G (GND)', 'GND'], ['3V3', '3V3']];
  pw.forEach(([pin, net], i) => { s.text(575, yb + i * 16 - 30, `${pin} → ${net}`, { cls: 'pname' }); });
  const notes = key === 'pico' ? [
    'Notes', 'Pico and Pico 2 have the same pinout and use the same allocation.', 'Header pin numbers in brackets. No pin is 5 V tolerant.',
    'GP25 (DO7) is the on-board LED: rtu uses it as its maintenance lamp.', 'Not used: GP0/GP1 (UART), GP17, GP22, RUN (add a reset button if wanted).',
    'ADC reference = 3V3: 4–20 mA counts 121 (4 mA) to 606 (20 mA).', 'Pico W / Pico 2 W: radio inside: RED / FCC apply (see the compliance notes).',
  ] : [
    'Notes', `Not wired: DI4 (BOOT button, ${key === 'esp32c6' ? 'GPIO9' : 'GPIO0'}: a closed contact at reset starts the bootloader),`,
    `AO2–AO4 (on-board RGB LED, ${key === 'esp32c6' ? 'GPIO8' : 'GPIO38/48'}).`,
    key === 'esp32c6' ? 'GPIO4/5 (PWM0/1) are strapping pins: buffered by U40 (sheet 5).' : 'GPIO39/40 (AO0/1) are JTAG pins: fine unless you debug over JTAG.',
    'ADC1 only (the firmware uses it); full scale about 3.1 V: calibrate RAW_ZERO / RAW_FULL.',
    'The module (ESP32-xx-WROOM / MINI) has Wi-Fi/BLE: keep 15 mm of copper-free', 'area around its antenna; RED and FCC apply even if the radio is unused.',
  ];
  s.notes(40, 110 + h + 30, notes, 760);
  out[`hvac-board-${key}`] = s;
};
boardSheet('esp32c6', 6); boardSheet('esp32s3', 7); boardSheet('pico', 8);

// ---- 9..12 Field wiring per application ------------------------------------------------
const fieldSheet = (app, no) => {
  const a = APPS[app];
  const ins = a.points.filter((p) => p.kind === 'DI' || p.kind === 'AI' || p.kind === 'POT');
  const outs = a.points.filter((p) => p.kind === 'DO' || p.kind === 'AO');
  const rowH = 46, h = Math.max(ins.length, outs.length) * rowH + 260;
  const s = new Sheet(1600, Math.max(h + 150, 760), `${a.title}: field wiring`, no, N);
  s.text(30, 45, `FIELD WIRING: ${a.title} (terminals named by point; the slot per board is in the allocation table)`, { cls: 'h' });
  const cx = 640, cw = 320, top = 90;
  s.box(cx, top, cw, Math.max(ins.length, outs.length) * rowH + 40, 'A1', 'TinyScan HVAC controller', 'mcu');
  ins.forEach((p, i) => {
    const y = top + 40 + i * rowH;
    s.term(cx, y - 8, '', 'r'); s.term(cx, y + 8, '', 'r');
    const t = p.kind === 'DI' ? ['24V', p.name] : p.kind === 'AI' ? ['+24V', p.name] : ['REF', p.name];
    s.text(cx + 12, y - 4, t[0], { cls: 'pname' }); s.text(cx + 12, y + 12, `${t[1]} (${p.kind === 'POT' ? 'AI' : p.kind})`, { cls: 'pname' });
    // device
    const dx = 40, dw = 400;
    s.box(dx, y - 18, dw, 36, '', '', 'field'); s.text(dx + 8, y + 4, p.device, { cls: 'val' });
    s.wire(dx + dw, y - 8, cx - 6, y - 8); s.wire(dx + dw, y + 8, cx - 6, y + 8);
    s.text(dx + dw + 10, y - 12, p.kind === 'DI' ? (/, NC/.test(p.device) ? 'NC contact' : 'contact') : p.kind === 'AI' ? '2-wire 4–20 mA, STP' : '3-core + 0V, STP', { cls: 'note' });
  });
  outs.forEach((p, i) => {
    const y = top + 40 + i * rowH, x = cx + cw;
    s.term(x, y - 8, '', 'l'); s.term(x, y + 8, '', 'l');
    s.text(x - 12, y - 4, p.kind === 'DO' ? `${p.name} C` : p.name, { anchor: 'end', cls: 'pname' });
    s.text(x - 12, y + 12, p.kind === 'DO' ? 'NO (DO)' : '0V (AO)', { anchor: 'end', cls: 'pname' });
    const dx = 1140, dw = 420;
    s.box(dx, y - 18, dw, 36, '', '', 'field'); s.text(dx + 8, y + 4, p.device, { cls: 'val' });
    s.wire(x + 6, y - 8, dx, y - 8); s.wire(x + 6, y + 8, dx, y + 8);
    s.text(x + 20, y - 12, p.kind === 'DO' ? 'relay contact, 24 V AC' : '0–10 V, STP', { cls: 'note' });
  });
  const yb = top + Math.max(ins.length, outs.length) * rowH + 70;
  const per = Object.entries(VARIANTS[app]).map(([k, v]) => `${BOARDS[k].title}: ${v.rating === 'no' ? 'not supported' : v.summary}.`);
  const wrap = (t, n = 92) => { const r = []; let l = ''; for (const w of t.split(' ')) { if ((l + ' ' + w).trim().length > n) { r.push(l); l = '  ' + w; } else l = (l + ' ' + w).trimStart(); } return [...r, l]; };
  s.notes(950, yb, ['Per board (see the allocation table)', ...per.flatMap((t) => wrap(t))], 610);
  s.notes(40, yb, ['Cables and segregation', 'Analog (AI, AO): shielded twisted pair 0.5–1.0 mm² (20–18 AWG), shield to FE at the controller only.', 'Contacts (DI): 0.5–1.0 mm²; relay outputs: 1.0–1.5 mm², rated for the control voltage.', 'Class 2 / SELV wiring apart from mains and Class 1 wiring (NEC 725, IEC 60364): separate ducts or barriers.', 'Field safeties (fire, freeze, trips) must also act through the equipment\'s own hard-wired circuits.'], 890);
  void per;
  out[`hvac-field-${app}`] = s;
};
['ahu_opt', 'rtu', 'fcu', 'chiller2'].forEach((app, i) => fieldSheet(app, 9 + i));

export function sheets() { return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.svg()])); }

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [k, v] of Object.entries(sheets())) writeFileSync(join(ROOT, 'docs/wiring', `${k}.svg`), v);
  console.log(`wrote ${Object.keys(out).length} sheets to docs/wiring/`);
}
void VARIANTS; void channels;
