import type { MetadataReport, OutputFormatOption, QueuedFile, ScrubMode } from '../types/exif';
import { deepCleanImage, validateCanvasDimensions } from './deepClean';
import { convertHeicToJpeg } from './heicProcessor';
import { inspectImageBytes, stripLosslessBytes } from './wasmBridge';

export const MAX_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_QUEUE_FILES = 50;

const BIDI_AND_CONTROL_RE =
  /[\u0000-\u001F\u007F-\u009F\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069]/g;
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  if (!crypto?.subtle) {
    return 'Unavailable';
  }
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function copyCleanImageToClipboard(item: QueuedFile): Promise<void> {
  if (!item.scrubbedBlob || item.status !== 'clean') {
    throw new Error('Clean image is not ready to copy');
  }
  if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function' || typeof ClipboardItem === 'undefined') {
    throw new Error('Image clipboard copy is not supported in this browser');
  }

  let pngBlob: Blob;
  if (item.scrubbedBlob.type === 'image/png') {
    pngBlob = item.scrubbedBlob;
  } else {
    const bitmap = await createImageBitmap(item.scrubbedBlob);
    try {
      validateCanvasDimensions(bitmap.width, bitmap.height);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Canvas 2D context unavailable');
      }
      ctx.drawImage(bitmap, 0, 0);
      pngBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Failed to encode PNG for clipboard'));
        }, 'image/png');
      });
    } finally {
      bitmap.close();
    }
  }

  await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
}

