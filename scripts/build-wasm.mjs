import { spawnSync } from 'node:child_process';

const args = ['build', 'exifzero-wasm', '--target', 'web', '--out-dir', 'pkg'];

let res = spawnSync('wasm-pack', args, { stdio: 'inherit', shell: process.platform === 'win32' });
if (res.error && res.error.code === 'ENOENT') {
  res = spawnSync('npx', ['-y', 'wasm-pack@0.13.1', ...args], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}

if (res.error) {
  console.error(res.error.message);
  process.exit(1);
}
process.exit(res.status ?? 0);
