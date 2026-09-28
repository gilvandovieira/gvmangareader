import decode from '@jsquash/jxl/decode';

export type DecodeRequest = {
  blob: Blob;
  /** Return a JPEG thumbnail this wide instead of a full-size bitmap. */
  thumbnailWidth?: number;
};

export type DecodeResponse =
  | { bitmap: ImageBitmap; decodeMs: number; convertMs: number }
  | { thumbnail: Blob; decodeMs: number; convertMs: number }
  | { error: string };

/**
 * Decodes one JPEG XL Blob. Pages come back as an ImageBitmap, transferred without copying, which
 * the page draws on a canvas. Thumbnails are scaled down here, so only a small JPEG leaves the worker.
 */
onmessage = async ({ data: { blob, thumbnailWidth } }: MessageEvent<DecodeRequest>) => {
  try {
    let start = performance.now();
    const image = await decode(await blob.arrayBuffer());
    const decodeMs = performance.now() - start;
    start = performance.now();
    if (thumbnailWidth) {
      const small = await createImageBitmap(image, { resizeWidth: thumbnailWidth, resizeQuality: 'high' });
      const canvas = new OffscreenCanvas(small.width, small.height);
      canvas.getContext('2d')!.drawImage(small, 0, 0);
      small.close();
      const thumbnail = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
      postMessage({ thumbnail, decodeMs, convertMs: performance.now() - start } satisfies DecodeResponse);
    } else {
      const bitmap = await createImageBitmap(image);
      postMessage({ bitmap, decodeMs, convertMs: performance.now() - start } satisfies DecodeResponse, {
        transfer: [bitmap],
      });
    }
  } catch (error) {
    postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies DecodeResponse);
  }
};
