# Architecture

GV Manga Reader is a single-page React app with no backend. Everything happens in the browser: the CBZ file comes from a file picker, and pages are decoded by the browser's image decoder, or by a WebAssembly JPEG XL decoder where the browser has none.

## Layout

```text
src/
├── app/       App shell: file picker, open/error state
├── cbz/       Reading CBZ archives with JSZip
├── image/     Turning page Blobs into something the screen can show, and thumbnails
│   └── jpegxl/  Native JXL detection, the WASM decoder worker and its job queue
├── model/     Manga, Page and reader setting types
├── reader/    Reader UI: toolbar, spreads, page view, thumbnail sidebar
├── storage/   Reader preferences and per-book progress in localStorage
└── perf.ts    User Timing helpers
```

## Opening a file

`openCbz(file)` in `src/cbz/cbz.ts`:

1. Calls `JSZip.loadAsync(file)`. JSZip reads the whole file into memory (`file.arrayBuffer()`) but only parses the ZIP directory; entries are decompressed one at a time later.
2. Keeps entries with a supported image extension, and skips directories, `__MACOSX/` and hidden files (such as `._page.jpg`).
3. Sorts the entry paths with `Intl.Collator` using `{ numeric: true }`, so `p2` comes before `p10`.
4. Returns a `Manga` (`id`, `title` and `pages`) together with the `JSZip` instance. The `id` is `name|size|lastModified` of the file.

A `Page` is just an index and the entry path inside the archive. No image is decompressed at this point. Keeping the whole archive in memory is the largest memory cost left (220 MB for the 168-page test volume); reading entries from `File.slice()` instead would remove it, but needs a different ZIP reader.

## Showing a page

```text
CBZ entry → readPage() → raw Blob → prepareImage() ┬→ Blob → Blob URL, decoded ahead → <img>
                                                   └→ ImageBitmap (WASM JPEG XL) ────→ <canvas>
```

`readPage(zip, page)` decompresses a single entry and wraps it in a `Blob` whose MIME type comes from the file extension. It knows nothing about displaying images.

`prepareImage(blob, job)` in `src/image/prepareImage.ts` returns the original Blob for every format the browser decodes itself. For `image/jxl`:

- `supportsNativeJxl()` decodes a 21-byte JXL image with `new Image()` and `decode()`. The result is cached for the rest of the page's lifetime. This tests the real decoder instead of guessing from the user agent.
- With native support, the original Blob is returned and JPEG XL takes the same `<img>` path as JPEG or PNG.
- Without it, `decodeJxlBitmap()` sends the Blob to the decoder worker, which decodes it with `@jsquash/jxl` (libjxl built for WebAssembly, single-threaded, so it needs no cross-origin isolation), turns the pixels into an `ImageBitmap` and transfers it back without copying. The page draws it on a `<canvas>`, which sizes and fits like an image. There is no intermediate image file: an earlier version encoded a full-size PNG and let `<img>` decode it again, about 150 ms per large page.

### The JPEG XL worker

`src/image/jpegxl/decodeJxl.ts` runs one worker and a job queue on the main thread:

- **One job at a time, by priority.** Every job has a priority function: 0 for the current spread, 1 for the next, 2 for the previous, and `BACKGROUND_PRIORITY` for thumbnails. It is read each time the queue is scheduled, so moving through the book re-ranks waiting jobs (`rescheduleJxl()`).
- **Preemption.** If a waiting job is more urgent than the running one (a page behind a thumbnail, or the new current page behind a preload), the worker is terminated and the running job goes back to the queue. A decode inside WASM can't be interrupted, but terminating the worker is safe, and a new one starts in about 20 ms.
- **Cancellation.** A job whose `AbortSignal` fires is removed if it is waiting, or its worker is terminated if it is running, so an obsolete decode never keeps the CPU busy.
- **Memory.** The WASM heap grows to about 230 MB while decoding a 2160×3072 page and never shrinks. With one worker there is only one such heap, and the worker is terminated after 5 s without work, which frees it.
- If the worker fails to load, the running job reports an error and the next job starts a new worker.