export function formatBytes(bytes: number): string {
  const abs = Math.abs(bytes);
  if (abs < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (Math.abs(kb) < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

export function generateRandomHex(length = 6): string {
  const arr = new Uint8Array(Math.ceil(length / 2));
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, length);
}

export function sanitizeDisplayFilename(raw: string): string {
  const leaf = raw.split(/[\\/]/).pop() ?? '';
  const cleaned = leaf.replace(BIDI_AND_CONTROL_RE, '').trim();
  return cleaned.slice(0, 200) || 'image';
}

export function sanitizeOutputBase(rawName: string): string {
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

export function buildRandomizedName(ext: string): string {
  return `clean_${generateRandomHex(6)}.${ext}`;
}

export function randomizeQueuedItemName(item: QueuedFile): QueuedFile {
  let nextName = buildRandomizedName(item.outputExt);
  if (nextName === item.randomizedName) {
    nextName = buildRandomizedName(item.outputExt);
  }
  return {
    ...item,
    randomizedName: nextName,
  };
}

export function getOutputFilename(item: QueuedFile, randomize: boolean): string {
  if (randomize) {
    return item.randomizedName;
  }
  const base = sanitizeOutputBase(item.originalName);
  return `${base}_clean.${item.outputExt}`;
}

function getMimeForFormat(format: MetadataReport['format']): { mime: string; ext: string } {
  switch (format) {
    case 'jpeg':
      return { mime: 'image/jpeg', ext: 'jpg' };
    case 'png':
      return { mime: 'image/png', ext: 'png' };
    case 'webp':
      return { mime: 'image/webp', ext: 'webp' };
    case 'heic':
      return { mime: 'image/jpeg', ext: 'jpg' };
    case 'avif':
      return { mime: 'image/jpeg', ext: 'jpg' };
    default:
      throw new Error('Unsupported or unrecognized image format');
  }
}

export function isSupportedImageFile(file: File): boolean {
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return (
    type === 'image/jpeg' ||
    type === 'image/png' ||
    type === 'image/webp' ||
    type === 'image/heic' ||
    type === 'image/heif' ||
    type === 'image/avif' ||
    name.endsWith('.jpg') ||
    name.endsWith('.jpeg') ||
    name.endsWith('.png') ||
    name.endsWith('.webp') ||
    name.endsWith('.heic') ||
    name.endsWith('.heif') ||
    name.endsWith('.avif')
  );
}

function isIsoBmffFtyp(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  );
}

function isAvifHeader(bytes: Uint8Array): boolean {
  if (!isIsoBmffFtyp(bytes)) return false;
  const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
  return brand === 'avif' || brand === 'avis';
}

async function scrubFromSource(
  originalFile: File,
  originalBytes: Uint8Array,
  originalReport: MetadataReport,
  cachedDecodedBlob: Blob | null,
  mode: ScrubMode,
  autoFixOrientation: boolean,
  stripIcc: boolean,
  outputFormat: OutputFormatOption,
  outputQuality: number,
): Promise<{
  scrubbedBlob: Blob;
  scrubbedReport: MetadataReport;
  scrubbedSha256: string;
  decodedSourceBlob: Blob | null;
  outputExt: string;
  autoOriented: boolean;
  reencodedForOrientation: boolean;
}> {
  let workingBlob: Blob = originalFile;
  let workingBytes: Uint8Array = originalBytes;
  let workingFormat = originalReport.format;
  let workingOrientation = originalReport.orientation;
  let decodedSourceBlob: Blob | null = cachedDecodedBlob;
  let heicAutoOriented = false;

  const isAvifInput = workingFormat === 'avif' || isAvifHeader(originalBytes);
  const isHeicInput =
    !isAvifInput &&
    (workingFormat === 'heic' ||
      (workingFormat === 'unknown' && isIsoBmffFtyp(originalBytes)));

  if (isHeicInput) {
    const converted = cachedDecodedBlob ?? (await convertHeicToJpeg(originalFile));
    decodedSourceBlob = converted;
    workingBlob = converted;
    workingBytes = new Uint8Array(await converted.arrayBuffer());
    workingFormat = 'jpeg';
    heicAutoOriented = originalReport.orientation >= 2 && originalReport.orientation <= 8;
    workingOrientation = 1;
  }

  if (isAvifInput) {
    const fallbackFormat = originalReport.technical.hasAlpha ? 'png' : 'jpeg';
    const cleaned = await deepCleanImage(
      workingBlob,
      fallbackFormat,
      workingOrientation,
      autoFixOrientation,
      outputFormat,
      outputQuality,
    );
    const [scrubbedReport, scrubbedSha256] = await Promise.all([
      inspectImageBytes(cleaned.bytes),
      computeSha256Hex(cleaned.bytes.slice().buffer),
    ]);
    return {
      scrubbedBlob: cleaned.blob,
      scrubbedReport,
      scrubbedSha256,
      decodedSourceBlob,
      outputExt: cleaned.ext,
      autoOriented: cleaned.autoOriented,
      reencodedForOrientation: false,
    };
  }

  const needsOrientationBake =
    autoFixOrientation &&
    workingOrientation >= 2 &&
    workingOrientation <= 8 &&
    workingFormat !== 'unknown';

  const needsFormatConversion =
    outputFormat !== 'auto' && outputFormat !== workingFormat;

  if (mode === 'deep' || needsOrientationBake || needsFormatConversion) {
    const cleaned = await deepCleanImage(
      workingBlob,
      workingFormat,
      workingOrientation,
      autoFixOrientation,
      outputFormat,
      outputQuality,
    );
    const [scrubbedReport, scrubbedSha256] = await Promise.all([
      inspectImageBytes(cleaned.bytes),
      computeSha256Hex(cleaned.bytes.slice().buffer),
    ]);
    return {
      scrubbedBlob: cleaned.blob,
      scrubbedReport,
      scrubbedSha256,
      decodedSourceBlob,
      outputExt: cleaned.ext,
      autoOriented: heicAutoOriented || cleaned.autoOriented,
      reencodedForOrientation: mode === 'lossless' && needsOrientationBake && !needsFormatConversion,
    };
  }

  const scrubbedBytes = await stripLosslessBytes(workingBytes, stripIcc);
  const { mime, ext } = getMimeForFormat(workingFormat);
  const scrubbedBuffer = scrubbedBytes.slice().buffer;
  const scrubbedBlob = new Blob([scrubbedBuffer], { type: mime });
  const [scrubbedReport, scrubbedSha256] = await Promise.all([
    inspectImageBytes(scrubbedBytes),
    computeSha256Hex(scrubbedBuffer),
  ]);

  return {
    scrubbedBlob,
    scrubbedReport,
    scrubbedSha256,
    decodedSourceBlob,
    outputExt: ext,
    autoOriented: heicAutoOriented,
    reencodedForOrientation: false,
  };
}

export async function processNewFile(
  file: File,
  mode: ScrubMode,
  autoFixOrientation: boolean,
  stripIcc = false,
  outputFormat: OutputFormatOption = 'auto',
  outputQuality = 95,
): Promise<QueuedFile> {
  const displayName = sanitizeDisplayFilename(file.name);
  if (file.size === 0) {
    throw new Error(`"${displayName}" is empty (0 bytes)`);
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`"${displayName}" exceeds the 100 MB per-file safety limit`);
  }

  const id = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${generateRandomHex(8)}`;
  const rawBuffer = await file.arrayBuffer();
  const originalBytes = new Uint8Array(rawBuffer);

  const [originalReport, originalSha256] = await Promise.all([
    inspectImageBytes(originalBytes),
    computeSha256Hex(rawBuffer),
  ]);

  const allowIsoHeic =
    originalReport.format === 'unknown' &&
    isIsoBmffFtyp(originalBytes) &&
    (file.type.toLowerCase() === 'image/heic' ||
      file.type.toLowerCase() === 'image/heif' ||
      /\.(heic|heif)$/i.test(file.name));

  if (originalReport.format === 'unknown' && !allowIsoHeic) {
    throw new Error(`Unsupported or unrecognized image format for "${displayName}"`);
  }

  const result = await scrubFromSource(
    file,
    originalBytes,
    originalReport,
    null,
    mode,
    autoFixOrientation,
    stripIcc,
    outputFormat,
    outputQuality,
  );
  const thumbnailUrl = URL.createObjectURL(result.scrubbedBlob);
  const scrubbedSize = result.scrubbedBlob.size;
  const sizeDelta = originalBytes.byteLength - scrubbedSize;
  const bytesSaved = Math.max(0, sizeDelta);

  return {
    id,
    originalFile: file,
    originalName: displayName,
    randomizedName: buildRandomizedName(result.outputExt),
    decodedSourceBlob: result.decodedSourceBlob,
    thumbnailUrl,
    status: 'clean',
    originalReport,
    scrubbedBlob: result.scrubbedBlob,
    scrubbedReport: result.scrubbedReport,
    scrubbedSize,
    bytesSaved,
    sizeDelta,
    appliedMode: mode,
    autoOriented: result.autoOriented,
    reencodedForOrientation: result.reencodedForOrientation,
    originalSha256,
    scrubbedSha256: result.scrubbedSha256,
    outputExt: result.outputExt,
    expanded: false,
    rescanCount: 0,
    lastRescannedAt: null,
    error: null,
  };
}

export async function rescrubQueuedItem(
  item: QueuedFile,
  mode: ScrubMode,
  autoFixOrientation: boolean,
  stripIcc = false,
  outputFormat: OutputFormatOption = 'auto',
  outputQuality = 95,
): Promise<QueuedFile> {
  const originalBytes = new Uint8Array(await item.originalFile.arrayBuffer());
  const result = await scrubFromSource(
    item.originalFile,
    originalBytes,
    item.originalReport,
    item.decodedSourceBlob,
    mode,
    autoFixOrientation,
    stripIcc,
    outputFormat,
    outputQuality,
  );
  const newThumbnailUrl = URL.createObjectURL(result.scrubbedBlob);
  const scrubbedSize = result.scrubbedBlob.size;
  const sizeDelta = originalBytes.byteLength - scrubbedSize;
  const bytesSaved = Math.max(0, sizeDelta);
  const dotIdx = item.randomizedName.lastIndexOf('.');
  const randBase = dotIdx > 0 ? item.randomizedName.slice(0, dotIdx) : item.randomizedName;

  return {
    ...item,
    status: 'clean',
    decodedSourceBlob: result.decodedSourceBlob,
    thumbnailUrl: newThumbnailUrl,
    randomizedName: `${randBase}.${result.outputExt}`,
    scrubbedBlob: result.scrubbedBlob,
    scrubbedReport: result.scrubbedReport,
    scrubbedSize,
    bytesSaved,
    sizeDelta,
    appliedMode: mode,
    autoOriented: result.autoOriented,
    reencodedForOrientation: result.reencodedForOrientation,
    scrubbedSha256: result.scrubbedSha256,
    outputExt: result.outputExt,
    error: null,
  };
}

export async function rescanQueuedItem(item: QueuedFile): Promise<QueuedFile> {
  if (!item.scrubbedBlob) {
    return item;
  }
  const bytes = new Uint8Array(await item.scrubbedBlob.arrayBuffer());
  const freshReport = await inspectImageBytes(bytes);
  return {
    ...item,
    scrubbedReport: freshReport,
    rescanCount: item.rescanCount + 1,
    lastRescannedAt: Date.now(),
  };
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function downloadSingleFile(item: QueuedFile, randomize: boolean): void {
  if (!item.scrubbedBlob || item.status !== 'clean') return;
  triggerBlobDownload(item.scrubbedBlob, getOutputFilename(item, randomize));
}

export async function downloadBatchZip(items: QueuedFile[], randomize: boolean): Promise<void> {
  const cleanItems = items.filter((item) => item.status === 'clean' && item.scrubbedBlob);
  if (cleanItems.length === 0) return;

  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const usedNames = new Set<string>();

  for (const item of cleanItems) {
    let filename = getOutputFilename(item, randomize);
    while (usedNames.has(filename.toLowerCase())) {
      const dotIdx = filename.lastIndexOf('.');
      const base = dotIdx > 0 ? filename.slice(0, dotIdx) : filename;
      const ext = dotIdx > 0 ? filename.slice(dotIdx) : '';
      filename = `${base}_${generateRandomHex(4)}${ext}`;
    }
    usedNames.add(filename.toLowerCase());
    if (item.scrubbedBlob) {
      zip.file(filename, item.scrubbedBlob);
    }
  }

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  triggerBlobDownload(zipBlob, 'exifzero_clean_batch.zip');
}
