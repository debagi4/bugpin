/**
 * Fork plugins that must be in place before the database opens.
 * Imported for its side effect by every entry point (server and CLI scripts).
 */
import { forkConfig } from './config.js';
import { registerExternalDatabase } from './external-database.js';
import { createPostgresDatabase } from './postgres/index.js';

if (forkConfig.databaseUrl) {
  registerExternalDatabase(createPostgresDatabase(forkConfig.databaseUrl));
}
