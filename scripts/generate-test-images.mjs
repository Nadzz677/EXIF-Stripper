import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const OUT_DIR = path.resolve('test-images');
fs.mkdirSync(OUT_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// Shared TIFF / EXIF binary builder (Little-Endian)
// ---------------------------------------------------------------------------
function buildTiffExif({ make, model, serial, dateTime, orientation = 1, gps }) {
  const chunks = [];
  let cursor = 8; // TIFF header is 8 bytes

  const pushBytes = (buf) => {
    const offset = cursor;
    chunks.push(buf);
    cursor += buf.length;
    return offset;
  };

  const cstr = (s) => Buffer.from(`${s}\0`, 'ascii');

  // Count IFD0 entries
  const ifd0Entries = [];
  if (make) ifd0Entries.push({ tag: 0x010f, type: 2, data: cstr(make) });
  if (model) ifd0Entries.push({ tag: 0x0110, type: 2, data: cstr(model) });
  ifd0Entries.push({ tag: 0x0112, type: 3, count: 1, inlineVal: orientation });
  if (dateTime) ifd0Entries.push({ tag: 0x0132, type: 2, data: cstr(dateTime) });

  const hasExifIfd = Boolean(dateTime || serial);
  const hasGpsIfd = Boolean(gps);
  const ifd0Count =
    ifd0Entries.length + (hasExifIfd ? 1 : 0) + (hasGpsIfd ? 1 : 0);

  const ifd0Buf = Buffer.alloc(2 + ifd0Count * 12 + 4);
  ifd0Buf.writeUInt16LE(ifd0Count, 0);
  const ifd0Offset = pushBytes(ifd0Buf);

  const writeEntry = (buf, idx, tag, type, count, valOrOff) => {
    const pos = 2 + idx * 12;
    buf.writeUInt16LE(tag, pos);
    buf.writeUInt16LE(type, pos + 2);
    buf.writeUInt32LE(count, pos + 4);
    buf.writeUInt32LE(valOrOff, pos + 8);
  };

  let entryIdx = 0;
  for (const e of ifd0Entries) {
    if (e.inlineVal !== undefined) {
      writeEntry(ifd0Buf, entryIdx++, e.tag, e.type, e.count, e.inlineVal);
    } else {
      const count = e.data.length;
      if (count <= 4) {
        const padded = Buffer.alloc(4);
        e.data.copy(padded);
        writeEntry(ifd0Buf, entryIdx++, e.tag, e.type, count, padded.readUInt32LE(0));
      } else {
        const off = pushBytes(e.data);
        writeEntry(ifd0Buf, entryIdx++, e.tag, e.type, count, off);
      }
    }
  }

  if (hasExifIfd) {
    const exifItems = [];
    if (dateTime) exifItems.push({ tag: 0x9003, type: 2, data: cstr(dateTime) });
    if (serial) exifItems.push({ tag: 0xa431, type: 2, data: cstr(serial) });

    const exifBuf = Buffer.alloc(2 + exifItems.length * 12 + 4);
    exifBuf.writeUInt16LE(exifItems.length, 0);
    const exifOff = pushBytes(exifBuf);
    writeEntry(ifd0Buf, entryIdx++, 0x8769, 4, 1, exifOff);

    exifItems.forEach((e, idx) => {
      const off = pushBytes(e.data);
      writeEntry(exifBuf, idx, e.tag, e.type, e.data.length, off);
    });
  }

  if (hasGpsIfd) {
    const gpsBuf = Buffer.alloc(2 + 5 * 12 + 4);
    gpsBuf.writeUInt16LE(5, 0);
    const gpsOff = pushBytes(gpsBuf);
    writeEntry(ifd0Buf, entryIdx++, 0x8825, 4, 1, gpsOff);

    const toDms = (deg) => {
      const abs = Math.abs(deg);
      const d = Math.floor(abs);
      const mFloat = (abs - d) * 60;
      const m = Math.floor(mFloat);
      const s = Math.round((mFloat - m) * 60 * 100);
      const b = Buffer.alloc(24);
      b.writeUInt32LE(d, 0);
      b.writeUInt32LE(1, 4);
      b.writeUInt32LE(m, 8);
      b.writeUInt32LE(1, 12);
      b.writeUInt32LE(s, 16);
      b.writeUInt32LE(100, 20);
      return b;
    };

    const latRef = gps.lat >= 0 ? 'N\0\0\0' : 'S\0\0\0';
    const lonRef = gps.lon >= 0 ? 'E\0\0\0' : 'W\0\0\0';
    const latOff = pushBytes(toDms(gps.lat));
    const lonOff = pushBytes(toDms(gps.lon));

    const altBuf = Buffer.alloc(8);
    altBuf.writeUInt32LE(Math.round(Math.abs(gps.alt ?? 15) * 10), 0);
    altBuf.writeUInt32LE(10, 4);
    const altOff = pushBytes(altBuf);

    writeEntry(gpsBuf, 0, 0x0001, 2, 2, Buffer.from(latRef, 'ascii').readUInt32LE(0));
    writeEntry(gpsBuf, 1, 0x0002, 5, 3, latOff);
    writeEntry(gpsBuf, 2, 0x0003, 2, 2, Buffer.from(lonRef, 'ascii').readUInt32LE(0));
    writeEntry(gpsBuf, 3, 0x0004, 5, 3, lonOff);
    writeEntry(gpsBuf, 4, 0x0006, 5, 1, altOff);
  }

  const header = Buffer.alloc(8);
  header.write('II', 0, 'ascii');
  header.writeUInt16LE(0x002a, 2);
  header.writeUInt32LE(ifd0Offset, 4);

  return Buffer.concat([header, ...chunks]);
}

// ---------------------------------------------------------------------------
// 1. Minimal Valid Baseline JPEG Encoder + Metadata Injector
// ---------------------------------------------------------------------------
function buildMinimalJpegPixels(width = 64, height = 64) {
  // Produces a valid baseline grayscale JPEG (1 component) with crisp gradient pattern
  const segs = [];
  const seg = (marker, payload) => {
    const hdr = Buffer.alloc(4);
    hdr[0] = 0xff;
    hdr[1] = marker;
    hdr.writeUInt16BE(payload.length + 2, 2);
    segs.push(hdr, payload);
  };

  // APP0 JFIF
  seg(
    0xe0,
    Buffer.from([
      0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    ]),
  );

  // DQT (quantization table 0, all 16s)
  const dqt = Buffer.alloc(65, 16);
  dqt[0] = 0x00;
  seg(0xdb, dqt);

  // SOF0 (8-bit, height, width, 1 component Y)
  const sof = Buffer.alloc(9);
  sof[0] = 8;
  sof.writeUInt16BE(height, 1);
  sof.writeUInt16BE(width, 3);
  sof[5] = 1; // 1 component
  sof[6] = 1; // ID=1
  sof[7] = 0x11; // 1x1 sampling
  sof[8] = 0; // quant table 0
  seg(0xc0, sof);

  // DHT DC table 0: code length 1 has 1 symbol (0x00 = DC diff 0), code length 2..16 = 0
  // Wait: let's support DC diff categories 0..7 with simple 3-bit codes for all 16?
  // Even simpler: 1-bit code `0` for symbol 0, and 2-bit `10` for symbol 1.. Wait:
  // If we use 4-bit fixed codes for symbols 0..8 (category 0..8), only 9 symbols needed:
  // counts[4] = 9 (16 symbols max at length 4). Every code is 4 bits!
  const dcCounts = Buffer.alloc(16);
  dcCounts[3] = 9; // 9 codes of length 4 bits: 0000..1000 -> symbols 0..8
  const dcSyms = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  seg(0xc4, Buffer.concat([Buffer.from([0x00]), dcCounts, dcSyms]));

  // DHT AC table 0: 1-bit code `0` for EOB (0x00)
  const acCounts = Buffer.alloc(16);
  acCounts[0] = 1; // 1 code of length 1 bit: `0` -> symbol 0x00 (EOB)
  seg(0xc4, Buffer.concat([Buffer.from([0x10]), acCounts, Buffer.from([0x00])]));

  // SOS
  seg(0xda, Buffer.from([1, 1, 0x00, 0x00, 0x3f, 0x00]));

  // Bit writer with JPEG byte stuffing
  const entropy = [];
  let bitBuf = 0;
  let bitCount = 0;
  const writeBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) {
      bitBuf = (bitBuf << 1) | ((val >> i) & 1);
      bitCount++;
      if (bitCount === 8) {
        entropy.push(bitBuf);
        if (bitBuf === 0xff) entropy.push(0x00);
        bitBuf = 0;
        bitCount = 0;
      }
    }
  };

  const blocksX = width / 8;
  const blocksY = height / 8;
  let prevDc = 0;
  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      // Smooth diagonal brightness gradient across blocks
      const targetDc = Math.round(((bx + by) / (blocksX + blocksY - 2)) * 40) - 20;
      const diff = targetDc - prevDc;
      prevDc = targetDc;

      if (diff === 0) {
        writeBits(0, 4); // symbol 0 (4 bits)
      } else {
        const abs = Math.abs(diff);
        const cat = Math.floor(Math.log2(abs)) + 1;
        writeBits(cat, 4); // symbol cat (4 bits)
        const bits = diff > 0 ? diff : (1 << cat) - 1 + diff;
        writeBits(bits, cat);
      }
      // EOB for AC (1 bit `0`)
      writeBits(0, 1);
    }
  }
  if (bitCount > 0) {
    bitBuf = (bitBuf << (8 - bitCount)) | ((1 << (8 - bitCount)) - 1);
    entropy.push(bitBuf);
    if (bitBuf === 0xff) entropy.push(0x00);
  }

  return {
    beforeSos: Buffer.concat(segs),
    afterSos: Buffer.concat([Buffer.from(entropy), Buffer.from([0xff, 0xd9])]),
  };
}

