/**
 * Fork seam: lets a non-SQLite database take over the lifecycle in database/database.ts.
 *
 * Kept free of imports so database.ts can depend on it without an import cycle. The
 * Postgres plugin registers itself here from fork/register.ts before the database opens.
 */
export interface ExternalDatabase {
  name: string;
  open(): Promise<void>;
  /** Creates or upgrades the schema; replaces both initSchema() and runMigrations() */
  migrate(): Promise<void>;
  close(): Promise<void>;
  /** Raw SQLite handle replacement; only the Postgres test harness provides one */
  rawHandle?(): unknown;
}

let external: ExternalDatabase | null = null;

export function registerExternalDatabase(database: ExternalDatabase | null): void {
  external = database;
}

export function getExternalDatabase(): ExternalDatabase | null {
  return external;
}
