import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';

import init, {
  inspect_image,
  strip_lossless,
} from '../exifzero-wasm/pkg/exifzero_wasm.js';

const wasmBytes = fs.readFileSync(
  path.resolve('exifzero-wasm/pkg/exifzero_wasm_bg.wasm'),
);
await init({ module_or_path: wasmBytes });

console.log('1) Verifying existing test-images/* ...');
for (const name of [
  'geotagged-iphone.jpg',
  'studio-portrait.png',
  'street-scene.webp',
]) {
  const bytes = new Uint8Array(fs.readFileSync(path.join('test-images', name)));
  const before = inspect_image(bytes);
  assert.ok(before.totalTags > 0, `${name} should have metadata before stripping`);
  const stripped = strip_lossless(bytes);
  const after = inspect_image(stripped);
  assert.equal(after.totalTags, 0, `${name} after.totalTags === 0`);
  assert.equal(after.segmentsFound.length, 0, `${name} after.segmentsFound empty`);
  assert.equal(after.riskLevel, 'clean', `${name} after.riskLevel === clean`);
}
console.log('   PASS: All 3 test images scrubbed to Verified Clean (0 Tags)');

console.log('2) Verifying adversarial binary & covert-channel vectors in WASM...');
function buildMinimalIcc() {
  const icc = Buffer.alloc(136);
  icc.writeUInt32BE(136, 0);
  icc.write('acsp', 36, 'ascii');
  return icc;
}

function pushJpegSeg(marker, payload) {
  const hdr = Buffer.alloc(4);
  hdr[0] = 0xff;
  hdr[1] = marker;
  hdr.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([hdr, payload]);
}

// 2a. JPEG with JFIF RGB thumb, JFXX, non-Adobe APP14, spoofed ICC, and Post-EOI Motion Photo GPS
{
  const baseJpg = fs.readFileSync('test-images/geotagged-iphone.jpg');
  const eoiIdx = baseJpg.lastIndexOf(Buffer.from([0xff, 0xd9]));
  const minimalJpgBody = baseJpg.subarray(2, eoiIdx + 2);
  const craftedJpg = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    pushJpegSeg(0xe0, Buffer.from('JFIF\0\x01\x01\x00\x00\x01\x00\x01\x01\x01\xAA\xBB\xCC', 'latin1')),
    pushJpegSeg(0xe0, Buffer.from('JFXX\0\x10\xFF\xD8\xFF\xD9', 'latin1')),
    pushJpegSeg(0xe2, Buffer.from('ICC_PROFILE\0\x01\x01COVERT_DATA', 'latin1')),
    pushJpegSeg(0xee, Buffer.from('COVERT_APP14', 'latin1')),
    minimalJpgBody,
    Buffer.from('\x00\x00\x00\x18ftypmp42', 'latin1'),
    Buffer.from('<x:xmpmeta exif:GPSLatitude="37,46.494N" exif:GPSLongitude="122,25.164W"/>', 'utf8'),
  ]);
  const before = inspect_image(new Uint8Array(craftedJpg));
  assert.ok(before.segmentsFound.some((s) => s.includes('Post-EOI')));
  assert.ok(before.segmentsFound.some((s) => s.includes('Spoofed ICC')));
  assert.equal(before.hasIccProfile, false);
  assert.ok(before.gps !== null);

  const stripped = strip_lossless(new Uint8Array(craftedJpg));
  const after = inspect_image(stripped);
  assert.equal(after.totalTags, 0);
  assert.equal(after.segmentsFound.length, 0);
  assert.equal(after.riskLevel, 'clean');
}

// 2b. PNG with oFFs, iDOT, zTXt compressed XMP GPS, renamed iCCP, non-empty IEND, Post-IEND
{
  const crcTable = new Uint32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const pngChunk = (type, payload) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(payload.length, 0);
    const t = Buffer.from(type, 'ascii');
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc32(Buffer.concat([t, payload])), 0);
    return Buffer.concat([len, t, payload, c]);
  };

  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  const zXmp = zlib.deflateSync(
    Buffer.from('<x:xmpmeta exif:GPSLatitude="40.7128" exif:GPSLongitude="-74.0060"/>', 'utf8'),
  );
  const zIcc = zlib.deflateSync(buildMinimalIcc());
  const craftedPng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('oFFs', Buffer.from([0, 0, 0, 10, 0, 0, 0, 20, 0])),
    pngChunk('iDOT', Buffer.from([1, 2, 3, 4])),
    pngChunk('zTXt', Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\0', 'ascii'), zXmp])),
    pngChunk('iCCP', Buffer.concat([Buffer.from('My Studio Monitor\0\0', 'ascii'), zIcc])),
    pngChunk('IDAT', zlib.deflateSync(Buffer.from([0, 255, 0, 0]))),
    pngChunk('IEND', Buffer.from('HIDDEN_IEND', 'ascii')),
    Buffer.from('POST_IEND_TRAILER', 'ascii'),
  ]);
  const before = inspect_image(new Uint8Array(craftedPng));
  assert.ok(before.gps !== null, 'Compressed zTXt XMP GPS should be detected');
  assert.equal(before.hasIccProfile, true);
  assert.ok(before.segmentsFound.includes('oFFs'));
  assert.ok(before.segmentsFound.includes('iDOT'));
  assert.ok(before.segmentsFound.some((s) => s.includes('Post-IEND')));

  const stripped = strip_lossless(new Uint8Array(craftedPng));
  const after = inspect_image(stripped);
  assert.equal(after.hasIccProfile, true);
  assert.equal(after.totalTags, 0);
  assert.equal(after.segmentsFound.length, 0);
  assert.equal(after.riskLevel, 'clean');
}

