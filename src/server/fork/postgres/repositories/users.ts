import {
  usersRepo,
  mapRowToUser,
  mapRowToUserWithPassword,
  mapRowToUserWithInvitationToken,
  type UserRow,
} from '../../../database/repositories/users.repo.js';
import { generateUserId } from '../../../utils/id.js';
import { pg } from '../client.js';

// SQLite compares and sorts text byte-wise; COLLATE "C" keeps the same order in Postgres.

export const pgUsersRepo: typeof usersRepo = {
  async create(data) {
    const id = generateUserId();
    const now = new Date().toISOString();
    await pg.run(
      `INSERT INTO users (id, email, password_hash, name, avatar_url, role, is_active, must_change_password, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      data.email.toLowerCase(),
      data.passwordHash,
      data.name,
      data.avatarUrl ?? null,
      data.role ?? 'viewer',
      1,
      data.mustChangePassword ? 1 : 0,
      now,
      now
    );
    const user = await this.findById(id);
    if (!user) throw new Error('Failed to create user');
    return user;
  },

  async findById(id) {
    const row = await pg.get<UserRow>('SELECT * FROM users WHERE id = ?', id);
    return row ? mapRowToUser(row) : null;
  },

  async findByEmail(email) {
    const row = await pg.get<UserRow>('SELECT * FROM users WHERE email = ?', email.toLowerCase());
    return row ? mapRowToUser(row) : null;
  },

  async findByEmailWithPassword(email) {
    const row = await pg.get<UserRow>('SELECT * FROM users WHERE email = ?', email.toLowerCase());
    return row ? mapRowToUserWithPassword(row) : null;
  },

  async findAll() {
    const rows = await pg.all<UserRow>('SELECT * FROM users ORDER BY created_at COLLATE "C" DESC');
    return rows.map(mapRowToUser);
  },

  async findAssignable() {
    const rows = await pg.all<UserRow>(
      `SELECT * FROM users
       WHERE is_active = 1
         AND (invitation_sent_at IS NULL OR invitation_accepted_at IS NOT NULL)
       ORDER BY name COLLATE "C" ASC`
    );
    return rows.map(mapRowToUser);
  },

  async findByRole(role) {
    const rows = await pg.all<UserRow>(
      'SELECT * FROM users WHERE role = ? ORDER BY name COLLATE "C" ASC',
      role
    );
    return rows.map(mapRowToUser);
  },

  async update(id, updates) {
    const sets: string[] = ['updated_at = ?'];
    const params: (string | number | null)[] = [new Date().toISOString()];
    if (updates.name !== undefined) {
      sets.push('name = ?');
      params.push(updates.name);
    }
    if (updates.email !== undefined) {
      sets.push('email = ?');
      params.push(updates.email.toLowerCase());
    }
    if (updates.avatarUrl !== undefined) {
      sets.push('avatar_url = ?');
      params.push(updates.avatarUrl ?? '');
    }
    if (updates.role !== undefined) {
      sets.push('role = ?');
      params.push(updates.role);
    }
    if (updates.isActive !== undefined) {
      sets.push('is_active = ?');
      params.push(updates.isActive ? 1 : 0);
    }
    params.push(id);
    await pg.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, ...params);
    return this.findById(id);
  },

  async updatePassword(id, passwordHash) {
    const now = new Date().toISOString();
    const result = await pg.run(
      'UPDATE users SET password_hash = ?, must_change_password = 0, password_changed_at = ?, updated_at = ? WHERE id = ?',
      passwordHash,
      now,
      now,
      id
    );
    return result.changes > 0;
  },

  async setMustChangePassword(id, mustChangePassword) {
    await pg.run(
      'UPDATE users SET must_change_password = ?, updated_at = ? WHERE id = ?',
      mustChangePassword ? 1 : 0,
      new Date().toISOString(),
      id
    );
  },

  async updateLastLogin(id) {
    await pg.run('UPDATE users SET last_login_at = ? WHERE id = ?', new Date().toISOString(), id);
  },

  async updateAvatarUrl(id, avatarUrl) {
    await pg.run(
      'UPDATE users SET avatar_url = ?, updated_at = ? WHERE id = ?',
      avatarUrl,
      new Date().toISOString(),
      id
    );
    return this.findById(id);
  },

  async delete(id) {
    return (await pg.run('DELETE FROM users WHERE id = ?', id)).changes > 0;
  },

  async count() {
    const row = await pg.get<{ count: number }>('SELECT COUNT(*)::int AS count FROM users');
    return row?.count ?? 0;
  },

  async emailExists(email, excludeId) {
    const row = excludeId
      ? await pg.get<{ count: number }>(
          'SELECT COUNT(*)::int AS count FROM users WHERE email = ? AND id != ?',
          email.toLowerCase(),
          excludeId
        )
      : await pg.get<{ count: number }>(
          'SELECT COUNT(*)::int AS count FROM users WHERE email = ?',
          email.toLowerCase()
        );
    return (row?.count ?? 0) > 0;
  },

  async createInvited(data) {
    const id = generateUserId();
    const now = new Date().toISOString();
    await pg.run(
      `INSERT INTO users (id, email, password_hash, name, role, is_active, invitation_token, invitation_token_expires_at, invitation_sent_at, created_at, updated_at)
       VALUES (?, ?, '', ?, ?, 0, ?, ?, ?, ?, ?)`,
      id,
      data.email.toLowerCase(),
      data.name,
      data.role ?? 'viewer',
      data.invitationToken,
      data.invitationTokenExpiresAt,
      now,
      now,
      now
    );
    const user = await this.findById(id);
    if (!user) throw new Error('Failed to create invited user');
    return user;
  },

  async findByInvitationToken(token) {
    const row = await pg.get<UserRow>('SELECT * FROM users WHERE invitation_token = ?', token);
    return row ? mapRowToUserWithInvitationToken(row) : null;
  },

  async acceptInvitation(id, token, passwordHash, name) {
    const now = new Date().toISOString();
    const sets = [
      'password_hash = ?',
      'invitation_token = NULL',
      'invitation_token_expires_at = NULL',
      'invitation_accepted_at = ?',
      'is_active = 1',
      'updated_at = ?',
    ];
    const params: (string | null)[] = [passwordHash, now, now];
    if (name !== undefined) {
      sets.push('name = ?');
      params.push(name);
    }
    params.push(id, token);
    const result = await pg.run(
      `UPDATE users SET ${sets.join(', ')}
       WHERE id = ?
         AND invitation_token = ?
         AND invitation_sent_at IS NOT NULL
         AND invitation_accepted_at IS NULL`,
      ...params
    );
    if (result.changes === 0) return null;
    return this.findById(id);
  },

  async updateInvitationToken(id, token, expiresAt) {
    const now = new Date().toISOString();
    const result = await pg.run(
      `UPDATE users SET invitation_token = ?, invitation_token_expires_at = ?, invitation_sent_at = ?, updated_at = ?
       WHERE id = ?
         AND invitation_sent_at IS NOT NULL
         AND invitation_accepted_at IS NULL`,
      token,
      expiresAt,
      now,
      now,
      id
    );
    if (result.changes === 0) return null;
    return this.findById(id);
  },
};
