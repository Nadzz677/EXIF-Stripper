import type { MetadataReport, QueuedFile, ScrubMode } from '../types/exif';
import { deepCleanImage } from './deepClean';
import { convertHeicToJpeg } from './heicProcessor';
import { inspectImageBytes, stripLosslessBytes } from './wasmBridge';

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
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

export function buildRandomizedName(ext: string): string {
  return `clean_${generateRandomHex(6)}.${ext}`;
}

export function getOutputFilename(item: QueuedFile, randomize: boolean): string {
  if (randomize) {
    return item.randomizedName;
  }
  const dotIdx = item.originalName.lastIndexOf('.');
  const base = dotIdx > 0 ? item.originalName.slice(0, dotIdx) : item.originalName;
  return `${base}_clean.${item.outputExt}`;
}

function getMimeForFormat(format: MetadataReport['format'], fallbackFileType: string): { mime: string; ext: string } {
  switch (format) {
    case 'jpeg':
      return { mime: 'image/jpeg', ext: 'jpg' };
    case 'png':
      return { mime: 'image/png', ext: 'png' };
    case 'webp':
      return { mime: 'image/webp', ext: 'webp' };
    case 'heic':
      return { mime: 'image/jpeg', ext: 'jpg' };
    default:
      return {
        mime: fallbackFileType || 'image/jpeg',
        ext: 'jpg',
      };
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
    name.endsWith('.jpg') ||
    name.endsWith('.jpeg') ||
    name.endsWith('.png') ||
    name.endsWith('.webp') ||
    name.endsWith('.heic') ||
    name.endsWith('.heif')
  );
}

async function scrubFromSource(
  originalFile: File,
  originalBytes: Uint8Array,
  originalReport: MetadataReport,
  mode: ScrubMode,
  autoFixOrientation: boolean,
): Promise<{
  scrubbedBlob: Blob;
  scrubbedBytes: Uint8Array;
  scrubbedReport: MetadataReport;
  outputExt: string;
  autoOriented: boolean;
  previewBlob: Blob;
}> {
  let workingBlob: Blob = originalFile;
  let workingFormat = originalReport.format;
  let previewBlob: Blob = originalFile;

  if (workingFormat === 'heic' || originalFile.name.toLowerCase().endsWith('.heic') || originalFile.name.toLowerCase().endsWith('.heif')) {
    const converted = await convertHeicToJpeg(originalFile);
    workingBlob = converted;
    previewBlob = converted;
    workingFormat = 'jpeg';
  }

  const needsOrientationBake =
    autoFixOrientation &&
    originalReport.orientation >= 2 &&
    originalReport.orientation <= 8 &&
    workingFormat !== 'unknown';

  if (mode === 'deep' || needsOrientationBake || workingFormat !== originalReport.format) {
    const cleaned = await deepCleanImage(
      workingBlob,
      workingFormat,
      originalReport.orientation,
      autoFixOrientation,
    );
    const scrubbedReport = await inspectImageBytes(cleaned.bytes);
    return {
      scrubbedBlob: cleaned.blob,
      scrubbedBytes: cleaned.bytes,
      scrubbedReport,
      outputExt: cleaned.ext,
      autoOriented: cleaned.autoOriented,
      previewBlob,
    };
  }

  const scrubbedBytes = await stripLosslessBytes(originalBytes);
  const { mime, ext } = getMimeForFormat(originalReport.format, originalFile.type);
  const scrubbedBlob = new Blob([scrubbedBytes.slice()], { type: mime });
  const scrubbedReport = await inspectImageBytes(scrubbedBytes);

  return {
    scrubbedBlob,
    scrubbedBytes,
    scrubbedReport,
    outputExt: ext,
    autoOriented: false,
    previewBlob,
  };
}

export async function processNewFile(
  file: File,
  mode: ScrubMode,
  autoFixOrientation: boolean,
): Promise<QueuedFile> {
  const id = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${generateRandomHex(8)}`;
  const originalBytes = new Uint8Array(await file.arrayBuffer());
  const originalReport = await inspectImageBytes(originalBytes);

  if (originalReport.format === 'unknown') {
    throw new Error(`Unsupported or unrecognized image format for "${file.name}"`);
  }

  const result = await scrubFromSource(file, originalBytes, originalReport, mode, autoFixOrientation);
  const thumbnailUrl = URL.createObjectURL(result.previewBlob);
  const scrubbedSize = result.scrubbedBytes.byteLength;
  const bytesSaved = Math.max(0, originalBytes.byteLength - scrubbedSize);

  return {
    id,
    originalFile: file,
    originalName: file.name,
    randomizedName: buildRandomizedName(result.outputExt),
    originalBytes,
    thumbnailUrl,
    status: 'clean',
    originalReport,
    scrubbedBlob: result.scrubbedBlob,
    scrubbedBytes: result.scrubbedBytes,
    scrubbedReport: result.scrubbedReport,
    scrubbedSize,
    bytesSaved,
    appliedMode: mode,
    autoOriented: result.autoOriented,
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
): Promise<QueuedFile> {
  const result = await scrubFromSource(
    item.originalFile,
    item.originalBytes,
    item.originalReport,
    mode,
    autoFixOrientation,
  );
  const scrubbedSize = result.scrubbedBytes.byteLength;
  const bytesSaved = Math.max(0, item.originalBytes.byteLength - scrubbedSize);
  const dotIdx = item.randomizedName.lastIndexOf('.');
  const randBase = dotIdx > 0 ? item.randomizedName.slice(0, dotIdx) : item.randomizedName;

  return {
    ...item,
    status: 'clean',
    randomizedName: `${randBase}.${result.outputExt}`,
    scrubbedBlob: result.scrubbedBlob,
    scrubbedBytes: result.scrubbedBytes,
    scrubbedReport: result.scrubbedReport,
    scrubbedSize,
    bytesSaved,
    appliedMode: mode,
    autoOriented: result.autoOriented,
    outputExt: result.outputExt,
    error: null,
  };
}

export async function rescanQueuedItem(item: QueuedFile): Promise<QueuedFile> {
  if (!item.scrubbedBytes) {
    return item;
  }
  const freshReport = await inspectImageBytes(item.scrubbedBytes);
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
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadSingleFile(item: QueuedFile, randomize: boolean): void {
  if (!item.scrubbedBlob) return;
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
    if (usedNames.has(filename)) {
      const dotIdx = filename.lastIndexOf('.');
      const base = dotIdx > 0 ? filename.slice(0, dotIdx) : filename;
      const ext = dotIdx > 0 ? filename.slice(dotIdx) : '';
      filename = `${base}_${generateRandomHex(4)}${ext}`;
    }
    usedNames.add(filename);
    if (item.scrubbedBytes) {
      zip.file(filename, item.scrubbedBytes);
    } else if (item.scrubbedBlob) {
      zip.file(filename, item.scrubbedBlob);
    }
  }

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  triggerBlobDownload(zipBlob, 'exifzero_clean_batch.zip');
}
