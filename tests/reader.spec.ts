import { expect, test, type Page } from '@playwright/test';

const FIXTURE = 'tests/fixtures/mixed.cbz';

async function openFixture(page: Page) {
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles(FIXTURE);
}

/**
 * Waits until page `n` is fully shown. Returns how: `canvas` for a page decoded by the WASM
 * fallback, otherwise the MIME type of the Blob behind the `<img>`.
 */
async function expectShown(page: Page, n: number, total = 5): Promise<string> {
  await expect(page.getByText(`${n} / ${total}`)).toBeVisible();
  await expect(page.locator('[aria-busy=true]')).toHaveCount(0);
  const image = page.getByRole('img', { name: `Page ${n}`, exact: true });
  await expect
    .poll(() =>
      image.evaluate((el: HTMLImageElement | HTMLCanvasElement) =>
        el instanceof HTMLCanvasElement ? el.width : el.complete && el.naturalWidth,
      ),
    )
    .toBe(300);
  return image.evaluate(async (el: HTMLImageElement | HTMLCanvasElement) =>
    el instanceof HTMLCanvasElement ? 'canvas' : (await (await fetch(el.src)).blob()).type,
  );
}

test('discovers .jxl entries as image/jxl pages', async ({ page }) => {
  await page.goto('/');
  const pages = await page.evaluate(async () => {
    const cbzModule = '/src/cbz/cbz.ts';
    const { openCbz, readPage } = await import(cbzModule);
    const data = await (await fetch('/tests/fixtures/mixed.cbz')).blob();
    const { manga, zip } = await openCbz(new File([data], 'mixed.cbz'));
    return Promise.all(
      manga.pages.map(async (p: { path: string }) => [p.path, (await readPage(zip, p)).type]),
    );
  });
  expect(pages).toEqual([
    ['01.jxl', 'image/jxl'],
    ['02.png', 'image/png'],
    ['03.jpg', 'image/jpeg'],
    ['04.jxl', 'image/jxl'],
    ['05.jxl', 'image/jxl'],
  ]);
});

test('shows JXL, PNG and JPEG pages and keeps working after a broken JXL page', async ({ page }) => {
  const jxlShownAs = test.info().project.name === 'native-jxl' ? 'image/jxl' : 'canvas';
  const next = page.getByRole('button', { name: 'Next page' });
  const previous = page.getByRole('button', { name: 'Previous page' });
  await openFixture(page);

  expect(await expectShown(page, 1)).toBe(jxlShownAs);
  await next.click();
  expect(await expectShown(page, 2)).toBe('image/png');
  await next.click();
  expect(await expectShown(page, 3)).toBe('image/jpeg');

  await next.click();
  await expect(page.getByRole('alert')).toContainText('age 4');
  await expect(page.getByRole('img')).toHaveCount(0);

  await next.click();
  expect(await expectShown(page, 5)).toBe(jxlShownAs);
  for (let n = 4; n >= 1; n--) await previous.click();
  expect(await expectShown(page, 1)).toBe(jxlShownAs);
});

test('keeps working when the WASM decoder cannot be loaded', async ({ page }) => {
  test.skip(test.info().project.name === 'native-jxl', 'The decoder is not used with native support.');
  await page.route('**/*.wasm', (route) => route.abort());
  await openFixture(page);

  await expect(page.getByRole('alert')).toContainText('Could not load page 1');
  await page.getByRole('button', { name: 'Next page' }).click();
  expect(await expectShown(page, 2)).toBe('image/png');
});

test.describe('reading progress', () => {
  const progressKeys = (page: Page) =>
    page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('gvmangareader.progress:')));

  test('resumes a reopened file at the last page read', async ({ page }) => {
    await openFixture(page);
    await page.getByRole('button', { name: 'Next page' }).click();
    await page.getByRole('button', { name: 'Next page' }).click();
    await expectShown(page, 3);

    await openFixture(page);
    await expectShown(page, 3);
    expect(await progressKeys(page)).toHaveLength(1);
  });

  test('clamps out-of-range and ignores invalid saved pages', async ({ page }) => {
    await openFixture(page);
    await expectShown(page, 1);
    const [key] = await progressKeys(page);

    await page.evaluate((key) => localStorage.setItem(key, '99'), key);
    await openFixture(page);
    await expectShown(page, 5);

    await page.evaluate((key) => localStorage.setItem(key, 'not a number'), key);
    await openFixture(page);
    await expectShown(page, 1);
  });

  test('reads normally when storage throws', async ({ page }) => {
    await page.addInitScript(() => {
      const fail = () => {
        throw new DOMException('Storage disabled', 'SecurityError');
      };
      Storage.prototype.getItem = fail;
      Storage.prototype.setItem = fail;
    });
    await openFixture(page);
    await expectShown(page, 1);
    await page.getByRole('button', { name: 'Next page' }).click();
    await expectShown(page, 2);
  });
});

