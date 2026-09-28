import type JSZip from 'jszip';
import { useEffect, useState } from 'react';
import { readPage } from '../cbz/cbz';
import { prepareImage } from '../image/prepareImage';
import type { Page } from '../model/manga';

/** A page ready to paint: a Blob URL for `<img>`, or a bitmap decoded by the WASM fallback. */
export type ShownImage = { url: string } | { bitmap: ImageBitmap };

type LoadedPage = { page?: Page; image?: ShownImage; error?: string };

/**
 * Inflates one page and makes it displayable. The previous image stays in `image` until the next
 * page is ready, so page turns don't flash empty, and is released only after it has left the DOM.
 */
export function usePageUrl(
  zip: JSZip,
  page: Page,
): { shown?: Page; image?: ShownImage; error?: string; loading: boolean } {
  const [loaded, setLoaded] = useState<LoadedPage>({});

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    readPage(zip, page)
      .then((blob) => prepareImage(blob, { signal, priority: () => 0 }))
      .then(
        (displayable) => {
          if (signal.aborted) {
            if ('bitmap' in displayable) displayable.bitmap.close();
            return;
          }
          const image = 'bitmap' in displayable ? displayable : { url: URL.createObjectURL(displayable.blob) };
          setLoaded({ page, image });
        },
        (error: unknown) => {
          if (!signal.aborted) setLoaded({ page, error: error instanceof Error ? error.message : String(error) });
        },
      );
    return () => controller.abort();
  }, [zip, page]);

  // Cleanup runs after the next image is committed, or on unmount.
  useEffect(() => {
    const { image } = loaded;
    return () => {
      if (!image) return;
      if ('bitmap' in image) image.bitmap.close();
      else URL.revokeObjectURL(image.url);
    };
  }, [loaded]);

  const current = loaded.page === page;
  return { shown: loaded.page, image: loaded.image, error: current ? loaded.error : undefined, loading: !current };
}
