/**
 * Runs upstream database tests against Postgres, unchanged.
 *
 *   bun run test:fork:postgres
 *
 * The upstream tests open the database through initDatabase()/initSchema() and sometimes
 * reach for the raw SQLite handle via getDb() to plant or inspect rows. This preload
 * registers the Postgres plugin, gives every test file a fresh schema, and hands getDb()
 * a synchronous stand-in backed by the plugin's own worker bridge (sync-query.ts).
 *
 * TEST_DATABASE_URL defaults to the podman/docker container described in docs/fork.md.
 */
import { SQL } from 'bun';
import { registerExternalDatabase } from '../../src/server/fork/external-database';
import { createPostgresDatabase } from '../../src/server/fork/postgres';
import { syncExec, syncQuery, syncRun } from '../../src/server/fork/postgres/sync-query';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://bugpin:bugpin@localhost:55432/bugpin_test';

async function recreateSchema(): Promise<void> {
  const target = new URL(url);
  const database = target.pathname.slice(1);
  const admin = new URL(url);
  admin.pathname = '/postgres';
  const maintenance = new SQL(admin.toString(), { max: 1 });
  try {
    const exists = await maintenance.unsafe('SELECT 1 FROM pg_database WHERE datname = $1', [
      database,
    ]);
    if (exists.length === 0) await maintenance.unsafe(`CREATE DATABASE "${database}"`);
  } finally {
    await maintenance.close();
  }
  const sql = new SQL(url, { max: 1 });
  try {
    await sql.unsafe('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
  } finally {
    await sql.close();
  }
}

// Same synchronous bridge the plugin uses for upstream's synchronous repository methods
const syncHandle = {
  exec: (text: string) => syncExec(text),
  run: (text: string, ...params: unknown[]) => syncRun(text, ...flatten(params)),
  query: (text: string) => ({
    get: (...params: unknown[]) => syncQuery(text, ...flatten(params))[0] ?? null,
    all: (...params: unknown[]) => syncQuery(text, ...flatten(params)),
    run: (...params: unknown[]) => syncRun(text, ...flatten(params)),
  }),
  prepare: (text: string) => syncHandle.query(text),
};

// bun:sqlite accepts both run(sql, [a, b]) and run(sql, a, b)
function flatten(params: unknown[]): unknown[] {
  return params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
}

const postgres = createPostgresDatabase(url);

registerExternalDatabase({
  ...postgres,
  async open() {
    await recreateSchema();
    await postgres.open();
  },
  rawHandle: () => syncHandle,
});