test.describe('double-page mode', () => {
  /** Names of the page images on screen, from left to right, once all have loaded. */
  async function shownLeftToRight(page: Page): Promise<string[]> {
    await expect(page.locator('[aria-busy=true]')).toHaveCount(0);
    const images = await page.getByRole('img', { name: /^Page \d+$/ }).all();
    const placed = await Promise.all(
      images.map(async (image) => ({
        name: (await image.getAttribute('alt')) ?? (await image.getAttribute('aria-label')),
        x: (await image.boundingBox())!.x,
      })),
    );
    return placed.sort((a, b) => a.x - b.x).map(({ name }) => name!);
  }

  test('shows page 1 alone, then pairs, in reading-direction order', async ({ page }) => {
    const next = page.getByRole('button', { name: 'Next page' });
    const previous = page.getByRole('button', { name: 'Previous page' });
    await openFixture(page);
    await page.getByRole('button', { name: 'Double' }).click();

    await expect(page.getByText('1 / 5')).toBeVisible();
    expect(await shownLeftToRight(page)).toEqual(['Page 1']);

    await next.click();
    await expect(page.getByText('2–3 / 5')).toBeVisible();
    expect(await shownLeftToRight(page)).toEqual(['Page 3', 'Page 2']);
    // The two pages meet at the spine: each is pushed toward the other.
    const positions = await page
      .getByRole('img', { name: /^Page \d+$/ })
      .evaluateAll((images) => images.map((image) => getComputedStyle(image).objectPosition));
    expect(positions).toEqual(['100% 50%', '0% 50%']);

    await next.click();
    await expect(page.getByText('4–5 / 5')).toBeVisible();
    await expect(page.getByRole('alert')).toContainText(/page 4/i);
    expect(await shownLeftToRight(page)).toEqual(['Page 5']);
    await expect(next).toBeDisabled();

    await page.getByRole('button', { name: 'LTR' }).click();
    await previous.click();
    await expect(page.getByText('2–3 / 5')).toBeVisible();
    expect(await shownLeftToRight(page)).toEqual(['Page 2', 'Page 3']);
    await previous.click();
    await expect(page.getByText('1 / 5')).toBeVisible();
  });

  test('pairs page 1 with page 2 when the cover is paired', async ({ page }) => {
    await openFixture(page);
    await page.getByRole('button', { name: 'Double' }).click();
    await page.getByRole('button', { name: 'Cover paired' }).click();
    await expect(page.getByText('1–2 / 5')).toBeVisible();
    await page.getByRole('button', { name: 'Next page' }).click();
    await expect(page.getByText('3–4 / 5')).toBeVisible();
  });

  test('remembers the layout and resumes at the same spread', async ({ page }) => {
    await openFixture(page);
    await page.getByRole('button', { name: 'LTR' }).click();
    await page.getByRole('button', { name: 'Double' }).click();
    await page.getByRole('button', { name: 'Next page' }).click();
    await page.getByRole('button', { name: 'Next page' }).click();
    await expect(page.getByText('4–5 / 5')).toBeVisible();

    await openFixture(page);
    await expect(page.getByText('4–5 / 5')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Double' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'LTR' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Cover alone' })).toHaveAttribute('aria-pressed', 'true');
  });
});