Thumbnails use `decodeJxlThumbnail()`: the worker decodes the page, scales it with `createImageBitmap(…, { resizeWidth })` and returns only a small JPEG.

### Page cache and preloading

`createPageCache()` in `src/reader/pageCache.ts` holds the prepared pages of one book. Whenever the page or layout changes, the reader gives it a window of spreads in priority order: the current, the next and the previous one (`setWindow()`). The cache loads the current spread first and the neighbors once it is ready, so preloading never slows down the page being opened, and drops everything else: loads in progress are aborted, finished pages release their Blob URL or close their bitmap. The window is at most 3 pages in single mode and 6 in double mode.

A prepared page is either a Blob URL with an `Image` that has already been decoded with `image.decode()`, so the `<img>` paints at once, or an `ImageBitmap`. A page that left the window stays prepared while a page view still shows it (`hold()`), so nothing on screen is released under it.

The `usePreparedPage` hook in `src/reader/usePreparedPage.ts` asks the cache for a page and keeps showing the previous one until it is ready, so turning pages doesn't flash an empty screen. While a page is loading it reports `loading`. The page view then marks that page's element `aria-busy` and, after 200 ms, dims the previous page, so a slow decode is not mistaken for the new page.

If a page can't be read or decoded, the reader shows a message in its place and navigation keeps working. Errors from `readPage` and the WASM decoder arrive through the hook; an image the browser itself can't decode is caught by the `<img>` error event.

### Timing

`src/perf.ts` records User Timing measures. They appear in the DevTools Performance panel and in `performance.getEntriesByType('measure')`:

| Measure | What it times |
| --- | --- |
| `zip:extract` | Decompressing one entry |
| `jxl:decode` | The WASM decode, timed inside the worker |
| `jxl:to-bitmap`, `jxl:resize` | Pixels to a page bitmap, or to a thumbnail JPEG, inside the worker |
| `thumbnail:resize` | Scaling a natively decoded or cached page to a thumbnail |
| `page:prepare` | Request until the page is ready to paint (`detail.page` is its index) |
| `page:turn` | Spread change until every page of the spread is painted |

## Reader

`src/reader/Reader.tsx` owns the current page index and the reader preferences, and renders the toolbar, `PageSidebar` and `PageView`.

- **Spreads** are computed by pure functions in `src/reader/spreads.ts`. The state is a single page index; `spreadAt(index, pageCount, layout)` returns the pages shown with it, in reading order: `[index]` in single mode, otherwise pairs that start at page 2 (`first-alone`: 1, 2+3, 4+5, …) or at page 1 (`paired`: 1+2, 3+4, …), with an odd last page alone. Because the spread is derived, switching layout keeps you on the same page.
- **Navigation** works on physical sides. `turn('left')` and `turn('right')` move forward or backward depending on the reading direction, by a whole spread: `stepSpread()` goes to the first page of the next or previous spread. Both the toolbar buttons and the <kbd>←</kbd>/<kbd>→</kbd> keys use them. Clicking a thumbnail sets the index to that page, so the spread containing it is shown.
- **Page view** (`src/reader/PageView.tsx`) gets the spread in screen order from `leftToRight()`, which reverses it for RTL, and renders one `PageImage` per side, each with its own `usePreparedPage`. The sides are keyed by position, so each keeps its previous image until its next one is ready. When the spread changes the view scrolls to the top, and in RTL to the right edge, where reading starts.
- **Fit modes** are CSS only. The spread sits in a scrollable flex container and fits the viewport (Contain), its width or its height. In Contain and Width the pages share the width equally; in Height each keeps its own width. In a two-page Contain spread the left page uses `object-right` and the right page `object-left`, so the pages touch at the spine. Centering uses `m-auto` so spreads that overflow can still be scrolled to their edges.
- **Preferences** (direction, fit mode, reading mode, spread start, sidebar open and position) are loaded from and saved to `localStorage` by `src/storage/preferences.ts`. Each field is validated on its own, and invalid or unavailable storage falls back to the defaults: RTL, Contain, Single, Cover alone, sidebar on the left, open on screens at least 768 px wide.
- **Progress** is stored by `src/storage/progress.ts` under a separate key per book, `gvmangareader.progress:<manga.id>`, and holds only the page index. The reader restores it on open and saves it whenever the page changes. A stored index outside the book is clamped to the first or last page, and anything else invalid starts at page 1. Storage errors are ignored, so reading works without storage. Keys are never removed; each book adds a few dozen bytes.