function createGeotaggedJpeg() {
  const { beforeSos, afterSos } = buildMinimalJpegPixels(64, 64);

  const mkSeg = (marker, payload) => {
    const hdr = Buffer.alloc(4);
    hdr[0] = 0xff;
    hdr[1] = marker;
    hdr.writeUInt16BE(payload.length + 2, 2);
    return Buffer.concat([hdr, payload]);
  };

  const tiff = buildTiffExif({
    make: 'Apple',
    model: 'iPhone 15 Pro',
    serial: 'F2L9X4K8Q',
    dateTime: '2026:08:14 18:42:11',
    orientation: 6,
    gps: { lat: 37.7749, lon: -122.4194, alt: 16.5 },
  });

  const app1Exif = mkSeg(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), tiff]));

  const xmpXml =
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">' +
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
    '<rdf:Description xmp:CreatorTool="Adobe Lightroom Classic 14.1" aux:Lens="iPhone 15 Pro back triple camera 6.765mm f/1.78"/>' +
    '</rdf:RDF></x:xmpmeta>';
  const app1Xmp = mkSeg(
    0xe1,
    Buffer.concat([Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'ascii'), Buffer.from(xmpXml, 'utf8')]),
  );

  // APP13 IPTC Byline + City
  const iptcByline = Buffer.from('Alex Mercer', 'utf8');
  const iptcHeader = Buffer.from([0x1c, 0x02, 80, 0, iptcByline.length]);
  const app13 = mkSeg(
    0xed,
    Buffer.concat([Buffer.from('Photoshop 3.0\0', 'ascii'), iptcHeader, iptcByline]),
  );

  const com = mkSeg(0xfe, Buffer.from('Shot on location near Embarcadero', 'utf8'));

  // Split beforeSos after APP0 (18 bytes) to insert metadata cleanly before DQT
  const app0 = beforeSos.subarray(0, 18);
  const tablesAndSos = beforeSos.subarray(18);

  const jpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    app0,
    app1Exif,
    app1Xmp,
    app13,
    com,
    tablesAndSos,
    afterSos,
  ]);

  fs.writeFileSync(path.join(OUT_DIR, 'geotagged-iphone.jpg'), jpeg);
}

