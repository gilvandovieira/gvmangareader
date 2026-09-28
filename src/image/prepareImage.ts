import { decodeJxlBitmap, type JxlJob } from './jpegxl/decodeJxl';
import { supportsNativeJxl } from './jpegxl/supportsNativeJxl';

/** A page ready for the screen: a Blob for `<img>`, or pixels decoded by the WASM fallback. */
export type Displayable = { blob: Blob } | { bitmap: ImageBitmap };

/**
 * Returns the original Blob for anything the browser decodes itself, including JPEG XL where it is
 * supported natively. Other JPEG XL is decoded by the WASM fallback straight to an ImageBitmap.
 */
export async function prepareImage(blob: Blob, job: JxlJob): Promise<Displayable> {
  if (blob.type !== 'image/jxl' || (await supportsNativeJxl())) return { blob };
  return { bitmap: await decodeJxlBitmap(blob, job) };
}