test.describe('page sidebar', () => {
  const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Page thumbnails' });
  const thumbnail = (page: Page, n: number) => sidebar(page).getByRole('button', { name: `Page ${n}`, exact: true });

  test('lists every page, highlights the current spread and jumps to a clicked page', async ({ page }) => {
    await openFixture(page);
    await expect(sidebar(page).getByRole('button', { name: /^Page \d+$/ })).toHaveCount(5);
    await expect(thumbnail(page, 1)).toHaveAttribute('aria-current', 'page');
    await expect(thumbnail(page, 1).locator('img')).toBeVisible();

    await thumbnail(page, 3).click();
    await expectShown(page, 3);
    await expect(thumbnail(page, 3)).toHaveAttribute('aria-current', 'page');
    await expect(thumbnail(page, 1)).not.toHaveAttribute('aria-current');

    await page.getByRole('button', { name: 'Double' }).click();
    await thumbnail(page, 5).click();
    await expect(page.getByText('4–5 / 5')).toBeVisible();
    await expect(thumbnail(page, 4)).toHaveAttribute('aria-current', 'page');
    await expect(thumbnail(page, 5)).toHaveAttribute('aria-current', 'page');
    await expect(thumbnail(page, 3)).not.toHaveAttribute('aria-current');
  });

  test('collapses and moves to either side, and remembers both', async ({ page }) => {
    const toggle = page.getByRole('button', { name: 'Thumbnails' });
    await openFixture(page);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');

    await toggle.click();
    await expect(sidebar(page)).toBeHidden();
    await openFixture(page);
    await expect(sidebar(page)).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');

    await toggle.click();
    await expect(sidebar(page)).toBeVisible();
    expect((await sidebar(page).boundingBox())!.x).toBe(0);
    await sidebar(page).getByRole('button', { name: 'Move to right' }).click();
    const width = page.viewportSize()!.width;
    await expect.poll(async () => { const box = (await sidebar(page).boundingBox())!; return box.x + box.width; }).toBe(width);

    await openFixture(page);
    await expect(sidebar(page)).toBeVisible();
    await expect(sidebar(page).getByRole('button', { name: 'Move to left' })).toBeVisible();
  });

  test('loads thumbnails lazily and releases their Blob URLs when the book closes', async ({ page }) => {
    await trackBlobUrls(page);
    const loadedThumbnails = sidebar(page).locator('img');

    await openGeneratedBook(page, 60);
    await expectShown(page, 1, 60);
    await expect.poll(() => loadedThumbnails.count()).toBeGreaterThan(2);
    await page.waitForTimeout(300);
    expect(await loadedThumbnails.count()).toBeLessThan(15);
    await expect(thumbnail(page, 60).locator('img')).toHaveCount(0);

    await thumbnail(page, 60).scrollIntoViewIfNeeded();
    await expect(thumbnail(page, 60).locator('img')).toBeVisible();
    // Thumbnails are small JPEGs; full-size page URLs exist only for the cached window (pages 1–2).
    await expect
      .poll(() =>
        page.evaluate(() => {
          const live = (window as unknown as { liveUrls: Map<string, string> }).liveUrls;
          const shown = document.querySelectorAll('#page-sidebar img').length;
          return [...live.values()].filter((type) => type === 'image/jpeg').length - shown;
        }),
      )
      .toBe(0);
    expect(await liveUrls(page, 'image/png')).toHaveLength(2);

    const bookUrls = await liveUrls(page);
    await page.locator('input[type=file]').setInputFiles(FIXTURE);
    await expectShown(page, 1);
    expect((await liveUrls(page)).filter((url) => bookUrls.includes(url))).toEqual([]);
  });
});

test.describe('page cache', () => {
  const prepared = (page: Page) =>
    page.evaluate(() =>
      performance.getEntriesByName('page:prepare').map((entry) => (entry as PerformanceMeasure).detail.page + 1),
    );

  test('preloads the next and previous spreads and keeps no other page', async ({ page }) => {
    await trackBlobUrls(page);
    await openGeneratedBook(page, 60);
    await expectShown(page, 1, 60);
    await expect.poll(() => prepared(page)).toEqual([1, 2]);

    await page.getByRole('navigation', { name: 'Page thumbnails' }).getByRole('button', { name: 'Page 30', exact: true }).click();
    await expectShown(page, 30, 60);
    await expect.poll(async () => (await prepared(page)).slice(2).sort()).toEqual([29, 30, 31]);
    await expect.poll(() => liveUrls(page, 'image/png')).toHaveLength(3);

    await page.getByRole('button', { name: 'Double' }).click();
    await expect(page.getByText('30–31 / 60')).toBeVisible();
    // Spreads 28–29, 30–31 and 32–33.
    await expect.poll(() => liveUrls(page, 'image/png')).toHaveLength(6);
  });

  test('shows a preloaded JXL page without decoding it again', async ({ page }) => {
    const next = page.getByRole('button', { name: 'Next page' });
    await openFixture(page);
    await page.getByRole('button', { name: 'Thumbnails' }).click(); // so only pages are decoded
    for (let n = 1; n <= 3; n++) await next.click();
    await expect(page.getByText('4 / 5')).toBeVisible();
    await expect.poll(() => prepared(page)).toContain(5);
    const decodes = await page.evaluate(() => performance.getEntriesByName('jxl:decode').length);

    await next.click();
    await expectShown(page, 5);
    expect((await prepared(page)).filter((n) => n === 5)).toHaveLength(1);
    expect(await page.evaluate(() => performance.getEntriesByName('jxl:decode').length)).toBe(decodes);
  });
});

