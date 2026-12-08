export async function convertHeicToJpeg(file: File | Blob): Promise<Blob> {
  const { default: heic2any } = await import('heic2any');
  const result = await heic2any({
    blob: file,
    toType: 'image/jpeg',
    quality: 0.95,
  });

  if (Array.isArray(result)) {
    if (result.length === 0) {
      throw new Error('HEIC conversion produced no image frames');
    }
    return result[0];
  }

  return result;
}
