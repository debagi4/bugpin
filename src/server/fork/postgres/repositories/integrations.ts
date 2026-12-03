import {
  integrationsRepo,
  mapRowToIntegration,
  type IntegrationRow,
} from '../../../database/repositories/integrations.repo.js';
import { generateId } from '../../../utils/id.js';
import { pg } from '../client.js';

export const pgIntegrationsRepo: typeof integrationsRepo = {
  async create(data) {
    const id = generateId('int');
    const now = new Date().toISOString();
    await pg.run(
      `INSERT INTO integrations (id, project_id, type, name, config, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      data.projectId,
      data.type,
      data.name,
      JSON.stringify(data.config),
      data.isActive !== false ? 1 : 0,
      now,
      now
    );
    const integration = await this.findById(id);
    if (!integration) throw new Error('Failed to create integration');
    return integration;
  },

  async findById(id) {
    const row = await pg.get<IntegrationRow>('SELECT * FROM integrations WHERE id = ?', id);
    return row ? mapRowToIntegration(row) : null;
  },

  async findByProjectId(projectId) {
    const rows = await pg.all<IntegrationRow>(
      'SELECT * FROM integrations WHERE project_id = ? ORDER BY created_at DESC',
      projectId
    );
    return rows.map(mapRowToIntegration);
  },

  async findByProjectAndType(projectId, type) {
    const rows = await pg.all<IntegrationRow>(
      'SELECT * FROM integrations WHERE project_id = ? AND type = ? ORDER BY created_at DESC',
      projectId,
      type
    );
    return rows.map(mapRowToIntegration);
  },

  async findActiveByProjectId(projectId) {
    const rows = await pg.all<IntegrationRow>(
      'SELECT * FROM integrations WHERE project_id = ? AND is_active = 1 ORDER BY created_at DESC',
      projectId
    );
    return rows.map(mapRowToIntegration);
  },

  async update(id, updates) {
    const sets: string[] = ['updated_at = ?'];
    const params: (string | number)[] = [new Date().toISOString()];

    if (updates.name !== undefined) {
      sets.push('name = ?');
      params.push(updates.name);
    }
    if (updates.config !== undefined) {
      sets.push('config = ?');
      params.push(JSON.stringify(updates.config));
    }
    if (updates.isActive !== undefined) {
      sets.push('is_active = ?');
      params.push(updates.isActive ? 1 : 0);
    }
    params.push(id);

    await pg.run(`UPDATE integrations SET ${sets.join(', ')} WHERE id = ?`, ...params);
    return this.findById(id);
  },

  async delete(id) {
    return (await pg.run('DELETE FROM integrations WHERE id = ?', id)).changes > 0;
  },

  async updateLastUsed(id) {
    const now = new Date().toISOString();
    await pg.run(
      'UPDATE integrations SET last_used_at = ?, usage_count = usage_count + 1, updated_at = ? WHERE id = ?',
      now,
      now,
      id
    );
  },

  async countByProject(projectId) {
    const row = await pg.get<{ count: number }>(
      'SELECT COUNT(*)::int AS count FROM integrations WHERE project_id = ?',
      projectId
    );
    return row?.count ?? 0;
  },
};
