#!/usr/bin/env node
// Build the firmware the IDE can flash, and copy the images into
// ide/firmware/ together with a manifest the IDE reads.
//
//   . $IDF_PATH/export.sh                       (for the ESP32 targets)
//   node tools/build-firmware.mjs [--out DIR] [esp32 esp32s3 esp32c6 stm32f103 gd32f303 rp2040 ydrp2040 rp2350 ...]
//
// The STM32/GD32 targets need only arm-none-eabi-gcc: build just those with
//   node tools/build-firmware.mjs stm32f103 gd32f303
// The Pico targets (rp2040, ydrp2040, rp2350) build the Arduino sketch with arduino-cli
// and the arduino-pico core named in PICO below (as CI does); set
// ARDUINO_CLI to its path, ARDUINO_CLI_ARGS to extra global arguments (e.g.
// "--config-file cli.yaml") and ARDUINO_COMPILE_ARGS to extra compile ones,
// if needed.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = join(root, 'ports', 'esp-idf');
const args = process.argv.slice(2);
let outDir = join(root, 'ide', 'firmware');
const oi = args.indexOf('--out');
if (oi >= 0) { outDir = args[oi + 1]; args.splice(oi, 2); }
const targets = args.length ? args : ['esp32', 'esp32s3', 'esp32c6', 'stm32f103', 'gd32f303', 'rp2040', 'ydrp2040', 'rp2350'];
// Raspberry Pi Pico and Pico 2: the Arduino sketch, as a UF2 file for the
// boot ROM's USB drive (uf2Family: the UF2 family IDs of the RP2040 and the
// RP2350's Arm cores)
const PICO_CORE = 'rp2040:rp2040@6.5.0';
const PICO = {
  rp2040: { chip: 'RP2040', board: 'Raspberry Pi Pico', fqbn: 'rp2040:rp2040:rpipico', uf2Family: 0xe48bff56, drive: 'RPI-RP2', fileName: 'tinyscan-pico.uf2' },
  ydrp2040: { chip: 'RP2040', board: 'VCC-GND YD-RP2040', fqbn: 'rp2040:rp2040:vccgnd_yd_rp2040', uf2Family: 0xe48bff56, drive: 'RPI-RP2', fileName: 'tinyscan-yd-rp2040.uf2' },
  rp2350: { chip: 'RP2350', board: 'Raspberry Pi Pico 2', fqbn: 'rp2040:rp2040:rpipico2', uf2Family: 0xe48bff59, drive: 'RP2350', fileName: 'tinyscan-pico2.uf2' },
};
// STM32/GD32: the bare-metal port, flashed through the ROM bootloader
const STM = {
  stm32f103: { chip: 'STM32F103', pageSize: 1024, minFlashKB: 64 },
  gd32f303: { chip: 'GD32F303', pageSize: 2048, minFlashKB: 256 },
};
// esptool-js reports chips by these names
const CHIP_NAMES = { esp32: 'ESP32', esp32s3: 'ESP32-S3', esp32c3: 'ESP32-C3', esp32c6: 'ESP32-C6' };

const git = (...a) => { try { return execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim(); } catch { return 'unknown'; } };
const espTargets = targets.filter((t) => !STM[t] && !PICO[t]);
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

for (const t of targets.filter((x) => PICO[x])) {
  console.log(`== ${t}`);
  const p = PICO[t], cli = process.env.ARDUINO_CLI || 'arduino-cli';
  const extra = (process.env.ARDUINO_CLI_ARGS || '').split(' ').filter(Boolean);
  const out = join(tmpdir(), `tinyscan-pico-${t}-${process.pid}`);
  rmSync(out, { recursive: true, force: true });
  const core = execFileSync(cli, [...extra, 'core', 'list', '--json'], { encoding: 'utf8' });
  const [id, want] = PICO_CORE.split('@');
  const found = (JSON.parse(core).platforms ?? []).find((x) => x.id === id);
  const have = found?.installed_version ?? found?.installed;
  if (have !== want) throw new Error(`${t} needs the ${id} core ${want} (installed: ${have ?? 'none'}): arduino-cli core install ${PICO_CORE}`);
  const cextra = (process.env.ARDUINO_COMPILE_ARGS || '').split(' ').filter(Boolean);
  execFileSync(cli, [...extra, 'compile', ...cextra, '-b', p.fqbn, '--library', join(root, 'runtime'), '--output-dir', out,
    join(root, 'runtime', 'examples', 'tinyscan_basic')], { stdio: ['ignore', 'ignore', 'inherit'] });
  const dir = join(outDir, t);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(out, 'tinyscan_basic.ino.uf2'), join(dir, 'tinyscan.uf2'));
  rmSync(out, { recursive: true, force: true });
  const data = readFileSync(join(dir, 'tinyscan.uf2'));
  manifest.targets[t] = {
    chip: p.chip,
    family: 'uf2',
    board: p.board,
    files: [{ path: `${t}/tinyscan.uf2`, size: data.length, sha256: sha(data) }],
    uf2Family: p.uf2Family,
    drive: p.drive,
    fileName: p.fileName,
    core: PICO_CORE,
    baseCommit: git('rev-parse', '--short', 'HEAD'), // the file is committed on top of this
    built: new Date().toISOString().slice(0, 10),
  };
  console.log(`   ${t}/tinyscan.uf2  ${data.length} B`);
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
manifest.firmware = 'TinyScan ESP-IDF and STM32/GD32 ports, and the Arduino sketch for the Raspberry Pi Pico and Pico 2';
delete manifest.commit;
if (idfVersion) { // the ESP32 images; each STM32 target has its own
  manifest.baseCommit = git('rev-parse', '--short', 'HEAD'); // the binaries are committed on top of this
  manifest.built = new Date().toISOString().slice(0, 10);
  manifest.idf = idfVersion;
}
// a fixed order (the IDE lists the chips in it), whichever targets this run built
const ORDER = ['esp32', 'esp32s3', 'esp32c3', 'esp32c6', 'stm32f103', 'gd32f303', 'rp2040', 'ydrp2040', 'rp2350'];
const rank = (k) => (ORDER.includes(k) ? ORDER.indexOf(k) : ORDER.length);
manifest.targets = Object.fromEntries(Object.entries(manifest.targets).sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b)));
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`wrote ${join(outDir, 'manifest.json')}`);
