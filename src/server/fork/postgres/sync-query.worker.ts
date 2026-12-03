/**
 * Worker behind syncQuery(): runs one request per message on its own connection and
 * hands the result back through shared memory while the caller blocks in Atomics.wait.
 */
import { SQL } from 'bun';

declare const self: Worker;

interface Request {
  id: number;
  url: string;
  mode: 'query' | 'exec';
  text: string;
  params: unknown[];
  signal: SharedArrayBuffer;
  data: SharedArrayBuffer;
}

let sql: SQL | null = null;
let sqlUrl = '';

// int8 arrives as BigInt (bigint: true) so it can be told apart from text and returned as a
// number, the way SQLite returns COUNT(*) and other integers
const replacer = (_key: string, value: unknown) =>
  typeof value === 'bigint' ? Number(value) : value;

self.onmessage = async (event: MessageEvent<Request>) => {
  const { id, url, mode, text, params, signal, data } = event.data;
  let payload: string;
  try {
    if (!sql || sqlUrl !== url) {
      await sql?.close();
      sql = new SQL(url, { max: 1, bigint: true });
      sqlUrl = url;
    }
    const rows = mode === 'exec' ? await sql.unsafe(text) : await sql.unsafe(text, params);
    payload = JSON.stringify(
      { ok: true, result: { rows: [...rows], count: rows.count ?? 0 } },
      replacer
    );
  } catch (error) {
    payload = JSON.stringify({ ok: false, error: (error as Error).message });
  }

  let bytes = new TextEncoder().encode(payload);
  const view = new Uint8Array(data);
  if (bytes.length > view.length) {
    bytes = new TextEncoder().encode(
      JSON.stringify({ ok: false, error: 'Synchronous query result exceeds the shared buffer' })
    );
  }
  view.set(bytes);
  const flag = new Int32Array(signal);
  Atomics.store(flag, 1, bytes.length);
  Atomics.store(flag, 0, id);
  Atomics.notify(flag, 0);
};
