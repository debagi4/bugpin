/**
 * Detects upstream changes the Postgres plugin has not caught up with yet.
 * Runs under tests/fork/postgres-preload.ts (bun run test:fork:postgres).
 */
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { tmpdir } from 'os';
import { config } from '../../src/server/config';
import {
  initDatabase,
  initSchema,
  runMigrations,
  closeDatabase,
  getDb,
} from '../../src/server/database/database';
import {
  getExternalDatabase,
  registerExternalDatabase,
} from '../../src/server/fork/external-database';
import { pg } from '../../src/server/fork/postgres/client';
import { UPSTREAM_MIGRATIONS_COVERED } from '../../src/server/fork/postgres/schema';
import { upstreamImplementations } from '../../src/server/fork/postgres/repositories';
import { settingsRepo } from '../../src/server/database/repositories/settings.repo';

interface Column {
  table: string;
  column: string;
  type: string;
  notNull: boolean;
}

const originalConfig = { ...config };
let tempDir = '';
let sqliteColumns: Column[] = [];

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(tmpdir(), 'bugpin-pg-parity-'));
  Object.assign(config, { dataDir: tempDir, dbPath: path.join(tempDir, 'bugpin.db') });

  // Build the upstream SQLite schema with the Postgres plugin switched off
  const postgres = getExternalDatabase();
  registerExternalDatabase(null);
  try {
    await initDatabase();
    await initSchema();
    await runMigrations();
    const db = getDb();
    const tables = db
      .query(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'reports_fts%'"
      )
      .all() as { name: string }[];
    for (const { name } of tables) {
      const info = db.query(`PRAGMA table_info(${name})`).all() as {
        name: string;
        type: string;
        notnull: number;
        pk: number;
      }[];
      for (const col of info) {
        sqliteColumns.push({
          table: name,
          column: col.name,
          // JSON columns are stored as TEXT in Postgres, as SQLite does
          type: col.type === 'JSON' ? 'TEXT' : col.type,
          notNull: col.notnull === 1 || col.pk === 1,
        });
      }
    }
  } finally {
    closeDatabase();
    registerExternalDatabase(postgres);
  }

  await initDatabase();
  await initSchema();
});

afterAll(() => {
  closeDatabase();
  fs.rmSync(tempDir, { recursive: true, force: true });
  Object.assign(config, originalConfig);
});

const byKey = (a: Column, b: Column) =>
  `${a.table}.${a.column}`.localeCompare(`${b.table}.${b.column}`);

describe('Postgres plugin keeps up with upstream', () => {
  it('ports every upstream SQLite migration', () => {
    const upstream = fs
      .readdirSync(path.join(config.projectRoot, 'src/server/database/migrations'))
      .filter((file) => file.endsWith('.sql'))
      .sort();
    const missing = upstream.filter((file) => !UPSTREAM_MIGRATIONS_COVERED.includes(file));
    expect(missing, 'add Postgres migrations to fork/postgres/schema.ts').toEqual([]);
  });

  it('has the same tables, columns, types and NOT NULL constraints as SQLite', async () => {
    const rows = await pg.all<{
      table_name: string;
      column_name: string;
      data_type: string;
      is_nullable: string;
    }>(
      `SELECT table_name, column_name, data_type, is_nullable
       FROM information_schema.columns WHERE table_schema = 'public'`
    );
    const postgresColumns: Column[] = rows.map((row) => ({
      table: row.table_name,
      column: row.column_name,
      type: row.data_type === 'integer' ? 'INTEGER' : row.data_type.toUpperCase(),
      notNull: row.is_nullable === 'NO',
    }));
    expect(postgresColumns.sort(byKey)).toEqual(sqliteColumns.sort(byKey));
  });

  it('reads settings exactly like the upstream settingsRepo.getAll()', async () => {
    const upstreamGetAll = upstreamImplementations.get('settingsRepo')!.getAll as () => Promise<
      Awaited<ReturnType<typeof settingsRepo.getAll>>
    >;
    // Upstream code runs through getDb(), which the preload bridges to the same database
    expect(await settingsRepo.getAll()).toEqual(await upstreamGetAll.call(settingsRepo));

    await settingsRepo.updateAll({
      appName: 'Parity',
      appUrl: 'https://bugs.example.com',
      retentionDays: 30,
      s3Enabled: true,
      sessionMaxAgeDays: 3,
    });
    expect(await settingsRepo.getAll()).toEqual(await upstreamGetAll.call(settingsRepo));
  });
});
