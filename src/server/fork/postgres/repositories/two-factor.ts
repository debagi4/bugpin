import {
  twoFactorRepo,
  mapPasskey,
  type PasskeyRow,
  type TotpRow,
} from '../../../database/repositories/two-factor.repo.js';
import { generateId } from '../../../utils/id.js';
import { pg } from '../client.js';

export const pgTwoFactorRepo: typeof twoFactorRepo = {
  // Authenticator app (TOTP)

  async getTotp(userId) {
    const row = await pg.get<TotpRow>('SELECT * FROM user_totp WHERE user_id = ?', userId);
    if (!row) return null;
    return {
      userId: row.user_id,
      secretEncrypted: row.secret_encrypted,
      confirmedAt: row.confirmed_at,
      lastUsedStep: row.last_used_step,
    };
  },

  async savePendingTotp(userId, secretEncrypted) {
    const result = await pg.run(
      `INSERT INTO user_totp (user_id, secret_encrypted, confirmed_at, last_used_step, created_at)
       VALUES (?, ?, NULL, NULL, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         secret_encrypted = excluded.secret_encrypted,
         last_used_step = NULL,
         created_at = excluded.created_at
       WHERE user_totp.confirmed_at IS NULL`,
      userId,
      secretEncrypted,
      new Date().toISOString()
    );
    return result.changes > 0;
  },

  async confirmTotp(userId, step) {
    const result = await pg.run(
      `UPDATE user_totp SET confirmed_at = ?, last_used_step = ?
       WHERE user_id = ? AND confirmed_at IS NULL`,
      new Date().toISOString(),
      step,
      userId
    );
    return result.changes > 0;
  },

  async markTotpStepUsed(userId, step) {
    const result = await pg.run(
      `UPDATE user_totp SET last_used_step = ?
       WHERE user_id = ? AND confirmed_at IS NOT NULL
         AND (last_used_step IS NULL OR last_used_step < ?)`,
      step,
      userId,
      step
    );
    return result.changes > 0;
  },

  async deleteTotp(userId) {
    await pg.run('DELETE FROM user_totp WHERE user_id = ?', userId);
  },

  // Recovery codes

  async replaceRecoveryCodes(userId, codeHashes) {
    const now = new Date().toISOString();
    await pg.transaction(async () => {
      await pg.run('DELETE FROM user_recovery_codes WHERE user_id = ?', userId);
      for (const hash of codeHashes) {
        await pg.run(
          'INSERT INTO user_recovery_codes (id, user_id, code_hash, created_at) VALUES (?, ?, ?, ?)',
          generateId('rec'),
          userId,
          hash,
          now
        );
      }
    });
  },

  async countUnusedRecoveryCodes(userId) {
    const row = await pg.get<{ count: number }>(
      'SELECT COUNT(*)::int AS count FROM user_recovery_codes WHERE user_id = ? AND used_at IS NULL',
      userId
    );
    return row?.count ?? 0;
  },

  async consumeRecoveryCode(userId, codeHash) {
    const result = await pg.run(
      `UPDATE user_recovery_codes SET used_at = ?
       WHERE user_id = ? AND code_hash = ? AND used_at IS NULL`,
      new Date().toISOString(),
      userId,
      codeHash
    );
    return result.changes > 0;
  },

  async deleteRecoveryCodes(userId) {
    await pg.run('DELETE FROM user_recovery_codes WHERE user_id = ?', userId);
  },

  // Passkeys

  async listPasskeys(userId) {
    const rows = await pg.all<PasskeyRow>(
      'SELECT * FROM user_passkeys WHERE user_id = ? ORDER BY created_at COLLATE "C" ASC',
      userId
    );
    return rows.map(mapPasskey);
  },

  async countPasskeys(userId) {
    const row = await pg.get<{ count: number }>(
      'SELECT COUNT(*)::int AS count FROM user_passkeys WHERE user_id = ?',
      userId
    );
    return row?.count ?? 0;
  },

  async findPasskeyByCredentialId(credentialId) {
    const row = await pg.get<PasskeyRow>(
      'SELECT * FROM user_passkeys WHERE credential_id = ?',
      credentialId
    );
    return row ? mapPasskey(row) : null;
  },

  async createPasskey(data) {
    await pg.run(
      `INSERT INTO user_passkeys
         (id, user_id, credential_id, public_key, counter, transports, device_type, backed_up, name, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      generateId('pk'),
      data.userId,
      data.credentialId,
      data.publicKey,
      data.counter,
      JSON.stringify(data.transports),
      data.deviceType ?? null,
      data.backedUp ? 1 : 0,
      data.name,
      new Date().toISOString()
    );
    const created = await this.findPasskeyByCredentialId(data.credentialId);
    if (!created) throw new Error('Failed to create passkey');
    return created;
  },

  async recordPasskeyUse(id, counter) {
    await pg.run(
      'UPDATE user_passkeys SET counter = ?, last_used_at = ? WHERE id = ?',
      counter,
      new Date().toISOString(),
      id
    );
  },

  async renamePasskey(userId, id, name) {
    const result = await pg.run(
      'UPDATE user_passkeys SET name = ? WHERE id = ? AND user_id = ?',
      name,
      id,
      userId
    );
    return result.changes > 0;
  },

  async deletePasskey(userId, id) {
    const result = await pg.run(
      'DELETE FROM user_passkeys WHERE id = ? AND user_id = ?',
      id,
      userId
    );
    return result.changes > 0;
  },

  // Aggregates

  async listUserIdsWithTwoFactor() {
    const rows = await pg.all<{ user_id: string }>(
      `SELECT user_id FROM user_totp WHERE confirmed_at IS NOT NULL
       UNION SELECT user_id FROM user_passkeys`
    );
    return new Set(rows.map((row) => row.user_id));
  },

  async resetUser(userId) {
    await pg.transaction(async () => {
      await pg.run('DELETE FROM user_totp WHERE user_id = ?', userId);
      await pg.run('DELETE FROM user_recovery_codes WHERE user_id = ?', userId);
      await pg.run('DELETE FROM user_passkeys WHERE user_id = ?', userId);
    });
  },
};
