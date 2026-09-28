import type JSZip from 'jszip';
import { readPage } from '../cbz/cbz';
import { rescheduleJxl } from '../image/jpegxl/decodeJxl';
import { prepareImage } from '../image/prepareImage';
import type { Page } from '../model/manga';
import { measureSince } from '../perf';

/** A page ready to paint: a Blob URL whose image is already decoded, or a decoded bitmap. */
export type PreparedPage = { url: string; image: HTMLImageElement } | { bitmap: ImageBitmap };

type Entry = {
  promise: Promise<PreparedPage>;
  controller: AbortController;
  prepared?: PreparedPage;
  settled: boolean;
  /** Number of page views showing this page. */
  holds: number;
};

export type PageCache = ReturnType<typeof createPageCache>;

/**
 * Prepared pages of one book. Only the pages in the current window (the current spread and its
 * neighbors) and the pages on screen are kept; everything else is aborted or released.
 */
export function createPageCache(zip: JSZip, pages: Page[]) {
  const entries = new Map<number, Entry>();
  /** Page index → priority: 0 for the current spread, 1 for the next, 2 for the previous. */
  let window = new Map<number, number>();
  let idleWaiters: (() => void)[] = [];

  function load(index: number): Promise<PreparedPage> {
    const existing = entries.get(index);
    if (existing) return existing.promise;
    const controller = new AbortController();
    const entry: Entry = { controller, holds: 0, settled: false, promise: prepare(index, controller.signal) };
    entries.set(index, entry);
    entry.promise
      .then(
        (prepared) => (entry.prepared = prepared),
        () => {},
      )
      .finally(() => {
        entry.settled = true;
        notifyIfIdle();
      });
    return entry.promise;
  }

  async function prepare(index: number, signal: AbortSignal): Promise<PreparedPage> {
    const start = performance.now();
    const blob = await readPage(zip, pages[index]);
    signal.throwIfAborted();
    // Pages not in the window are being shown right now, so they are as urgent as the current spread.
    const displayable = await prepareImage(blob, { signal, priority: () => window.get(index) ?? 0 });
    let prepared: PreparedPage;
    if ('bitmap' in displayable) {
      prepared = displayable;
    } else {
      const url = URL.createObjectURL(displayable.blob);
      const image = new Image();
      image.src = url;
      // Decode ahead so the <img> paints at once. Undecodable images are reported by the <img>.
      await image.decode().catch(() => {});
      prepared = { url, image };
    }
    if (signal.aborted) {
      release(prepared);
      throw signal.reason;
    }
    measureSince('page:prepare', start, { page: index });
    return prepared;
  }

  function release(prepared: PreparedPage): void {
    if ('bitmap' in prepared) prepared.bitmap.close();
    else URL.revokeObjectURL(prepared.url);
  }

  function evict(index: number): void {
    const entry = entries.get(index)!;
    entries.delete(index);
    entry.controller.abort();
    if (entry.prepared) release(entry.prepared);
  }

  function notifyIfIdle(): void {
    if (![...window.keys()].every((index) => entries.get(index)?.settled)) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    waiters.forEach((resolve) => resolve());
  }

  return {
    load,

    /** The page's decoded image if it is ready, for reuse (e.g. as a thumbnail source). */
    peek(index: number): ImageBitmap | HTMLImageElement | undefined {
      const prepared = entries.get(index)?.prepared;
      return prepared && ('bitmap' in prepared ? prepared.bitmap : prepared.image);
    },

    /**
     * Sets the pages to keep, as spreads from most to least urgent, and loads them. Pages that left
     * the window are aborted or released unless they are on screen. Neighbors start loading only
     * once the current spread is ready, so preloading never slows down the page being opened.
     */
    setWindow([current, ...neighbors]: number[][]): void {
      const next = new Map(
        [current, ...neighbors].flatMap((spread, priority) => spread.map((index) => [index, priority] as const)),
      );
      window = next;
      for (const [index, entry] of entries) if (!window.has(index) && entry.holds === 0) evict(index);
      rescheduleJxl();
      void Promise.allSettled(current.map(load)).then(() => {
        if (window === next) for (const index of neighbors.flat()) void load(index).catch(() => {});
      });
    },

    /** Keeps a page's resources alive while it is on screen. Returns the release function. */
    hold(index: number): () => void {
      const entry = entries.get(index);
      if (!entry) return () => {};
      entry.holds++;
      return () => {
        entry.holds--;
        if (entry.holds === 0 && entries.get(index) === entry && !window.has(index)) evict(index);
      };
    },

    /** Resolves once every page in the window is loaded, so background work can start. */
    whenIdle(): Promise<void> {
      return new Promise((resolve) => {
        idleWaiters.push(resolve);
        notifyIfIdle();
      });
    },

    /** Releases everything. The cache can still be used afterwards (React may re-run effects). */
    dispose(): void {
      window = new Map();
      for (const index of [...entries.keys()]) evict(index);
    },
  };
}
