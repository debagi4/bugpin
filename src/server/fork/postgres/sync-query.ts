import { numberPlaceholders } from './client.js';

/**
 * Synchronous Postgres query, for the few upstream repository methods that are synchronous
 * on purpose (filesRepo.getVideoSizeByProjectSince: the video quota checks usage and
 * reserves bytes without yielding to the event loop; reportsRepo.findIdBySubmission and
 * markPendingSyncBatch). A worker thread runs the statement on its own connection while
 * this thread blocks in Atomics.wait (~0.3 ms per query).
 *
 * The worker's connection is separate from the pool, so it does not see rows written by
 * a transaction that is still open — none of the synchronous callers run inside one.
 * Integer columns come back as numbers, as they do from SQLite.
 */

const TIMEOUT_MS = 10_000;

// signal[0]: sequence number of the last answered request; signal[1]: answer length in bytes
const signal = new Int32Array(new SharedArrayBuffer(8));
const data = new SharedArrayBuffer(1 << 20);

let url: string | null = null;
let worker: Worker | null = null;
let sequence = 0;

export function configureSyncQuery(databaseUrl: string | null): void {
  url = databaseUrl;
  worker?.terminate();
  worker = null;
}

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./sync-query.worker.ts', import.meta.url).href);
    worker.unref();
  }
  return worker;
}

function request<T>(mode: 'query' | 'exec', text: string, params: unknown[]): T {
  if (!url) throw new Error('Postgres is not connected. Call initDatabase() first.');
  // Never 0, so a fresh buffer cannot look like an answer
  sequence = (sequence % 0x7fffffff) + 1;
  const id = sequence;
  getWorker().postMessage({
    id,
    url,
    mode,
    text: mode === 'exec' ? text : numberPlaceholders(text),
    params: params.map((p) => (p === undefined ? null : p)),
    signal: signal.buffer,
    data,
  });

  // An answer to an earlier, timed-out request may still arrive; wait for ours
  const deadline = performance.now() + TIMEOUT_MS;
  for (;;) {
    const answered = Atomics.load(signal, 0);
    if (answered === id) break;
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error('Synchronous Postgres query timed out');
    Atomics.wait(signal, 0, answered, remaining);
  }

  const response = JSON.parse(
    new TextDecoder().decode(new Uint8Array(data).slice(0, Atomics.load(signal, 1)))
  ) as { ok: true; result: T } | { ok: false; error: string };
  if (!response.ok) throw new Error(response.error);
  return response.result;
}

/** Rows of one statement with `?` placeholders */
export function syncQuery<T = Record<string, unknown>>(text: string, ...params: unknown[]): T[] {
  return request<{ rows: T[] }>('query', text, params).rows;
}

/** Affected row count of one statement with `?` placeholders */
export function syncRun(text: string, ...params: unknown[]): { changes: number } {
  return { changes: request<{ count: number }>('query', text, params).count };
}

/** Runs statements without parameters (may contain several) */
export function syncExec(text: string): void {
  request('exec', text, []);
}
