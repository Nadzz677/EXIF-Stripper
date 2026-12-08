import { stripLosslessBytes } from './wasmBridge';

export interface DeepCleanResult {
  blob: Blob;
  bytes: Uint8Array;
  mimeType: string;
  ext: string;
  autoOriented: boolean;
}

async function decodeRawBitmap(
  blob: Blob,
): Promise<{ source: ImageBitmap | HTMLImageElement; width: number; height: number; rawOrientationApplied: boolean }> {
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
      // Fallback for environments where imageOrientation: 'none' is unsupported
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

function getTargetOutputFormat(format: string): { mimeType: string; ext: string; quality?: number } {
  switch (format) {
    case 'png':
      return { mimeType: 'image/png', ext: 'png' };
    case 'webp':
      return { mimeType: 'image/webp', ext: 'webp', quality: 0.94 };
    default:
      return { mimeType: 'image/jpeg', ext: 'jpg', quality: 0.95 };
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
): Promise<DeepCleanResult> {
  const { source, width, height, rawOrientationApplied } = await decodeRawBitmap(blob);

  try {
    const shouldTransform =
      autoFixOrientation && !rawOrientationApplied && orientation >= 2 && orientation <= 8;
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

    const { mimeType, ext, quality } = getTargetOutputFormat(format);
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

    const rawBytes = new Uint8Array(await canvasBlob.arrayBuffer());
    const verifiedBytes = await stripLosslessBytes(rawBytes);
    const finalBlob = new Blob([verifiedBytes.slice()], { type: mimeType });

    return {
      blob: finalBlob,
      bytes: verifiedBytes,
      mimeType,
      ext,
      autoOriented: shouldTransform || (autoFixOrientation && rawOrientationApplied && orientation !== 1),
    };
  } finally {
    if ('close' in source && typeof source.close === 'function') {
      source.close();
    }
  }
}
