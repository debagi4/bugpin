import type { ExternalDatabase } from '../external-database.js';
import { connectPostgres, disconnectPostgres, pg } from './client.js';
import { migratePostgres } from './schema.js';
import { installPostgresRepositories } from './repositories/index.js';
import { configureSyncQuery } from './sync-query.js';
import { logger } from '../../utils/logger.js';

function redact(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.password) parsed.password = '***';
    return parsed.toString();
  } catch {
    return 'postgres://…';
  }
}

export function createPostgresDatabase(url: string): ExternalDatabase {
  return {
    name: 'postgres',
    async open() {
      installPostgresRepositories();
      connectPostgres(url);
      configureSyncQuery(url);
      await pg.get('SELECT 1'); // fail fast on bad credentials or an unreachable server
      logger.info('Database initialized', { driver: 'postgres', url: redact(url) });
    },
    migrate: migratePostgres,
    async close() {
      configureSyncQuery(null);
      await disconnectPostgres();
      logger.info('Database connection closed');
    },
  };
}
