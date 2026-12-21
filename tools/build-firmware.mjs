#!/usr/bin/env node
// Build the ESP-IDF port for the chips the IDE can flash, and copy the images
// into ide/firmware/ together with a manifest the IDE reads.
//
//   . $IDF_PATH/export.sh
//   node tools/build-firmware.mjs [--out DIR] [esp32s3 esp32c6 ...]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = join(root, 'ports', 'esp-idf');
const args = process.argv.slice(2);
let outDir = join(root, 'ide', 'firmware');
const oi = args.indexOf('--out');
if (oi >= 0) { outDir = args[oi + 1]; args.splice(oi, 2); }
const targets = args.length ? args : ['esp32s3', 'esp32c6'];
// esptool-js reports chips by these names
const CHIP_NAMES = { esp32: 'ESP32', esp32s3: 'ESP32-S3', esp32c3: 'ESP32-C3', esp32c6: 'ESP32-C6' };

const git = (...a) => { try { return execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim(); } catch { return 'unknown'; } };
const idfVersion = execFileSync('idf.py', ['--version'], { encoding: 'utf8' }).trim();

let manifest = { targets: {} };
try { manifest = JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8')); } catch { /* new */ }

for (const t of targets) {
  const build = join(port, `build-${t}`);
  rmSync(build, { recursive: true, force: true });
  console.log(`== ${t}`);
  execFileSync('idf.py', ['-B', build, '-D', `SDKCONFIG=${join(build, 'sdkconfig')}`, 'set-target', t, 'build'],
    { cwd: port, stdio: ['ignore', 'ignore', 'inherit'] });
  const fa = JSON.parse(readFileSync(join(build, 'flasher_args.json'), 'utf8'));
  const dir = join(outDir, t);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const files = Object.entries(fa.flash_files)
    .map(([off, file]) => {
      const name = file.split('/').pop();
      copyFileSync(join(build, file), join(dir, name));
      const data = readFileSync(join(dir, name));
      return { offset: Number(off), path: `${t}/${name}`, size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
    })
    .sort((a, b) => a.offset - b.offset);
  manifest.targets[t] = {
    chip: CHIP_NAMES[t] ?? t,
    files,
    flashMode: fa.flash_settings.flash_mode,
    flashFreq: fa.flash_settings.flash_freq,
    flashSize: fa.flash_settings.flash_size,
  };
  for (const f of files) console.log(`   0x${f.offset.toString(16).padStart(5, '0')}  ${f.path}  ${f.size} B`);
  rmSync(build, { recursive: true, force: true });
}
manifest.firmware = 'TinyScan ESP-IDF port';
manifest.baseCommit = git('rev-parse', '--short', 'HEAD'); // the binaries are committed on top of this
  delete manifest.commit;
manifest.built = new Date().toISOString().slice(0, 10);
manifest.idf = idfVersion;
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`wrote ${join(outDir, 'manifest.json')}`);
