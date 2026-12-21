// Seed corpora from the example programs, so the fuzzers start from valid
// images (image fuzzer) and from complete uploads (link fuzzer).
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { compile } from '../../ide/js/compiler.js';
const here = new URL('.', import.meta.url).pathname;
const board = { name: 'fuzz', DI: 3, DO: 3, AI: 2, AO: 2, PWM: 2 };
mkdirSync(here + 'corpus/image', { recursive: true });
mkdirSync(here + 'corpus/link', { recursive: true });
const srcs = readdirSync(here + '../../ide/examples').filter((f) => f.endsWith('.tsn'))
  .map((f) => readFileSync(here + '../../ide/examples/' + f, 'utf8'));
srcs.push('program t\ncycle 1ms\nvar a = 1\ntimer t1\nloop\n  a = a * 3 + 1\n  if ton(t1, a > 0, 2147483647) then\n    a = 0\n  end\nend\n');
// typed values, functions, switch, math and PWM
srcs.push("program t\ncycle 10ms\ninput x : int @ AI0\noutput o : int @ AO0\noutput m : pwm @ PWM0\nvar f: float = 1.5\nvar d: double = 0.1\nvar big: int64 = 5000000000\nvar u: uint = 4000000000\nvar k = 0\nfunc sq(a: float): float\n  return a * a\nend\nfunc lim(v: int): int\n  var t = v\n  if t > 100 then\n    return 100\n  end\n  return t\nend\nloop\n  f = sq(1.5) + sqrt(2.0)\n  d = d * 3.0 + double(f)\n  big = big * 3 + int64(x)\n  u = u / 3 + uint(k)\n  switch x\n  case 0: k = 1\n  case 1, 2: k = 2\n  case 3 .. 10: k = 3\n  else\n    k = lim(x)\n  end\n  o = int(f) + map(x, 0, 4095, 0, 1000)\n  m = clamp(x, 0, 1000)\n  pwm_freq(m, 20000)\nend\n");
// 1.1: arrays, for loops, retained variables (image version 3)
srcs.push('program t\ncycle 5ms\ninput x : int @ AI0\nretain var hours : int64 = 3\nretain var sp : float[2] = [1.5, 2.5]\nvar t : int[6] = [1, 2, 3, 4, 5, 6]\nvar d : double[3]\nvar s = 0\nfunc tot(): int\n  var a = 0\n  for i = 0 to 5\n    a = a + t[i]\n  end\n  return a\nend\nloop\n  for j = 5 to 0 step -2\n    t[j] = t[j] + x\n    d[j / 2] = double(t[j])\n  end\n  t[x] = 7\n  s = tot()\n  hours = hours + 1\n  sp[s % 2] = sp[0] + 0.5\nend\n');
let n = 0;
for (const s of srcs) {
  const r = compile(s, board);
  if (!r.ok) continue;
  // option byte: bit 0 fix the CRC, bit 1 version 3, bit 2 retained values restored
  writeFileSync(`${here}corpus/image/seed${n}`, Buffer.from([1 | (r.image[2] === 3 ? 6 : 0), ...r.image]));
  // link: WRITE chunks, COMMIT+run, then STATUS, READ, FORCE, STEP …
  const recs = [];
  for (let off = 0; off < r.image.length; off += 100) {
    const chunk = r.image.slice(off, off + 100);
    recs.push(0x05, chunk.length + 2, off & 255, off >> 8, ...chunk);
  }
  recs.push(0x06, 3, r.image.length & 255, r.image.length >> 8, 1);
  recs.push(0x0a, 0, 0x07, 3, 0, 0, 4, 0x08, 6, 0, 0, 1, 0, 0, 0, 0x02, 0, 0x04, 0, 0x0b, 6, 1, 0, 255, 255, 255, 127, 0x03, 0, 0x0c, 0);
  // first byte bit 0 = write-protect hook; 0xFE toggles the switch, 0xFD pauses
  writeFileSync(`${here}corpus/link/seed${n}`, Buffer.from(recs));               // hook, locked
  writeFileSync(`${here}corpus/link/seed${n}-open`, Buffer.from([0xfe, ...recs])); // no hook
  writeFileSync(`${here}corpus/link/seed${n}-key`, Buffer.from([0xfd, 0xfe, ...recs, 0xfe, ...recs])); // unlock, then lock
  n++;
}
console.log(`${n} seeds`);
