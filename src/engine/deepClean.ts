import type { OutputFormatOption } from '../types/exif';
import { stripLosslessBytes } from './wasmBridge';

export const MAX_CANVAS_EDGE = 16_384;
export const MAX_CANVAS_PIXELS = 67_108_864;

export interface DeepCleanResult {
  blob: Blob;
  bytes: Uint8Array;
  mimeType: string;
  ext: string;
  autoOriented: boolean;
}

export function validateCanvasDimensions(width: number, height: number): void {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_CANVAS_EDGE ||
    height > MAX_CANVAS_EDGE ||
    width * height > MAX_CANVAS_PIXELS
  ) {
    throw new Error(
      `Image dimensions (${width}×${height}) exceed safe browser canvas limits (max ${MAX_CANVAS_EDGE}px edge / 64 MP)`,
    );
  }
}

async function decodeRawBitmap(
  blob: Blob,
): Promise<{
  source: ImageBitmap | HTMLImageElement;
  width: number;
  height: number;
  rawOrientationApplied: boolean;
}> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'none' });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        rawOrientationApplied: false,
      };
    } catch {
      const bitmap = await createImageBitmap(blob);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        rawOrientationApplied: true,
      };
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode image in browser canvas'));
      el.src = url;
    });
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      rawOrientationApplied: true,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function getTargetOutputFormat(
  sourceFormat: string,
  outputFormat: OutputFormatOption,
  qualityPercent: number,
): { mimeType: string; ext: string; quality?: number } {
  const effective = outputFormat === 'auto' ? sourceFormat : outputFormat;
  const clampedQuality = Math.min(100, Math.max(50, qualityPercent)) / 100;

  switch (effective) {
    case 'png':
      return { mimeType: 'image/png', ext: 'png' };
    case 'webp':
      return { mimeType: 'image/webp', ext: 'webp', quality: clampedQuality };
    default:
      return { mimeType: 'image/jpeg', ext: 'jpg', quality: clampedQuality };
  }
}

function resolveActualOutputFormat(
  actualMime: string,
  fallback: { mimeType: string; ext: string },
): { mimeType: string; ext: string } {
  switch (actualMime) {
    case 'image/png':
      return { mimeType: 'image/png', ext: 'png' };
    case 'image/webp':
      return { mimeType: 'image/webp', ext: 'webp' };
    case 'image/jpeg':
      return { mimeType: 'image/jpeg', ext: 'jpg' };
    default:
      return fallback;
  }
}

function applyExifOrientationTransform(
  ctx: CanvasRenderingContext2D,
  orientation: number,
  w: number,
  h: number,
): void {
  switch (orientation) {
    case 2:
      ctx.transform(-1, 0, 0, 1, w, 0);
      break;
    case 3:
      ctx.transform(-1, 0, 0, -1, w, h);
      break;
    case 4:
      ctx.transform(1, 0, 0, -1, 0, h);
      break;
    case 5:
      ctx.transform(0, 1, 1, 0, 0, 0);
      break;
    case 6:
      ctx.transform(0, 1, -1, 0, h, 0);
      break;
    case 7:
      ctx.transform(0, -1, -1, 0, h, w);
      break;
    case 8:
      ctx.transform(0, -1, 1, 0, 0, w);
      break;
    default:
      break;
  }
}

export async function deepCleanImage(
  blob: Blob,
  format: string,
  orientation: number,
  autoFixOrientation: boolean,
  outputFormat: OutputFormatOption = 'auto',
  qualityPercent = 95,
): Promise<DeepCleanResult> {
  const { source, width, height, rawOrientationApplied } = await decodeRawBitmap(blob);

  try {
    validateCanvasDimensions(width, height);

    const hasOrientation = orientation >= 2 && orientation <= 8;
    const shouldTransform = autoFixOrientation && !rawOrientationApplied && hasOrientation;
    const swapDimensions = shouldTransform && orientation >= 5 && orientation <= 8;

    const canvas = document.createElement('canvas');
    canvas.width = swapDimensions ? height : width;
    canvas.height = swapDimensions ? width : height;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Browser 2D canvas context unavailable');
    }

    ctx.save();
    if (shouldTransform) {
      applyExifOrientationTransform(ctx, orientation, width, height);
    }
    ctx.drawImage(source, 0, 0);
    ctx.restore();

    const { mimeType, ext, quality } = getTargetOutputFormat(format, outputFormat, qualityPercent);
    const canvasBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (result) {
            resolve(result);
          } else {
            reject(new Error('Canvas export returned empty blob'));
          }
        },
        mimeType,
        quality,
      );
    });

    const resolved = resolveActualOutputFormat(canvasBlob.type, { mimeType, ext });
    const rawBytes = new Uint8Array(await canvasBlob.arrayBuffer());
    const verifiedBytes = await stripLosslessBytes(rawBytes, true);
    const finalBlob = new Blob([verifiedBytes.slice()], { type: resolved.mimeType });

    return {
      blob: finalBlob,
      bytes: verifiedBytes,
      mimeType: resolved.mimeType,
      ext: resolved.ext,
      autoOriented: shouldTransform || (autoFixOrientation && rawOrientationApplied && hasOrientation),
    };
  } finally {
    if ('close' in source && typeof source.close === 'function') {
      source.close();
    }
  }
}
