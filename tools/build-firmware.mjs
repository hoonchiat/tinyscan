#!/usr/bin/env node
// Build the firmware the IDE can flash, and copy the images into
// ide/firmware/ together with a manifest the IDE reads.
//
//   . $IDF_PATH/export.sh                       (for the ESP32 targets)
//   node tools/build-firmware.mjs [--out DIR] [esp32 esp32s3 esp32c6 stm32f103 gd32f303 ...]
//
// The STM32/GD32 targets need only arm-none-eabi-gcc: build just those with
//   node tools/build-firmware.mjs stm32f103 gd32f303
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
const targets = args.length ? args : ['esp32', 'esp32s3', 'esp32c6', 'stm32f103', 'gd32f303'];
// STM32/GD32: the bare-metal port, flashed through the ROM bootloader
const STM = {
  stm32f103: { chip: 'STM32F103', pageSize: 1024, minFlashKB: 64 },
  gd32f303: { chip: 'GD32F303', pageSize: 2048, minFlashKB: 256 },
};
// esptool-js reports chips by these names
const CHIP_NAMES = { esp32: 'ESP32', esp32s3: 'ESP32-S3', esp32c3: 'ESP32-C3', esp32c6: 'ESP32-C6' };

const git = (...a) => { try { return execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim(); } catch { return 'unknown'; } };
const espTargets = targets.filter((t) => !STM[t]);
const idfVersion = espTargets.length ? execFileSync('idf.py', ['--version'], { encoding: 'utf8' }).trim() : null;
const sha = (d) => createHash('sha256').update(d).digest('hex');

let manifest = { targets: {} };
try { manifest = JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8')); } catch { /* new */ }

for (const t of targets.filter((x) => STM[x])) {
  console.log(`== ${t}`);
  const stm = join(root, 'ports', 'stm32');
  rmSync(join(stm, 'build', t), { recursive: true, force: true });
  execFileSync('make', ['-s', `TARGET=${t}`], { cwd: stm, stdio: ['ignore', 'ignore', 'inherit'] });
  const gcc = execFileSync('arm-none-eabi-gcc', ['-dumpversion'], { encoding: 'utf8' }).trim();
  const dir = join(outDir, t);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(stm, 'build', t, 'tinyscan.bin'), join(dir, 'tinyscan.bin'));
  const data = readFileSync(join(dir, 'tinyscan.bin'));
  manifest.targets[t] = {
    chip: STM[t].chip,
    family: 'stm32',
    files: [{ offset: 0x08000000, path: `${t}/tinyscan.bin`, size: data.length, sha256: sha(data) }],
    pageSize: STM[t].pageSize,
    minFlashKB: STM[t].minFlashKB,
    gcc: `arm-none-eabi-gcc ${gcc}`,
    baseCommit: git('rev-parse', '--short', 'HEAD'), // the binary is committed on top of this
    built: new Date().toISOString().slice(0, 10),
  };
  console.log(`   0x08000000  ${t}/tinyscan.bin  ${data.length} B`);
}

for (const t of espTargets) {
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
manifest.firmware = 'TinyScan ESP-IDF and STM32/GD32 ports';
delete manifest.commit;
if (idfVersion) { // the ESP32 images; each STM32 target has its own
  manifest.baseCommit = git('rev-parse', '--short', 'HEAD'); // the binaries are committed on top of this
  manifest.built = new Date().toISOString().slice(0, 10);
  manifest.idf = idfVersion;
}
// a fixed order (the IDE lists the chips in it), whichever targets this run built
const ORDER = ['esp32', 'esp32s3', 'esp32c3', 'esp32c6', 'stm32f103', 'gd32f303'];
const rank = (k) => (ORDER.includes(k) ? ORDER.indexOf(k) : ORDER.length);
manifest.targets = Object.fromEntries(Object.entries(manifest.targets).sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b)));
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`wrote ${join(outDir, 'manifest.json')}`);