## Thumbnail sidebar

`src/reader/PageSidebar.tsx` renders a button for every page: a fixed 2:3 box for the thumbnail and the page number. The pages of the current spread get `aria-current="page"` and a highlight, and the first of them is scrolled into view when the page changes.

Thumbnails are loaded lazily. Each box has an `IntersectionObserver` whose root is the sidebar's scrolling list, with a margin of half its height. Only a thumbnail that comes within that margin starts loading, and it first waits until every page in the cache's window is loaded (`whenIdle()`), so thumbnails never compete with the pages being read. Then `makeThumbnail()` in `src/image/makeThumbnail.ts` makes a JPEG 224 px wide:

- from the page cache, if the page is already decoded there: it is only scaled, not decoded again;
- in the JPEG XL worker, at background priority, for JPEG XL the browser can't decode;
- otherwise with `createImageBitmap(blob, { resizeWidth })`, which lets the browser decode and scale in one step.

The full-size image never gets a Blob URL; only the small JPEG does. A thumbnail that scrolls out of range before it is done is aborted.

Loaded thumbnails stay while the book is open, so scrolling back does not decode the page again. Collapsing the sidebar only hides it (`hidden`), so thumbnails survive that too, and a hidden sidebar intersects nothing, so nothing new loads while it is collapsed. All thumbnail URLs are revoked when the reader unmounts, which happens when another book is opened. Thumbnails of the real test volume average about 21 kB, so a 168-page book with every thumbnail loaded holds about 3.5 MB.

There is no virtual scrolling: a few hundred buttons with empty boxes are cheap, and the observer keeps the expensive part lazy.

## Deliberate omissions

These are left out until they are needed: routing, IndexedDB, a PWA/offline mode, reading ZIP entries without loading the whole file, decoding JXL thumbnails at reduced resolution (libjxl can, the WASM build doesn't expose it), detecting landscape (already two-page) images in double mode, virtual scrolling in the sidebar, a multithreaded JXL decoder (it would require cross-origin isolation), and an archive abstraction for CBR/CB7. With a single archive format, CBZ code is called directly.

## Tests

`pnpm test` runs Playwright. The `unit` project tests the spread functions in Node, without a browser. The end-to-end tests run against the Vite dev server in two Chromium projects: `wasm-jxl` (no native JPEG XL, so the WASM path) and `native-jxl` (started with `--enable-features=JXLImageFormat`). They cover page formats, progress, double-page spreads, the sidebar, the page cache (preloading and its bounds, read from the `page:prepare` measures and tracked Blob URLs) and the decoder queue (priorities, and aborting waiting and running jobs). CI runs all of them before deploying. The lazy-thumbnail test builds a 60-page CBZ in the browser with JSZip and tracks Blob URLs by wrapping `URL.createObjectURL` and `URL.revokeObjectURL`. The fixture `tests/fixtures/mixed.cbz` is generated by `make-fixtures.sh` and holds a lossy JXL, a PNG, a JPEG, a corrupt JXL and a JXL transcoded losslessly from JPEG, plus a `ComicInfo.xml` that must be ignored.
