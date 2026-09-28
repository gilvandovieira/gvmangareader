import { measureSince } from '../perf';
import { decodeJxlThumbnail, type JxlJob } from './jpegxl/decodeJxl';
import { supportsNativeJxl } from './jpegxl/supportsNativeJxl';

/**
 * Makes a JPEG thumbnail `width` pixels wide. `source` is a raw page Blob, or an image that is
 * already decoded (a cached page), which is then only scaled. JPEG XL the browser can't decode is
 * decoded and scaled inside the WASM worker, so no full-size copy reaches this thread.
 */
export async function makeThumbnail(
  source: Blob | ImageBitmap | HTMLImageElement,
  width: number,
  job: JxlJob,
): Promise<Blob> {
  if (source instanceof Blob && source.type === 'image/jxl' && !(await supportsNativeJxl())) {
    return decodeJxlThumbnail(source, width, job);
  }
  const start = performance.now();
  const bitmap = await createImageBitmap(source, { resizeWidth: width, resizeQuality: 'high' });
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    return await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  } finally {
    bitmap.close();
    measureSince('thumbnail:resize', start);
  }
}
