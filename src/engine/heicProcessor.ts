import { validateCanvasDimensions } from './deepClean';

const HEIC_DECODE_TIMEOUT_MS = 30_000;

async function tryNativeHeicDecode(file: File | Blob): Promise<Blob | null> {
  if (typeof createImageBitmap !== 'function') {
    return null;
  }

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    validateCanvasDimensions(bitmap.width, bitmap.height);

    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return null;
    }
    ctx.drawImage(bitmap, 0, 0);

    return await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.95);
    });
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

export async function convertHeicToJpeg(file: File | Blob): Promise<Blob> {
  const nativeBlob = await tryNativeHeicDecode(file);
  if (nativeBlob) {
    return nativeBlob;
  }

  const { default: heic2any } = await import('heic2any');

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      heic2any({
        blob: file,
        toType: 'image/jpeg',
        quality: 0.95,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('HEIC decoding timed out after 30 seconds')),
          HEIC_DECODE_TIMEOUT_MS,
        );
      }),
    ]);

    if (Array.isArray(result)) {
      if (result.length === 0) {
        throw new Error('HEIC conversion produced no image frames');
      }
      return result[0];
    }

    return result;
  } catch (err) {
    if (err instanceof Error) {
      throw err;
    }
    const msg =
      typeof err === 'object' && err !== null && 'message' in err
        ? String((err as { message: unknown }).message)
        : String(err);
    throw new Error(msg || 'HEIC conversion failed');
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
