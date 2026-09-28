/**
 * Records a User Timing measure from `start` to now. Measures show up in the DevTools Performance
 * panel and in `performance.getEntriesByType('measure')`; recording one costs microseconds.
 */
export function measureSince(name: string, start: number, detail?: unknown): void {
  performance.measure(name, { start, end: performance.now(), detail });
}

/** Records a measure of `duration` ms that ended now, for durations timed elsewhere (a worker). */
export function measureDuration(name: string, duration: number, detail?: unknown): void {
  const end = performance.now();
  performance.measure(name, { start: end - duration, end, detail });
}
