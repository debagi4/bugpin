/**
 * Copies an existing SQLite database into an empty Postgres database.
 *
 *   DATABASE_URL=postgres://… bun run src/server/fork/postgres/import-sqlite.ts [path/to/bugpin.db]
 *
 * Stop BugPin first. Uploaded files are not touched: keep the same DATA_DIR (or S3 bucket).
 * The import runs in one transaction and refuses a Postgres database that already has data.
 */
import { Database } from 'bun:sqlite';
import * as fs from 'fs';
import { pg } from './client.js';
import { UPSTREAM_MIGRATIONS_COVERED } from './schema.js';

/** Tables in foreign-key order; SQLite-only tables (FTS, sequences, migrations) are skipped */
const TABLES = [
  'users',
  'projects',
  'sessions',
  'user_totp',
  'user_recovery_codes',
  'user_passkeys',
  'reports',
  'report_history',
  'reporter_messages',
  'files',
  'webhooks',
  'integrations',
  'notification_preferences',
  'project_notification_defaults',
  'api_tokens',
  'settings',
  'widget_version_observations',
];

const SKIPPED = /^(sqlite_|reports_fts|migrations$)/;
const MAX_PARAMETERS = 60_000; // Postgres allows 65535 per statement

export async function importSqliteIntoPostgres(
  sqlitePath: string
): Promise<Record<string, number>> {
  if (!fs.existsSync(sqlitePath)) throw new Error(`SQLite database not found: ${sqlitePath}`);
  const sqlite = new Database(sqlitePath, { readonly: true });
  try {
    const applied = (sqlite.query('SELECT name FROM migrations').all() as { name: string }[]).map(
      (row) => row.name
    );
    const unknown = applied.filter((name) => !UPSTREAM_MIGRATIONS_COVERED.includes(name));
    const missing = UPSTREAM_MIGRATIONS_COVERED.filter((name) => !applied.includes(name));
    if (unknown.length > 0 || missing.length > 0) {
      throw new Error(
        'The SQLite database is at a different schema version than this build. ' +
          `Start this BugPin version on it once first. Unknown: [${unknown.join(', ')}], missing: [${missing.join(', ')}]`
      );
    }

    const tables = (
      sqlite.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
        name: string;
      }[]
    )
      .map((row) => row.name)
      .filter((name) => !SKIPPED.test(name));
    const unexpected = tables.filter((name) => !TABLES.includes(name));
    if (unexpected.length > 0) {
      throw new Error(`Tables this importer does not know: ${unexpected.join(', ')}`);
    }

    const copied: Record<string, number> = {};
    await pg.transaction(async () => {
      for (const table of TABLES) {
        if (table === 'settings') continue; // seeded with defaults on migrate
        const existing = await pg.get<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ${table}`);
        if (existing!.n > 0)
          throw new Error(`Postgres table ${table} is not empty; import needs an empty database`);
      }
      await pg.run('DELETE FROM settings');

      for (const table of TABLES) {
        const rows = sqlite.query(`SELECT * FROM ${table}`).all() as Record<string, unknown>[];
        copied[table] = rows.length;
        if (rows.length === 0) continue;
        const columns = Object.keys(rows[0]);
        const perBatch = Math.max(1, Math.floor(MAX_PARAMETERS / columns.length));
        for (let start = 0; start < rows.length; start += perBatch) {
          const batch = rows.slice(start, start + perBatch);
          const tuple = `(${columns.map(() => '?').join(', ')})`;
          await pg.run(
            `INSERT INTO ${table} (${columns.map((c) => `"${c}"`).join(', ')}) VALUES ${batch.map(() => tuple).join(', ')}`,
            ...(batch.flatMap((row) => columns.map((c) => row[c])) as (string | number | null)[])
          );
        }
      }

      // Inserting reports fired the reports_count trigger on top of the copied counts
      const counts = sqlite.query('SELECT id, reports_count FROM projects').all() as {
        id: string;
        reports_count: number;
      }[];
      for (const { id, reports_count } of counts) {
        await pg.run('UPDATE projects SET reports_count = ? WHERE id = ?', reports_count, id);
      }

      for (const table of TABLES) {
        const result = await pg.get<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ${table}`);
        if (result!.n !== copied[table]) {
          throw new Error(
            `Row count mismatch in ${table}: SQLite ${copied[table]}, Postgres ${result!.n}`
          );
        }
      }
    });
    return copied;
  } finally {
    sqlite.close();
  }
}

if (import.meta.main) {
  await import('../register.js');
  const { config } = await import('../../config.js');
  const { initDatabase, initSchema, closeDatabase } = await import('../../database/database.js');
  const { getExternalDatabase } = await import('../external-database.js');
  if (!getExternalDatabase()) {
    console.error('Set DATABASE_URL to the target Postgres database.');
    process.exit(1);
  }
  const source = process.argv[2] ?? config.dbPath;
  try {
    await initDatabase();
    await initSchema();
    const copied = await importSqliteIntoPostgres(source);
    console.log(`Imported ${source} into Postgres:`);
    for (const [table, count] of Object.entries(copied)) console.log(`  ${table}: ${count}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    closeDatabase();
  }
}
