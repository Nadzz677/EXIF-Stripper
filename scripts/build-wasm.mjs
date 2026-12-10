import { spawnSync } from 'node:child_process';

const args = ['build', 'exifzero-wasm', '--target', 'web', '--out-dir', 'pkg'];
const shell = process.platform === 'win32';

const probe = spawnSync('wasm-pack', ['--version'], { stdio: 'ignore', shell });
const hasGlobalWasmPack = !probe.error && probe.status === 0;

const res = hasGlobalWasmPack
  ? spawnSync('wasm-pack', args, { stdio: 'inherit', shell })
  : spawnSync('npx', ['-y', 'wasm-pack@0.13.1', ...args], { stdio: 'inherit', shell });

if (res.error) {
  console.error(res.error.message);
  process.exit(1);
}
process.exit(res.status ?? 0);
