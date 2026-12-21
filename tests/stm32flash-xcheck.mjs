// Checks the bootloader model (tests/stm32boot-sim.mjs) against stm32flash, an
// independent implementation of the protocol: stm32flash writes, verifies and
// starts a firmware image through a pseudo-terminal pair (socat) into the
// model (the pty can't do parity, hence -m 8n1), for both erase commands and for a read-protected chip.
//   node tests/stm32flash-xcheck.mjs FILE.bin     (needs stm32flash and socat)
import { spawn } from 'node:child_process';
import { readFileSync, openSync, createReadStream, createWriteStream, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BootSim } from './stm32boot-sim.mjs';

const file = process.argv[2];
const img = readFileSync(file);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(opts, args) {
  const dir = mkdtempSync(join(tmpdir(), 'stm32x-'));
  const a = join(dir, 'a'), b = join(dir, 'b');
  const so = spawn('socat', [`pty,raw,echo=0,link=${a}`, `pty,raw,echo=0,link=${b}`], { stdio: 'ignore' });
  for (let i = 0; i < 50 && !(existsSync(a) && existsSync(b)); i++) await sleep(50);
  const sim = new BootSim(opts);
  const fd = openSync(b, 'r+');
  const rs = createReadStream(null, { fd, autoClose: false }), ws = createWriteStream(null, { fd, autoClose: false });
  rs.on('data', (d) => sim.feed(d));
  rs.on('error', () => {});
  sim.out = (d) => ws.write(Buffer.from(d));
  // async: the model answers from this process's event loop
  const sf = spawn('stm32flash', [...args, a], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  sf.stdout.on('data', (d) => { out += d; });
  sf.stderr.on('data', (d) => { out += d; });
  const kill = setTimeout(() => sf.kill(), 60000);
  const code = await new Promise((r) => sf.on('close', r));
  clearTimeout(kill);
  if (code !== 0) {
    so.kill();
    throw new Error(`stm32flash failed:\n${out}\nmodel log: ${sim.log.join('; ')}`);
  }
  so.kill();
  rs.destroy();
  return { sim, out };
}

const check = (cond, msg) => { if (!cond) { console.error('FAIL ' + msg); process.exit(1); } };
for (const extended of [false, true]) {
  const { sim, out } = await run({ extended, flashKB: 64, pageSize: 1024 }, ['-b', '115200', '-m', '8n1', '-w', file, '-v', '-g', '0x08000000']);
  check(Buffer.from(sim.flash.subarray(0, img.length)).equals(img), `image in flash (extended erase ${extended})`);
  check(sim.wentTo === 0x08000000, 'started at 0x08000000');
  check(/Wrote and verified|Wrote address/.test(out), 'stm32flash reports the write');
  console.log(`ok   stm32flash writes, verifies and starts ${img.length} bytes through the model (${extended ? 'extended erase' : 'erase'}): ${sim.log.filter((l) => !l.startsWith('sync')).join('; ')}`);
}
{ // read protection: stm32flash -k removes it (the model mass-erases and resets)
  const { sim } = await run({ rdp: true }, ['-b', '115200', '-m', '8n1', '-k']);
  check(!sim.rdp && sim.resets === 1 && sim.log.includes('mass erase'), 'readout unprotect');
  console.log('ok   stm32flash removes read protection through the model');
}
{ // read back: stm32flash -r reads what the model holds
  const dir = mkdtempSync(join(tmpdir(), 'stm32r-'));
  const sim0 = { flashKB: 64 };
  const { sim } = await run(sim0, ['-b', '115200', '-m', '8n1', '-S', '0x08000000:1024', '-r', join(dir, 'r.bin')]);
  check(readFileSync(join(dir, 'r.bin')).length === 1024 && sim.log.includes('sync'), 'read back');
  console.log('ok   stm32flash reads memory through the model');
}
console.log('PASS');
process.exit(0);