test.describe('JPEG XL decoder queue', () => {
  test.skip(() => test.info().project.name === 'native-jxl', 'Same worker in both projects; run once.');

  /** Runs `body` in the page with the decoder module and the fixture's first page (a JXL). */
  async function withDecoder<T>(page: Page, body: string): Promise<T> {
    await page.goto('/');
    return page.evaluate(async (body) => {
      const decoderModule = '/src/image/jpegxl/decodeJxl.ts';
      const decoder = await import(decoderModule);
      const cbzModule = '/src/cbz/cbz.ts';
      const { openCbz, readPage } = await import(cbzModule);
      const data = await (await fetch('/tests/fixtures/mixed.cbz')).blob();
      const { manga, zip } = await openCbz(new File([data], 'mixed.cbz'));
      const jxl = await readPage(zip, manga.pages[0]);
      const decodes = () => performance.getEntriesByName('jxl:decode').length;
      return new Function('decoder', 'jxl', 'decodes', `return (async () => { ${body} })()`)(decoder, jxl, decodes);
    }, body);
  }

  test('runs pages before thumbnails, even one that already started', async ({ page }) => {
    const order = await withDecoder<string[]>(
      page,
      `const order = [];
       const thumbnail = decoder.decodeJxlThumbnail(jxl, 64, { priority: () => decoder.BACKGROUND_PRIORITY })
         .then((blob) => order.push('thumbnail ' + blob.type));
       const page = decoder.decodeJxlBitmap(jxl, { priority: () => 0 })
         .then((bitmap) => order.push('page ' + bitmap.width));
       await Promise.all([thumbnail, page]);
       return order;`,
    );
    expect(order).toEqual(['page 300', 'thumbnail image/jpeg']);
  });

  test('drops aborted jobs, whether queued or running', async ({ page }) => {
    const result = await withDecoder<{ queued: string; running: string; after: number; decoded: number }>(
      page,
      `const before = decodes();
       const outcome = (promise) => promise.then(() => 'resolved', (error) => error.name);
       const first = decoder.decodeJxlBitmap(jxl, { priority: () => 0 });
       const queuedController = new AbortController();
       const queued = outcome(decoder.decodeJxlBitmap(jxl, { priority: () => 1, signal: queuedController.signal }));
       queuedController.abort();
       await first;
       const runningController = new AbortController();
       const running = outcome(decoder.decodeJxlBitmap(jxl, { priority: () => 0, signal: runningController.signal }));
       runningController.abort();
       const after = (await decoder.decodeJxlBitmap(jxl, { priority: () => 0 })).width;
       return { queued: await queued, running: await running, after, decoded: decodes() - before };`,
    );
    expect(result).toEqual({ queued: 'AbortError', running: 'AbortError', after: 300, decoded: 2 });
  });
});

/** Records which Blob URLs are alive, and the MIME type of each. */
async function trackBlobUrls(page: Page) {
  await page.addInitScript(() => {
    const live = new Map<string, string>();
    Object.assign(window, { liveUrls: live });
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (object) => {
      const url = create(object);
      live.set(url, object instanceof Blob ? object.type : '');
      return url;
    };
    URL.revokeObjectURL = (url) => {
      live.delete(url);
      revoke(url);
    };
  });
}

/** Blob URLs alive now, optionally only those of one MIME type. */
function liveUrls(page: Page, type?: string): Promise<string[]> {
  return page.evaluate(
    (type) =>
      [...(window as unknown as { liveUrls: Map<string, string> }).liveUrls]
        .filter(([, urlType]) => type === undefined || urlType === type)
        .map(([url]) => url),
    type,
  );
}

/** Builds a CBZ of solid-color PNG pages in the browser and opens it. */
async function openGeneratedBook(page: Page, pageCount: number) {
  await page.goto('/');
  await page.addScriptTag({ url: '/node_modules/jszip/dist/jszip.min.js' });
  await page.evaluate(async (pageCount) => {
    type Zip = { file: (name: string, data: Blob) => void; generateAsync: (options: object) => Promise<Blob> };
    const zip: Zip = new (window as unknown as { JSZip: new () => Zip }).JSZip();
    const canvas = new OffscreenCanvas(300, 420);
    const context = canvas.getContext('2d')!;
    for (let i = 1; i <= pageCount; i++) {
      context.fillStyle = `hsl(${i * 37} 70% 70%)`;
      context.fillRect(0, 0, canvas.width, canvas.height);
      zip.file(`${String(i).padStart(3, '0')}.png`, await canvas.convertToBlob());
    }
    const file = new File([await zip.generateAsync({ type: 'blob' })], 'generated.cbz');
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, pageCount);
}
