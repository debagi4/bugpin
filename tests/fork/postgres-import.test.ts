/**
 * SQLite → Postgres import: data written by upstream SQLite code reads back identically
 * through the Postgres repositories. Runs under tests/fork/postgres-preload.ts.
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
} from '../../src/server/database/database';
import {
  getExternalDatabase,
  registerExternalDatabase,
} from '../../src/server/fork/external-database';
import { upstreamImplementations } from '../../src/server/fork/postgres/repositories';
import { importSqliteIntoPostgres } from '../../src/server/fork/postgres/import-sqlite';
import { usersRepo } from '../../src/server/database/repositories/users.repo';
import { projectsRepo } from '../../src/server/database/repositories/projects.repo';
import { reportsRepo } from '../../src/server/database/repositories/reports.repo';
import { settingsRepo } from '../../src/server/database/repositories/settings.repo';

/** The SQLite implementation of a repository, whether or not Postgres is installed yet */
function sqlite<T extends object>(name: string, repo: T): T {
  return (upstreamImplementations.get(name) as T | undefined) ?? { ...repo };
}

const originalConfig = { ...config };
let tempDir = '';
let sqlitePath = '';
let expected: Record<string, unknown> = {};

async function readAll(repos: {
  users: typeof usersRepo;
  projects: typeof projectsRepo;
  reports: typeof reportsRepo;
  settings: typeof settingsRepo;
}) {
  return {
    users: await repos.users.findAll.call(repos.users),
    projects: await repos.projects.findAll.call(repos.projects, true),
    // Both reports share a created_at millisecond; neither database orders such ties
    reports: (await repos.reports.find.call(repos.reports, { limit: 100 })).data.sort((a, b) =>
      a.id.localeCompare(b.id)
    ),
    settings: await repos.settings.getAll.call(repos.settings),
  };
}

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(tmpdir(), 'bugpin-pg-import-'));
  sqlitePath = path.join(tempDir, 'bugpin.db');
  Object.assign(config, { dataDir: tempDir, dbPath: sqlitePath });

  const postgres = getExternalDatabase();
  registerExternalDatabase(null);
  try {
    await initDatabase();
    await initSchema();
    await runMigrations();
    const repos = {
      users: sqlite('usersRepo', usersRepo),
      projects: sqlite('projectsRepo', projectsRepo),
      reports: sqlite('reportsRepo', reportsRepo),
      settings: sqlite('settingsRepo', settingsRepo),
    };
    const user = await repos.users.create.call(repos.users, {
      email: 'alice@example.com',
      passwordHash: 'hash',
      name: 'Alice',
      role: 'admin',
    });
    const project = await repos.projects.create.call(repos.projects, { name: 'Website' });
    for (const title of ['Broken button', 'Typo on pricing page']) {
      await repos.reports.create.call(repos.reports, {
        projectId: project.id,
        title,
        description: 'Steps to reproduce…',
        priority: 'high',
        assignedTo: user.id,
        annotations: { shapes: [{ type: 'arrow', x: 1, y: 2 }] },
        metadata: {
          url: 'https://example.com',
          browser: { name: 'Chrome', version: '1', userAgent: 'UA' },
          device: { type: 'desktop', os: 'macOS' },
          viewport: { width: 100, height: 100, devicePixelRatio: 1 },
          timestamp: '2026-01-01T00:00:00.000Z',
        },
      });
    }
    await repos.settings.updateAll.call(repos.settings, { appName: 'Imported', retentionDays: 30 });
    expected = await readAll(repos);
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

describe('SQLite → Postgres import', () => {
  it('copies every row and reads back identically', async () => {
    const copied = await importSqliteIntoPostgres(sqlitePath);
    expect(copied).toMatchObject({ users: 1, projects: 1, reports: 2 });

    const actual = await readAll({
      users: usersRepo,
      projects: projectsRepo,
      reports: reportsRepo,
      settings: settingsRepo,
    });
    expect(actual).toEqual(expected);
    // The trigger fired on insert; the copied count must win
    expect((actual.projects as { reportsCount: number }[])[0].reportsCount).toBe(2);
  });

  it('refuses a Postgres database that already has data', async () => {
    await expect(importSqliteIntoPostgres(sqlitePath)).rejects.toThrow('is not empty');
  });
});
