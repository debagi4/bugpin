import {
  sessionsRepo,
  mapRowToSession,
  type SessionRow,
} from '../../../database/repositories/sessions.repo.js';
import { generateSessionId } from '../../../utils/id.js';
import { pg } from '../client.js';

export const pgSessionsRepo: typeof sessionsRepo = {
  async create(data) {
    const id = generateSessionId();
    const now = new Date().toISOString();
    await pg.run(
      `INSERT INTO sessions (id, user_id, ip_address, user_agent, created_at, expires_at, last_activity_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      data.userId,
      data.ipAddress ?? null,
      data.userAgent ?? null,
      now,
      data.expiresAt,
      now
    );
    const session = await this.findById(id);
    if (!session) throw new Error('Failed to create session');
    return session;
  },

  async findById(id) {
    const row = await pg.get<SessionRow>('SELECT * FROM sessions WHERE id = ?', id);
    return row ? mapRowToSession(row) : null;
  },

  async findValidById(id) {
    const row = await pg.get<SessionRow>(
      'SELECT * FROM sessions WHERE id = ? AND expires_at > ?',
      id,
      new Date().toISOString()
    );
    return row ? mapRowToSession(row) : null;
  },

  async findByUserId(userId) {
    const rows = await pg.all<SessionRow>(
      'SELECT * FROM sessions WHERE user_id = ? ORDER BY created_at DESC',
      userId
    );
    return rows.map(mapRowToSession);
  },

  async updateActivity(id) {
    await pg.run(
      'UPDATE sessions SET last_activity_at = ? WHERE id = ?',
      new Date().toISOString(),
      id
    );
  },

  async delete(id) {
    return (await pg.run('DELETE FROM sessions WHERE id = ?', id)).changes > 0;
  },

  async deleteByUserId(userId) {
    return (await pg.run('DELETE FROM sessions WHERE user_id = ?', userId)).changes;
  },

  async deleteByUserIdExcept(userId, exceptSessionId) {
    return (
      await pg.run('DELETE FROM sessions WHERE user_id = ? AND id != ?', userId, exceptSessionId)
    ).changes;
  },

  async deleteExpired() {
    return (await pg.run('DELETE FROM sessions WHERE expires_at < ?', new Date().toISOString()))
      .changes;
  },

  async extend(id, newExpiresAt) {
    return (
      (await pg.run('UPDATE sessions SET expires_at = ? WHERE id = ?', newExpiresAt, id)).changes >
      0
    );
  },
};
