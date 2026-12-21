// Seed corpora from the example programs, so the fuzzers start from valid
// images (image fuzzer) and from complete uploads (link fuzzer).
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { compile } from '../../ide/js/compiler.js';
const here = new URL('.', import.meta.url).pathname;
const board = { name: 'fuzz', DI: 3, DO: 3, AI: 2, AO: 2 };
mkdirSync(here + 'corpus/image', { recursive: true });
mkdirSync(here + 'corpus/link', { recursive: true });
const srcs = readdirSync(here + '../../ide/examples').filter((f) => f.endsWith('.tsn'))
  .map((f) => readFileSync(here + '../../ide/examples/' + f, 'utf8'));
srcs.push('program t\ncycle 1ms\nvar a = 1\ntimer t1\nloop\n  a = a * 3 + 1\n  if ton(t1, a > 0, 2147483647) then\n    a = 0\n  end\nend\n');
let n = 0;
for (const s of srcs) {
  const r = compile(s, board);
  if (!r.ok) continue;
  writeFileSync(`${here}corpus/image/seed${n}`, Buffer.from([1, ...r.image]));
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