// ---------------------------------------------------------------------------
// 2. Real PNG Builder with eXIf + tEXt (AI) + iTXt (XMP) + tIME
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, payload) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(payload.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, payload])), 0);
  return Buffer.concat([len, typeBuf, payload, crcBuf]);
}

function createStudioPortraitPng() {
  const w = 64;
  const h = 64;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    const rowStart = y * (1 + w * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < w; x++) {
      const px = rowStart + 1 + x * 4;
      raw[px] = Math.round((x / w) * 120 + 20);
      raw[px + 1] = Math.round((y / h) * 160 + 40);
      raw[px + 2] = 170;
      raw[px + 3] = 255;
    }
  }
  const idat = zlib.deflateSync(raw);

  const exifPayload = buildTiffExif({
    make: 'FUJIFILM',
    model: 'X-T5',
    serial: null,
    dateTime: '2026:09:02 14:15:00',
    orientation: 1,
    gps: null,
  });

  const textPayload = Buffer.from(
    'parameters\0studio portrait, dramatic rim light, Stable Diffusion XL, Steps: 28',
    'latin1',
  );

  const itxtPayload = Buffer.concat([
    Buffer.from('XML:com.adobe.xmp\0\0\0\0\0', 'ascii'),
    Buffer.from('<x:xmpmeta xmp:CreatorTool="ComfyUI v0.3"/>', 'utf8'),
  ]);

  const timePayload = Buffer.from([0x07, 0xea, 9, 2, 14, 15, 0]);

  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('eXIf', exifPayload),
    pngChunk('tEXt', textPayload),
    pngChunk('iTXt', itxtPayload),
    pngChunk('tIME', timePayload),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);

  fs.writeFileSync(path.join(OUT_DIR, 'studio-portrait.png'), png);
}

