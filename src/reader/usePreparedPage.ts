import { useEffect, useState } from 'react';
import type { Page } from '../model/manga';
import type { PageCache, PreparedPage } from './pageCache';

type Shown = { page: Page; prepared?: PreparedPage; error?: string };

/**
 * Loads a page through the cache. The previously shown page stays in `shown` until the next one
 * is ready, so page turns don't flash empty, and it is held in the cache until it leaves the screen.
 */
export function usePreparedPage(
  cache: PageCache,
  page: Page,
): { shown?: Page; prepared?: PreparedPage; error?: string; loading: boolean } {
  const [shown, setShown] = useState<Shown>();

  useEffect(() => {
    let active = true;
    cache.load(page.index).then(
      (prepared) => {
        if (active) setShown({ page, prepared });
      },
      (error: unknown) => {
        if (active) setShown({ page, error: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [cache, page]);

  // Runs after the next page is committed, or on unmount, so the old one is never released on screen.
  useEffect(() => (shown?.prepared ? cache.hold(shown.page.index) : undefined), [cache, shown]);

  const current = shown?.page === page;
  return { shown: shown?.page, prepared: shown?.prepared, error: current ? shown.error : undefined, loading: !current };
}