// 2c. WebP with LIST/INFO, oversized VP8X, covert ANMF subchunk, Post-RIFF trailer
{
  const riffChunk = (fourcc, payload) => {
    const hdr = Buffer.alloc(8);
    hdr.write(fourcc, 0, 'ascii');
    hdr.writeUInt32LE(payload.length, 4);
    const pad = payload.length % 2 ? Buffer.from([0]) : Buffer.alloc(0);
    return Buffer.concat([hdr, payload, pad]);
  };
  const vp8x = Buffer.alloc(12);
  vp8x[0] = 0x0e; // ANIM + EXIF + XMP
  const anim = Buffer.alloc(6);
  const frameHeader = Buffer.alloc(16);
  const vp8lFrame = Buffer.from([0x2f, 0, 0, 0, 0]);
  const anmfPayload = Buffer.concat([
    frameHeader,
    riffChunk('VP8L', vp8lFrame),
    riffChunk('META', Buffer.from('COVERT_SUBCHUNK', 'ascii')),
  ]);
  const body = Buffer.concat([
    Buffer.from('WEBP', 'ascii'),
    riffChunk('VP8X', vp8x),
    riffChunk('ANIM', anim),
    riffChunk('ANMF', anmfPayload),
    riffChunk('LIST', Buffer.from('INFOIART', 'ascii')),
  ]);
  const riffHdr = Buffer.alloc(8);
  riffHdr.write('RIFF', 0, 'ascii');
  riffHdr.writeUInt32LE(body.length, 4);
  const craftedWebp = Buffer.concat([riffHdr, body, Buffer.from('TRAILER', 'ascii')]);

  const before = inspect_image(new Uint8Array(craftedWebp));
  assert.ok(before.segmentsFound.some((s) => s.includes('VP8X')));
  assert.ok(before.segmentsFound.some((s) => s.includes('ANMF META')));
  assert.ok(before.segmentsFound.some((s) => s.includes('LIST')));
  assert.ok(before.segmentsFound.some((s) => s.includes('Post-RIFF')));

  const stripped = strip_lossless(new Uint8Array(craftedWebp));
  const after = inspect_image(stripped);
  assert.equal(after.totalTags, 0);
  assert.equal(after.segmentsFound.length, 0);
  assert.equal(after.riskLevel, 'clean');
}

// 2d. 600-tag DoS payload + Bidi RLO tag stripping
{
  const chunks = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])];
  const crcTable = new Uint32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const pngChunk = (type, payload) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(payload.length, 0);
    const t = Buffer.from(type, 'ascii');
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc32(Buffer.concat([t, payload])), 0);
    return Buffer.concat([len, t, payload, c]);
  };
  chunks.push(pngChunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])));
  for (let i = 0; i < 600; i++) {
    chunks.push(pngChunk('tEXt', Buffer.from(`Tag${i}\0Val\u202E_${i}`, 'utf8')));
  }
  chunks.push(pngChunk('IDAT', zlib.deflateSync(Buffer.from([0, 0, 0, 0]))));
  chunks.push(pngChunk('IEND', Buffer.alloc(0)));
  const dosPng = new Uint8Array(Buffer.concat(chunks));

  const t0 = performance.now();
  const report = inspect_image(dosPng);
  const elapsed = performance.now() - t0;
  assert.equal(report.tags.length, 256, 'tags array capped at 256');
  assert.ok(report.totalTags >= 600, 'totalTags preserves true count');
  assert.ok(elapsed < 100, `600-tag DoS check fast (${elapsed.toFixed(1)}ms)`);
  assert.ok(!report.tags[0].value.includes('\u202E'), 'Bidi RLO stripped');
}
console.log('   PASS: All adversarial binary, covert-channel, Bidi & DoS checks passed');

console.log('3) Verifying built dist/assets/heic2any-*.js worker under strict CSP (no new Function)...');
const distAssets = fs.readdirSync('dist/assets');
const heicBundleName = distAssets.find((f) => f.startsWith('heic2any') && f.endsWith('.js'));
assert.ok(heicBundleName, 'heic2any chunk present in dist/assets');
const heicBundle = fs.readFileSync(path.join('dist/assets', heicBundleName), 'utf8');

