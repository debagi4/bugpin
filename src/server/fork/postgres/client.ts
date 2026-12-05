import { SQL } from 'bun';
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Thin async query helper over Bun.SQL that mirrors the shape of the bun:sqlite calls in
 * the upstream repositories, so each Postgres repository reads like its SQLite original:
 *
 *   db.query(sql).get(a, b)   ->  await pg.get(sql, a, b)
 *   db.query(sql).all(a, b)   ->  await pg.all(sql, a, b)
 *   db.run(sql, [a, b])       ->  await pg.run(sql, a, b)      // { changes }
 *   db.transaction(fn)()      ->  await pg.transaction(fn)
 *
 * SQL keeps `?` placeholders; they are numbered ($1, $2, …) outside string literals.
 * Inside pg.transaction() every call joins the transaction automatically.
 */

let pool: SQL | null = null;
const currentTransaction = new AsyncLocalStorage<SQL>();

/**
 * Connection budget per process: this pool plus one connection of the syncQuery() worker.
 * Bun.SQL defaults to 10 connections that never close when idle, so after one burst the pool
 * alone held the whole per-user limit of a managed Postgres (often 10) and the worker could
 * not connect. Keep POOL_MAX + 1 below the database user's connection limit.
 */
const POOL_MAX = 8;
const POOL_IDLE_TIMEOUT_S = 30;

export function connectPostgres(url: string): SQL {
  pool = new SQL(url, { max: POOL_MAX, idleTimeout: POOL_IDLE_TIMEOUT_S });
  return pool;
}

export async function disconnectPostgres(): Promise<void> {
  const closing = pool;
  pool = null;
  await closing?.close();
}

function connection(): SQL {
  const tx = currentTransaction.getStore();
  if (tx) return tx;
  if (!pool) throw new Error('Postgres is not connected. Call initDatabase() first.');
  return pool;
}

const placeholderCache = new Map<string, string>();

/** Rewrites `?` placeholders to `$n`, skipping quoted literals and identifiers */
export function numberPlaceholders(text: string): string {
  const cached = placeholderCache.get(text);
  if (cached) return cached;
  let out = '';
  let n = 0;
  let quote: string | null = null;
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null;
      out += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
    } else if (ch === '?') {
      out += `$${++n}`;
    } else {
      out += ch;
    }
  }
  placeholderCache.set(text, out);
  return out;
}

type Param = string | number | boolean | null | undefined | bigint | Uint8Array;

function normalize(params: Param[]): unknown[] {
  return params.map((p) => (p === undefined ? null : p));
}

export const pg = {
  async all<T = Record<string, unknown>>(text: string, ...params: Param[]): Promise<T[]> {
    const rows = await connection().unsafe(numberPlaceholders(text), normalize(params));
    return [...rows] as T[];
  },

  async get<T = Record<string, unknown>>(text: string, ...params: Param[]): Promise<T | null> {
    const rows = await connection().unsafe(numberPlaceholders(text), normalize(params));
    return (rows[0] as T | undefined) ?? null;
  },

  async run(text: string, ...params: Param[]): Promise<{ changes: number }> {
    const result = await connection().unsafe(numberPlaceholders(text), normalize(params));
    return { changes: result.count ?? 0 };
  },

  /** Runs several statements without parameters (DDL) */
  async exec(text: string): Promise<void> {
    await connection().unsafe(text);
  },

  /** Runs fn in a transaction; nested calls join the outer transaction */
  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    if (currentTransaction.getStore()) return fn();
    if (!pool) throw new Error('Postgres is not connected. Call initDatabase() first.');
    return (await pool.begin((tx) => currentTransaction.run(tx, fn))) as T;
  },
};
