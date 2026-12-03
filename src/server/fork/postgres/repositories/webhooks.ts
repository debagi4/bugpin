import {
  webhooksRepo,
  mapRowToWebhook,
  type WebhookRow,
} from '../../../database/repositories/webhooks.repo.js';
import { generateWebhookId } from '../../../utils/id.js';
import { pg } from '../client.js';

export const pgWebhooksRepo: typeof webhooksRepo = {
  async create(data) {
    const id = generateWebhookId();
    const now = new Date().toISOString();
    await pg.run(
      `INSERT INTO webhooks (id, project_id, name, url, secret, events, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      data.projectId,
      data.name,
      data.url,
      data.secret ?? null,
      JSON.stringify(data.events ?? ['report.created']),
      1,
      now,
      now
    );
    const webhook = await this.findById(id);
    if (!webhook) throw new Error('Failed to create webhook');
    return webhook;
  },

  async findById(id) {
    const row = await pg.get<WebhookRow>('SELECT * FROM webhooks WHERE id = ?', id);
    return row ? mapRowToWebhook(row) : null;
  },

  async findAll() {
    const rows = await pg.all<WebhookRow>('SELECT * FROM webhooks ORDER BY created_at DESC');
    return rows.map(mapRowToWebhook);
  },

  async findByProjectId(projectId) {
    const rows = await pg.all<WebhookRow>(
      'SELECT * FROM webhooks WHERE project_id = ? ORDER BY created_at DESC',
      projectId
    );
    return rows.map(mapRowToWebhook);
  },

  async findActiveByEvent(projectId, event) {
    // events is a JSON array stored as text, like in SQLite
    const rows = await pg.all<WebhookRow>(
      `SELECT webhooks.*
       FROM webhooks, jsonb_array_elements_text(webhooks.events::jsonb) AS event(value)
       WHERE project_id = ?
         AND is_active = 1
         AND event.value = ?`,
      projectId,
      event
    );
    return rows.map(mapRowToWebhook);
  },

  async findActiveByProjectId(projectId) {
    const rows = await pg.all<WebhookRow>(
      'SELECT * FROM webhooks WHERE project_id = ? AND is_active = 1',
      projectId
    );
    return rows.map(mapRowToWebhook);
  },

  async update(id, updates) {
    const sets: string[] = ['updated_at = ?'];
    const params: (string | number)[] = [new Date().toISOString()];

    if (updates.name !== undefined) {
      sets.push('name = ?');
      params.push(updates.name);
    }
    if (updates.url !== undefined) {
      sets.push('url = ?');
      params.push(updates.url);
    }
    if (updates.secret !== undefined) {
      sets.push('secret = ?');
      params.push(updates.secret ?? '');
    }
    if (updates.events !== undefined) {
      sets.push('events = ?');
      params.push(JSON.stringify(updates.events));
    }
    if (updates.isActive !== undefined) {
      sets.push('is_active = ?');
      params.push(updates.isActive ? 1 : 0);
    }
    params.push(id);

    await pg.run(`UPDATE webhooks SET ${sets.join(', ')} WHERE id = ?`, ...params);
    return this.findById(id);
  },

  async recordTrigger(id, statusCode, success) {
    const now = new Date().toISOString();
    await pg.run(
      success
        ? 'UPDATE webhooks SET last_triggered_at = ?, last_status_code = ?, failure_count = 0 WHERE id = ?'
        : 'UPDATE webhooks SET last_triggered_at = ?, last_status_code = ?, failure_count = failure_count + 1 WHERE id = ?',
      now,
      statusCode,
      id
    );
  },

  async delete(id) {
    return (await pg.run('DELETE FROM webhooks WHERE id = ?', id)).changes > 0;
  },

  async deleteByProjectId(projectId) {
    return (await pg.run('DELETE FROM webhooks WHERE project_id = ?', projectId)).changes;
  },
};
