# GV Manga Reader

A manga reader for `.cbz` files that runs entirely in your browser. There is no server, no account and no upload: the archive is opened locally and never leaves your device.

**Live app:** https://gilvandovieira.github.io/gvmangareader/

## Features

- Open a local `.cbz` file.
- Pages are decompressed only when needed: the current spread first, then the next and previous ones in the background, so large volumes open quickly and page turns are immediate.
- Pages are ordered with natural sort (`page2` comes before `page10`).
- Right-to-left (manga) or left-to-right reading direction.
- Fit modes: **Contain** (whole page), **Width** and **Height**.
- **Single** or **Double** page layout. Double shows two-page spreads with no gap, so artwork across the spine lines up; page 1 is shown alone (**Cover alone**, like a printed book) or paired with page 2 (**Cover paired**).
- A thumbnail sidebar to see where you are and jump to any page. It can be collapsed and docked left or right. Thumbnails are made only for pages near the visible part of the list.
- Keyboard navigation with <kbd>←</kbd> and <kbd>→</kbd>, one page or one spread at a time.
- Page counter (`page / total`, or `first–second / total` for a spread).
- Reading direction, fit mode, page layout and the sidebar's state are remembered in the browser (`localStorage`).
- Each book reopens at the page where you left off.
- JPEG XL pages work in every browser: natively where supported, otherwise through a WebAssembly decoder.

## Usage

1. Open the [live app](https://gilvandovieira.github.io/gvmangareader/) or run it locally (see below).
2. Click **Open CBZ** and choose a file.
3. Turn pages with the arrow buttons in the toolbar or the arrow keys, or click a page in the **Thumbnails** sidebar.

The arrow keys follow the physical side of the page. In **RTL** mode, <kbd>←</kbd> goes to the next page and <kbd>→</kbd> to the previous one, like turning pages in a printed manga. In **LTR** mode it is the other way around. In a double-page spread the first page is on the right in RTL (`13 | 12`) and on the left in LTR (`12 | 13`).

## Supported files

A CBZ is a ZIP archive of images. These entries are shown as pages:

| Extension             | Notes                                                                                   |
| --------------------- | --------------------------------------------------------------------------------------- |
| `.jpg`, `.jpeg`       |                                                                                         |
| `.png`                |                                                                                         |
| `.webp`               |                                                                                         |
| `.gif`                |                                                                                         |
| `.avif`               |                                                                                         |
| `.jxl` (JPEG XL)      | Decoded natively where the browser supports it, otherwise by a WASM decoder (see below). |

Other entries (`ComicInfo.xml`, text files, `__MACOSX/` and other hidden files) are ignored. CBR (RAR) and CB7 (7z) archives are not supported.

### JPEG XL

Most browsers can't show JPEG XL yet. The reader tests this once per visit by decoding a tiny JXL image. Where it fails, JXL pages are decoded by [libjxl compiled to WebAssembly](https://github.com/jamsinclair/jSquash/tree/main/packages/jxl) in a Web Worker, which hands the decoded pixels straight to a `<canvas>`. The decoder (about 320 kB gzipped) is downloaded only when the first such page is opened.

The reader keeps the current spread ready and preloads the next and the previous one, so turning pages while reading shows the new page in about 30 ms, whichever decoder is used. Only a jump elsewhere in the book, or paging faster than pages decode, waits for decoding. The WASM decoder is single-threaded and takes about 0.85 s for a 2160×3072 page (two of them for a double spread); native decoding in Chromium takes about 0.2 s.

## Reading progress

The current page is saved in `localStorage` for each book (in double mode, the spread's first page). A book is identified by its file name, size and last-modified time, so a renamed or re-saved file starts again from page 1. Progress is kept only in this browser.

## Development

Requirements: [Node.js](https://nodejs.org/) 24 and [pnpm](https://pnpm.io/) 12 (the exact version is pinned in `package.json`).

```sh
pnpm install
pnpm dev        # start the dev server
pnpm typecheck  # TypeScript check
pnpm build      # typecheck + production build into dist/
pnpm preview    # serve the production build locally
pnpm test       # unit tests and end-to-end tests in Chromium (Playwright)
```

The spread functions are unit-tested in Node. The end-to-end tests run twice: in plain Chromium, which uses the WASM decoder, and with Chromium's JPEG XL support turned on (`--enable-features=JXLImageFormat`). They need Playwright's Chromium (`pnpm exec playwright install chromium`). The fixture `tests/fixtures/mixed.cbz` mixes JXL, PNG, JPEG and a corrupt JXL page; `tests/fixtures/make-fixtures.sh` regenerates it.

Stack: React, TypeScript, Vite, Tailwind CSS, [JSZip](https://stuk.github.io/jszip/) and [@jsquash/jxl](https://github.com/jamsinclair/jSquash/tree/main/packages/jxl). See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the code is organized.

## Deployment

The app is a static site published to GitHub Pages by [`.github/workflows/pages.yml`](.github/workflows/pages.yml):

- **Pull requests:** install dependencies, typecheck, build, and run the unit and end-to-end tests (Playwright installs its Chromium in CI).
- **Pushes to `main`** (or a manual run): the same, then deploy `dist/` to GitHub Pages. A failing test stops the deployment.

Vite is configured with `base: './'`, so the build uses relative asset paths and works under any repository name or path. In the repository settings, **Pages → Source** must be set to **GitHub Actions**.