// ---------------------------------------------------------------------------
// 3. Real WebP (VP8X + VP8L + EXIF + XMP ) Builder
// ---------------------------------------------------------------------------
function buildMinimalVp8l(width = 64, height = 64) {
  const bytes = [0x2f];
  const headerBits =
    (width - 1) | ((height - 1) << 14) | (0 << 28) | (0 << 29);
  bytes.push(
    headerBits & 0xff,
    (headerBits >> 8) & 0xff,
    (headerBits >> 16) & 0xff,
    (headerBits >> 24) & 0xff,
  );

  // LSB-first bit writer
  const stream = [];
  let cur = 0;
  let used = 0;
  const pushBits = (val, len) => {
    for (let i = 0; i < len; i++) {
      cur |= ((val >> i) & 1) << used;
      used++;
      if (used === 8) {
        stream.push(cur);
        cur = 0;
        used = 0;
      }
    }
  };

  pushBits(0, 1); // no transforms
  pushBits(0, 1); // no color cache
  pushBits(0, 1); // single prefix code group

  const pushSimple1 = (sym) => {
    pushBits(1, 1); // simple code
    pushBits(0, 1); // 1 symbol (num_symbols - 1 = 0)
    pushBits(1, 1); // is_first_8bits = 1
    pushBits(sym, 8);
  };

  pushSimple1(185); // Green
  pushSimple1(16);  // Red
  pushSimple1(129); // Blue
  pushSimple1(255); // Alpha
  pushSimple1(0);   // Distance

  if (used > 0) stream.push(cur);
  return Buffer.concat([Buffer.from(bytes), Buffer.from(stream)]);
}

function riffChunk(fourcc, payload) {
  const hdr = Buffer.alloc(8);
  hdr.write(fourcc, 0, 'ascii');
  hdr.writeUInt32LE(payload.length, 4);
  const pad = payload.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0);
  return Buffer.concat([hdr, payload, pad]);
}

function createStreetSceneWebp() {
  const w = 64;
  const h = 64;
  const vp8x = Buffer.alloc(10);
  vp8x[0] = 0x0c; // EXIF (0x08) + XMP (0x04)
  vp8x.writeUIntLE(w - 1, 4, 3);
  vp8x.writeUIntLE(h - 1, 7, 3);

  const vp8l = buildMinimalVp8l(w, h);
  const exif = buildTiffExif({
    make: 'SONY',
    model: 'ILCE-7M4',
    serial: 'SN-7741029',
    dateTime: '2026:10:05 21:08:44',
    orientation: 1,
    gps: { lat: 35.6762, lon: 139.6503, alt: 42.0 },
  });
  const xmp = Buffer.from(
    '<x:xmpmeta xmp:CreatorTool="Capture One 24"/>',
    'utf8',
  );

  const body = Buffer.concat([
    Buffer.from('WEBP', 'ascii'),
    riffChunk('VP8X', vp8x),
    riffChunk('VP8L', vp8l),
    riffChunk('EXIF', exif),
    riffChunk('XMP ', xmp),
  ]);

  const riffHdr = Buffer.alloc(8);
  riffHdr.write('RIFF', 0, 'ascii');
  riffHdr.writeUInt32LE(body.length, 4);

  fs.writeFileSync(
    path.join(OUT_DIR, 'street-scene.webp'),
    Buffer.concat([riffHdr, body]),
  );
}

createGeotaggedJpeg();
createStudioPortraitPng();
createStreetSceneWebp();
console.log('Generated test images in', OUT_DIR);
