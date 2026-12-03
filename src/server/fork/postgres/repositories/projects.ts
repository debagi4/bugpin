import {
  projectsRepo,
  mapRowToProject,
  type ProjectRow,
} from '../../../database/repositories/projects.repo.js';
import { getEEProjectLicenseService } from '../../../utils/ee.js';
import { ProjectLicenseError } from '../../../utils/project-license.js';
import { generateId, generateApiKey } from '../../../utils/id.js';
import { hashApiKey } from '../../../utils/crypto.js';
import { pg } from '../client.js';

/**
 * Upstream rewrites positions in synchronous loops that nothing can interleave with; on
 * Postgres create() and reorder() take this transaction lock so they apply one at a time.
 */
async function lockPositions(): Promise<void> {
  await pg.run('SELECT pg_advisory_xact_lock(4242002)');
}

export const pgProjectsRepo: typeof projectsRepo = {
  async create(data) {
    const id = generateId('proj');
    const apiKey = generateApiKey();
    const apiKeyHash = hashApiKey(apiKey);
    const apiKeyPrefix = apiKey.substring(0, 12);
    const now = new Date().toISOString();

    await pg.transaction(async () => {
      const reservation = getEEProjectLicenseService()?.reserveProject(id);
      if (reservation && !reservation.success) {
        throw new ProjectLicenseError(
          reservation.error,
          reservation.code ?? 'PROJECT_LIMIT_REACHED'
        );
      }

      await lockPositions();
      // Shift all existing projects down by 1 position
      await pg.run(
        'UPDATE projects SET position = position + 1, updated_at = ? WHERE deleted_at IS NULL',
        now
      );

      await pg.run(
        `INSERT INTO projects (id, name, api_key_hash, api_key_prefix, api_key, settings, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        id,
        data.name,
        apiKeyHash,
        apiKeyPrefix,
        apiKey,
        JSON.stringify(data.settings ?? {}),
        now,
        now
      );
    });

    const project = await this.findById(id);
    if (!project) throw new Error('Failed to create project');
    return project;
  },

  async findById(id) {
    const row = await pg.get<ProjectRow>(
      'SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL',
      id
    );
    return row ? mapRowToProject(row) : null;
  },

  async findByApiKey(apiKey) {
    const row = await pg.get<ProjectRow>(
      'SELECT * FROM projects WHERE api_key_hash = ? AND deleted_at IS NULL',
      hashApiKey(apiKey)
    );
    return row ? mapRowToProject(row) : null;
  },

  async findAll(includeDeleted = false) {
    const whereClause = includeDeleted ? '' : 'WHERE deleted_at IS NULL';
    const rows = await pg.all<ProjectRow>(
      `SELECT * FROM projects ${whereClause} ORDER BY position ASC`
    );
    return rows.map(mapRowToProject);
  },

  async update(id, updates) {
    const sets: string[] = ['updated_at = ?'];
    const params: (string | number | null)[] = [new Date().toISOString()];

    if (updates.name !== undefined) {
      sets.push('name = ?');
      params.push(updates.name);
    }
    if (updates.settings !== undefined) {
      sets.push('settings = ?');
      params.push(JSON.stringify(updates.settings));
    }
    if (updates.isActive !== undefined) {
      sets.push('is_active = ?');
      params.push(updates.isActive ? 1 : 0);
    }
    params.push(id);

    await pg.run(
      `UPDATE projects SET ${sets.join(', ')} WHERE id = ? AND deleted_at IS NULL`,
      ...params
    );
    return this.findById(id);
  },

  async delete(id) {
    const result = await pg.run(
      'UPDATE projects SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL',
      new Date().toISOString(),
      id
    );
    return result.changes > 0;
  },

  async regenerateApiKey(id) {
    const newApiKey = generateApiKey();
    const result = await pg.run(
      'UPDATE projects SET api_key_hash = ?, api_key_prefix = ?, api_key = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
      hashApiKey(newApiKey),
      newApiKey.substring(0, 12),
      newApiKey,
      new Date().toISOString(),
      id
    );
    return result.changes > 0 ? this.findById(id) : null;
  },

  async count() {
    const row = await pg.get<{ count: number }>(
      'SELECT COUNT(*)::int AS count FROM projects WHERE deleted_at IS NULL'
    );
    return row?.count ?? 0;
  },

  async reorder(projectIds) {
    const now = new Date().toISOString();
    await pg.transaction(async () => {
      await lockPositions();
      for (let i = 0; i < projectIds.length; i++) {
        await pg.run(
          'UPDATE projects SET position = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
          i,
          now,
          projectIds[i]
        );
      }
    });
  },

  async existsAll(projectIds) {
    // SQLite accepts an empty IN (); Postgres does not. Zero ids all exist.
    if (projectIds.length === 0) return true;
    const placeholders = projectIds.map(() => '?').join(', ');
    const row = await pg.get<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM projects WHERE id IN (${placeholders}) AND deleted_at IS NULL`,
      ...projectIds
    );
    return row?.count === projectIds.length;
  },
};
