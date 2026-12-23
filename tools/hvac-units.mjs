#!/usr/bin/env node
// Switch an HVAC example (ahu_opt, rtu, fcu, chiller2) between SI and I-P
// units. Each setting in those programs is written
//
//   const SAT_MIN = 12.8   // °C   [IP: 55.0 °F]   ...
//
// so the I-P version is the same program with IMPERIAL = true and every
// value replaced by its [IP: ...] value. Usage:
//
//   node tools/hvac-units.mjs ide/examples/rtu.tsn --ip > rtu_ip.tsn
//   node tools/hvac-units.mjs rtu_ip.tsn --si > rtu.tsn
//   node tools/hvac-units.mjs ide/examples/rtu.tsn --check
//
// --check lists every pair and whether the two values agree (the tests run
// the same check). Without node: set IMPERIAL = true by hand and copy each
// [IP: ...] value over the value in front of it.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// const NAME = value  // SIunit  [IP: value IPunit]
const SETTING = /^(\s*const\s+(\w+)\s*=\s*)(-?\d+(?:\.\d+)?)(\s*\/\/\s*(\S+)\s+\[(SI|IP):\s*(-?\d+(?:\.\d+)?)\s*([^\]]*)\])/;

// unit pairs: SI -> I-P conversion, and the tolerance of the pair (the I-P
// values are the round numbers designers use, as in Guideline 36's tables)
const PAIRS = {
  '°C': { ip: '°F', f: (x) => x * 1.8 + 32, tol: (a, b) => Math.abs(a - b) <= 1.0 },
  K: { ip: '°F', f: (x) => x * 1.8, tol: (a, b) => Math.abs(a - b) <= 0.15 },
  Pa: { ip: 'inWC', f: (x) => x / 249.0889, tol: (a, b) => Math.abs(a - b) <= Math.max(0.001, 0.06 * Math.abs(b)) },
  'min/K': { ip: 'min/°F', f: (x) => x / 1.8, tol: (a, b) => Math.abs(a - b) <= 0.03 * Math.abs(b) },
  kW: { ip: 'tons', f: (x) => x / 3.51685, tol: (a, b) => Math.abs(a - b) <= 0.01 * Math.abs(b) + 0.1 },
  'L/s': { ip: 'gpm', f: (x) => x * 15.8503, tol: (a, b) => Math.abs(a - b) <= 0.01 * Math.abs(b) + 0.1 },
  ppm: { ip: 'ppm', f: (x) => x, tol: (a, b) => a === b },
  '%': { ip: '%', f: (x) => x, tol: (a, b) => a === b },
};

// every setting with both values: { name, si, siUnit, ip, ipUnit, ok }
export function settings(src) {
  const out = [];
  for (const line of src.split('\n')) {
    const m = SETTING.exec(line);
    if (!m) continue;
    const [, , name, val, , unit, tag, other, otherUnit] = m;
    // in an I-P file the value in front is I-P and the bracket holds [SI: ...]
    const si = tag === 'IP' ? +val : +other, ip = tag === 'IP' ? +other : +val;
    const siUnit = tag === 'IP' ? unit : otherUnit.trim().split(/\s+/)[0];
    const ipUnit = tag === 'IP' ? otherUnit.trim().split(/\s+/)[0] : unit;
    const p = PAIRS[siUnit];
    out.push({ name, si, siUnit, ip, ipUnit, ok: !!p && p.ip === ipUnit && p.tol(p.f(si), ip) });
  }
  return out;
}

// the program in I-P (to = 'ip') or SI (to = 'si') units; column widths are kept
const PARTS = /^(\s*const\s+\w+\s*=\s*)(-?\d+(?:\.\d+)?)(\s*)\/\/(\s*)(\S+)(\s+)\[(SI|IP):(\s*)(-?\d+(?:\.\d+)?)(\s*)(\S+)\](.*)$/;
const fit = (s, n) => s + ' '.repeat(Math.max(1, n - s.length));
export function convert(src, to) {
  const ip = to === 'ip';
  return src.split('\n').map((line) => {
    const m = PARTS.exec(line);
    if (m) {
      const [, head, val, gap, sp1, unit, gap2, tag, sp2, other, sp3, otherUnit, rest] = m;
      if ((tag === 'IP') !== ip) return line; // already in the units asked for
      return `${head}${fit(other, val.length + gap.length)}//${sp1}${fit(otherUnit, unit.length + gap2.length)}[${ip ? 'SI' : 'IP'}:${sp2}${val}${sp3}${unit}]${rest}`;
    }
    return line.replace(/^(\s*const\s+IMPERIAL\s*=\s*)(true|false)/, `$1${ip}`);
  }).join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [file, opt] = process.argv.slice(2);
  if (!file || !['--ip', '--si', '--check'].includes(opt)) {
    console.error('usage: node tools/hvac-units.mjs <program.tsn> --ip | --si | --check');
    process.exit(2);
  }
  const src = readFileSync(file, 'utf8');
  if (opt === '--check') {
    const s = settings(src);
    for (const x of s) console.log(`${x.ok ? 'ok ' : 'BAD'} ${x.name.padEnd(12)} ${x.si} ${x.siUnit} = ${x.ip} ${x.ipUnit}`);
    process.exit(s.every((x) => x.ok) ? 0 : 1);
  }
  process.stdout.write(convert(src, opt.slice(2)));
}
