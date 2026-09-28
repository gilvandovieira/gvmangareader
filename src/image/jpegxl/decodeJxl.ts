import { measureDuration } from '../../perf';
import type { DecodeRequest, DecodeResponse } from './worker';

/** Priority of work nobody is waiting for, such as thumbnails. Pages use their spread distance. */
export const BACKGROUND_PRIORITY = 100;

export type JxlJob = {
  /** Lower runs first. Read whenever the queue is scheduled, so it may change while queued. */
  priority: () => number;
  signal?: AbortSignal;
};

type Success = Exclude<DecodeResponse, { error: string }>;

type Pending = JxlJob & {
  request: DecodeRequest;
  resolve: (response: Success) => void;
  reject: (reason: unknown) => void;
};

// A worker's WASM heap grows to about 230 MB for a 2160×3072 page and never shrinks, so there is
// only one worker, and it is stopped once idle. Starting a new one takes about 20 ms.
const IDLE_TIMEOUT_MS = 5000;

let worker: Worker | undefined;
let current: Pending | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
const queue: Pending[] = [];

/** Decodes a JPEG XL page to a full-size ImageBitmap. */
export async function decodeJxlBitmap(blob: Blob, job: JxlJob): Promise<ImageBitmap> {
  const response = await run({ blob }, job);
  measureDuration('jxl:to-bitmap', response.convertMs);
  return (response as { bitmap: ImageBitmap }).bitmap;
}

/** Decodes a JPEG XL page and returns only a JPEG thumbnail `width` pixels wide. */
export async function decodeJxlThumbnail(blob: Blob, width: number, job: JxlJob): Promise<Blob> {
  const response = await run({ blob, thumbnailWidth: width }, job);
  measureDuration('jxl:resize', response.convertMs);
  return (response as { thumbnail: Blob }).thumbnail;
}

/** Re-sorts waiting jobs after their priorities changed, preempting the running one if needed. */
export function rescheduleJxl(): void {
  schedule();
}

function run(request: DecodeRequest, job: JxlJob): Promise<Success> {
  return new Promise((resolve, reject) => {
    const { signal } = job;
    if (signal?.aborted) return reject(signal.reason);
    const pending: Pending = { ...job, request, resolve, reject };
    signal?.addEventListener('abort', () => cancel(pending), { once: true });
    queue.push(pending);
    schedule();
  });
}

function cancel(job: Pending): void {
  const queued = queue.indexOf(job);
  if (queued !== -1) {
    queue.splice(queued, 1);
  } else if (job === current) {
    // WASM can't be interrupted mid-decode, but its worker can be terminated.
    stopWorker();
    current = undefined;
    schedule();
  } else {
    return;
  }
  job.reject(job.signal!.reason);
}

function schedule(): void {
  queue.sort((a, b) => a.priority() - b.priority());
  if (current && queue.length > 0 && queue[0].priority() < current.priority()) {
    // Something more urgent is waiting: drop the running decode and run it again later.
    stopWorker();
    queue.push(current);
    current = undefined;
    queue.sort((a, b) => a.priority() - b.priority());
  }
  clearTimeout(idleTimer);
  if (current) return;
  current = queue.shift();
  if (current) getWorker().postMessage(current.request);
  else if (worker) idleTimer = setTimeout(stopWorker, IDLE_TIMEOUT_MS);
}

function finish(settle: (job: Pending) => void): void {
  const job = current;
  current = undefined;
  if (job) settle(job);
  schedule();
}

function stopWorker(): void {
  worker?.terminate();
  worker = undefined;
}

function getWorker(): Worker {
  if (worker) return worker;
  const created = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  // A terminated worker's last message may still be queued; only the live worker settles jobs.
  created.onmessage = ({ data }: MessageEvent<DecodeResponse>) => {
    if (created !== worker) return;
    if ('error' in data) {
      finish((job) => job.reject(new Error(`JPEG XL decoding failed: ${data.error}`)));
    } else {
      measureDuration('jxl:decode', data.decodeMs);
      finish((job) => job.resolve(data));
    }
  };
  // Fires when the worker or its WASM module fails to load. The next job starts a fresh worker.
  created.onerror = (event) => {
    event.preventDefault();
    if (created !== worker) return;
    stopWorker();
    finish((job) => job.reject(new Error('The JPEG XL decoder could not be loaded.')));
  };
  worker = created;
  return created;
}