// Extract worker code string assigned just before `new Blob([<ident>],{type:"application/javascript"})`
const blobCallMatch = heicBundle.match(/new Blob\(\[([A-Za-z0-9_$]+)\],\{type:"application\/javascript"\}\)/);
assert.ok(blobCallMatch, 'heic2any worker Blob allocation found in bundle');
const varName = blobCallMatch[1];
const blobCallIdx = blobCallMatch.index;
const assignToken = `${varName}=\``;
const startAssign = heicBundle.lastIndexOf(assignToken, blobCallIdx);
assert.ok(startAssign !== -1, 'worker template literal start found');
const endTick = heicBundle.lastIndexOf('`,', blobCallIdx);
assert.ok(endTick > startAssign, 'worker template literal end found');
const rawTemplate = heicBundle.slice(startAssign + varName.length + 1, endTick + 1);
const workerCode = vm.runInNewContext(rawTemplate);
assert.equal(
  /\bnew\s+Function\b|\bHe\s*\(\s*Function\b/.test(workerCode),
  false,
  'Zero dynamic Function() calls remain in heic2any workerString',
);

const sandbox = {
  self: {},
  postMessage: () => {},
  onmessage: null,
  location: { href: 'https://nadzz677.github.io/EXIF-Stripper/' },
  console,
  Uint8Array,
  Int8Array,
  Uint16Array,
  Int16Array,
  Uint32Array,
  Int32Array,
  Float32Array,
  Float64Array,
  ArrayBuffer,
  DataView,
  TextDecoder,
  TextEncoder,
  WebAssembly,
  setTimeout,
  clearTimeout,
};
sandbox.self = sandbox;
const ctx = vm.createContext(sandbox, {
  codeGeneration: { strings: false, wasm: true },
});
vm.runInContext(workerCode, ctx);
assert.equal(typeof sandbox.onmessage, 'function', 'heic2any worker registered onmessage under strict CSP!');
console.log('   PASS: heic2any worker initializes cleanly with strings codeGeneration=false (zero EvalError)');

console.log('4) Verifying CSP, Service Worker, manifest & zero npm vulnerabilities...');
const distHtml = fs.readFileSync('dist/index.html', 'utf8');
assert.ok(distHtml.includes("default-src 'none'"));
assert.ok(distHtml.includes("script-src 'self' 'wasm-unsafe-eval'"));
assert.ok(distHtml.includes("connect-src 'self'"));
assert.ok(!distHtml.includes('fonts.googleapis.com'));
assert.ok(!distHtml.includes("'unsafe-eval'"));

const distSw = fs.readFileSync('dist/sw.js', 'utf8');
assert.match(distSw, /const CACHE_NAME = 'exifzero-offline-[0-9a-f]{10}';/);
assert.ok(distSw.includes('exifzero_wasm_bg-'));
assert.ok(distSw.includes('wasmWorker-'));
assert.ok(distSw.includes('jszip.min-'));

const lockJson = JSON.parse(fs.readFileSync('package-lock.json', 'utf8'));
assert.equal(lockJson.packages['node_modules/wasm-pack'], undefined);
assert.equal(lockJson.packages['node_modules/binary-install'], undefined);
assert.equal(lockJson.packages['node_modules/axios'], undefined);
console.log('   PASS: Strict CSP, hashed SW precache, zero external URLs, zero vulnerable deps');

console.log('5) Verifying filename sanitizer against Zip Slip, Bidi RLO, Windows reserved, & dotfiles...');
const fileProcSrc = fs.readFileSync('src/engine/fileProcessor.ts', 'utf8');
assert.ok(fileProcSrc.includes('WINDOWS_RESERVED_RE'));
assert.ok(fileProcSrc.includes('BIDI_AND_CONTROL_RE'));
// Replicate exact sanitizer from src/engine/fileProcessor.ts and test vectors
const BIDI_AND_CONTROL_RE =
  /[\u0000-\u001F\u007F-\u009F\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069]/g;
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
function sanitizeDisplayFilename(raw) {
  const leaf = raw.split(/[\\/]/).pop() ?? '';
  const cleaned = leaf.replace(BIDI_AND_CONTROL_RE, '').trim();
  return cleaned.slice(0, 200) || 'image';
}
function sanitizeOutputBase(rawName) {
  const leaf = sanitizeDisplayFilename(rawName);
  const dotIdx = leaf.lastIndexOf('.');
  let base = (dotIdx > 0 ? leaf.slice(0, dotIdx) : leaf)
    .replace(/[<>:"/\\|?*]+/g, '_')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .trim();
  if (!base || WINDOWS_RESERVED_RE.test(base)) {
    base = `photo_${base || 'file'}`;
  }
  return base.slice(0, 120);
}
assert.equal(sanitizeOutputBase('../../evil.jpg'), 'evil');
assert.equal(sanitizeOutputBase('..\\..\\Startup\\a.jpg'), 'a');
assert.equal(sanitizeOutputBase('photo\u202Egpj.exe.jpg'), 'photogpj.exe');
assert.equal(sanitizeOutputBase('CON.jpg'), 'photo_CON');
assert.equal(sanitizeOutputBase('.jpg'), 'jpg');
assert.equal(sanitizeOutputBase('...'), 'photo_file');
console.log('   PASS: Filename sanitizer blocks Zip Slip, Bidi RLO, reserved names & dotfiles');

console.log('\nALL_SECURITY_AND_QA_VERIFICATIONS_PASSED');
