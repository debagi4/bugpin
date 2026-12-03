/**
 * Upstream repositories are synchronous on SQLite, so their read-then-write steps cannot
 * interleave. On Postgres every step is a round trip; these races must still hold up.
 * Runs under tests/fork/postgres-preload.ts.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { tmpdir } from 'os';
import { config } from '../../src/server/config';
import { initDatabase, initSchema, closeDatabase } from '../../src/server/database/database';
import { pg } from '../../src/server/fork/postgres/client';
import { usersRepo } from '../../src/server/database/repositories/users.repo';
import { projectsRepo } from '../../src/server/database/repositories/projects.repo';
import {
  notificationPreferencesRepo,
  projectNotificationDefaultsRepo,
} from '../../src/server/database/repositories/notification-preferences.repo';

const globalDefaults = {
  emailEnabled: true,
  notifyOnNewReport: true,
  notifyOnStatusChange: true,
  notifyOnPriorityChange: false,
  notifyOnAssignment: true,
  notifyOnDeletion: false,
};

const originalConfig = { ...config };
let tempDir = '';

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(tmpdir(), 'bugpin-pg-race-'));
  Object.assign(config, { dataDir: tempDir, dbPath: path.join(tempDir, 'bugpin.db') });
  await initDatabase();
  await initSchema();
});

beforeEach(async () => {
  await pg.exec(
    'DELETE FROM notification_preferences; DELETE FROM project_notification_defaults; DELETE FROM users; DELETE FROM projects;'
  );
});

afterAll(async () => {
  await closeDatabase();
  fs.rmSync(tempDir, { recursive: true, force: true });
  Object.assign(config, originalConfig);
});

describe('Postgres repositories under concurrency', () => {
  it('creates one notification preferences row for parallel first reads and writes', async () => {
    const user = await usersRepo.create({
      email: 'alice@example.com',
      passwordHash: 'hash',
      name: 'Alice',
    });
    const project = await projectsRepo.create({ name: 'Website' });

    const results = await Promise.all([
      ...Array.from({ length: 5 }, () =>
        notificationPreferencesRepo.getOrCreate(user.id, project.id, globalDefaults)
      ),
      notificationPreferencesRepo.upsert(
        user.id,
        project.id,
        { notifyOnDeletion: true },
        globalDefaults
      ),
    ]);

    expect(new Set(results.map((row) => row.id)).size).toBe(1);
    const stored = await notificationPreferencesRepo.findByUserAndProject(user.id, project.id);
    expect(stored?.notifyOnDeletion).toBe(true);
  });

  it('creates one project defaults row for parallel upserts', async () => {
    const project = await projectsRepo.create({ name: 'Website' });
    await Promise.all([
      projectNotificationDefaultsRepo.upsert(project.id, { defaultEmailEnabled: false }),
      projectNotificationDefaultsRepo.upsert(project.id, { defaultNotifyOnDeletion: false }),
    ]);
    const stored = await projectNotificationDefaultsRepo.findByProject(project.id);
    expect(stored).toMatchObject({ defaultEmailEnabled: false, defaultNotifyOnDeletion: false });
  });

  it('applies each reorder as a whole while another reorder and a create race it', async () => {
    const projects = [];
    for (const name of ['A', 'B', 'C', 'D', 'E'])
      projects.push(await projectsRepo.create({ name }));
    const forward = projects.map((project) => project.id);
    const backward = [...forward].reverse();

    await Promise.all([
      projectsRepo.reorder(forward),
      projectsRepo.create({ name: 'F' }),
      projectsRepo.reorder(backward),
    ]);

    // Some serial order of the three must explain the result: the five listed projects
    // are in one of the two requested orders, at consecutive positions (shifted by one if
    // the create ran last). Interleaved statements would mix the two orders.
    const rows = await pg.all<{ id: string; position: number }>(
      `SELECT id, position FROM projects WHERE id IN (${forward.map(() => '?').join(', ')}) ORDER BY position`,
      ...forward
    );
    const order = rows.map((row) => row.id);
    expect([forward, backward]).toContainEqual(order);
    const first = rows[0].position;
    expect([0, 1]).toContain(first);
    expect(rows.map((row) => row.position)).toEqual([0, 1, 2, 3, 4].map((i) => first + i));
  });
});
