import {
  apiTokensRepo,
  mapRowToApiToken,
  mapRowToApiTokenWithHash,
  type ApiTokenRow,
} from '../../../database/repositories/api-tokens.repo.js';
import { generateApiTokenId, generateApiToken } from '../../../utils/id.js';
import { hashApiKey, extractApiKeyPrefix } from '../../../utils/crypto.js';
import { pg } from '../client.js';

export const pgApiTokensRepo: typeof apiTokensRepo = {
  async create(data) {
    const id = generateApiTokenId();
    const rawToken = generateApiToken();
    const scopes = data.scopes ?? ['read'];
    await pg.run(
      `INSERT INTO api_tokens (id, user_id, name, token_hash, token_prefix, scopes, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      data.userId,
      data.name,
      hashApiKey(rawToken),
      extractApiKeyPrefix(rawToken),
      JSON.stringify(scopes),
      data.expiresAt ?? null,
      new Date().toISOString()
    );
    const token = await this.findById(id);
    if (!token) throw new Error('Failed to create API token');
    return { token, rawToken };
  },

  async findById(id) {
    const row = await pg.get<ApiTokenRow>(
      'SELECT * FROM api_tokens WHERE id = ? AND revoked_at IS NULL',
      id
    );
    return row ? mapRowToApiToken(row) : null;
  },

  async findByTokenHash(tokenHash) {
    const row = await pg.get<ApiTokenRow>(
      `SELECT * FROM api_tokens
       WHERE token_hash = ?
       AND revoked_at IS NULL
       AND (expires_at IS NULL OR expires_at > ?)`,
      tokenHash,
      new Date().toISOString()
    );
    return row ? mapRowToApiTokenWithHash(row) : null;
  },

  async findByUserId(userId) {
    const rows = await pg.all<ApiTokenRow>(
      'SELECT * FROM api_tokens WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at COLLATE "C" DESC',
      userId
    );
    return rows.map(mapRowToApiToken);
  },

  async updateLastUsed(id) {
    const result = await pg.run(
      'UPDATE api_tokens SET last_used_at = ? WHERE id = ?',
      new Date().toISOString(),
      id
    );
    return result.changes > 0;
  },

  async revoke(id) {
    const result = await pg.run(
      'UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL',
      new Date().toISOString(),
      id
    );
    return result.changes > 0;
  },

  async revokeAllForUser(userId) {
    const result = await pg.run(
      'UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
      new Date().toISOString(),
      userId
    );
    return result.changes;
  },

  async deleteExpired() {
    const result = await pg.run(
      'DELETE FROM api_tokens WHERE expires_at < ? OR revoked_at IS NOT NULL',
      new Date().toISOString()
    );
    return result.changes;
  },
};
