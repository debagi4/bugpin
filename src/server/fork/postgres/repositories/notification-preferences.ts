import { randomUUID } from 'crypto';
import {
  notificationPreferencesRepo,
  projectNotificationDefaultsRepo,
  mapRowToPreferences,
  mapRowToDefaults,
  toFlag,
  type NotificationPreferencesRow,
  type ProjectNotificationDefaultsRow,
} from '../../../database/repositories/notification-preferences.repo.js';
import { pg } from '../client.js';

export const pgNotificationPreferencesRepo: typeof notificationPreferencesRepo = {
  async findByUserAndProject(userId, projectId) {
    const row = await pg.get<NotificationPreferencesRow>(
      'SELECT * FROM notification_preferences WHERE user_id = ? AND project_id = ?',
      userId,
      projectId
    );
    return row ? mapRowToPreferences(row) : null;
  },

  async findByUser(userId) {
    const rows = await pg.all<NotificationPreferencesRow>(
      'SELECT * FROM notification_preferences WHERE user_id = ? ORDER BY created_at DESC',
      userId
    );
    return rows.map(mapRowToPreferences);
  },

  async findByProjectWithEmailEnabled(projectId, globalDefaults) {
    // Precedence per flag: user preferences row -> project defaults -> global defaults.
    const rows = await pg.all<NotificationPreferencesRow>(
      `SELECT
        COALESCE(np.id, 'default-' || u.id) as id,
        u.id as user_id,
        ?::text as project_id,
        COALESCE(np.notify_on_new_report, pnd.default_notify_on_new_report, ?::int) as notify_on_new_report,
        COALESCE(np.notify_on_status_change, pnd.default_notify_on_status_change, ?::int) as notify_on_status_change,
        COALESCE(np.notify_on_priority_change, pnd.default_notify_on_priority_change, ?::int) as notify_on_priority_change,
        COALESCE(np.notify_on_assignment, pnd.default_notify_on_assignment, ?::int) as notify_on_assignment,
        COALESCE(np.notify_on_deletion, pnd.default_notify_on_deletion, ?::int) as notify_on_deletion,
        COALESCE(np.email_enabled, pnd.default_email_enabled, ?::int) as email_enabled,
        COALESCE(np.created_at, u.created_at) as created_at,
        COALESCE(np.updated_at, u.updated_at) as updated_at
      FROM users u
      LEFT JOIN notification_preferences np ON np.user_id = u.id AND np.project_id = ?
      LEFT JOIN project_notification_defaults pnd ON pnd.project_id = ?
      WHERE u.is_active = 1
        AND COALESCE(np.email_enabled, pnd.default_email_enabled, ?::int) = 1`,
      projectId,
      toFlag(globalDefaults.notifyOnNewReport),
      toFlag(globalDefaults.notifyOnStatusChange),
      toFlag(globalDefaults.notifyOnPriorityChange),
      toFlag(globalDefaults.notifyOnAssignment),
      toFlag(globalDefaults.notifyOnDeletion),
      toFlag(globalDefaults.emailEnabled),
      projectId,
      projectId,
      toFlag(globalDefaults.emailEnabled)
    );
    return rows.map(mapRowToPreferences);
  },

  async upsert(userId, projectId, preferences, globalDefaults) {
    const now = new Date().toISOString();
    const existing = await this.findByUserAndProject(userId, projectId);

    if (existing) {
      const sets: string[] = ['updated_at = ?'];
      const params: (string | number)[] = [now];
      const flags: [boolean | undefined, string][] = [
        [preferences.notifyOnNewReport, 'notify_on_new_report'],
        [preferences.notifyOnStatusChange, 'notify_on_status_change'],
        [preferences.notifyOnPriorityChange, 'notify_on_priority_change'],
        [preferences.notifyOnAssignment, 'notify_on_assignment'],
        [preferences.notifyOnDeletion, 'notify_on_deletion'],
        [preferences.emailEnabled, 'email_enabled'],
      ];
      for (const [value, column] of flags) {
        if (value === undefined) continue;
        sets.push(`${column} = ?`);
        params.push(value ? 1 : 0);
      }
      await pg.run(
        `UPDATE notification_preferences SET ${sets.join(', ')} WHERE id = ?`,
        ...params,
        existing.id
      );
      return (await this.findByUserAndProject(userId, projectId))!;
    }

    // Create with defaults from project, then global defaults
    const defaults = await projectNotificationDefaultsRepo.findByProject(projectId);
    const inserted = await pg.run(
      `INSERT INTO notification_preferences (
        id, user_id, project_id,
        notify_on_new_report, notify_on_status_change, notify_on_priority_change, notify_on_assignment,
        notify_on_deletion, email_enabled, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (user_id, project_id) DO NOTHING`,
      randomUUID(),
      userId,
      projectId,
      toFlag(
        preferences.notifyOnNewReport ??
          defaults?.defaultNotifyOnNewReport ??
          globalDefaults.notifyOnNewReport
      ),
      toFlag(
        preferences.notifyOnStatusChange ??
          defaults?.defaultNotifyOnStatusChange ??
          globalDefaults.notifyOnStatusChange
      ),
      toFlag(
        preferences.notifyOnPriorityChange ??
          defaults?.defaultNotifyOnPriorityChange ??
          globalDefaults.notifyOnPriorityChange
      ),
      toFlag(
        preferences.notifyOnAssignment ??
          defaults?.defaultNotifyOnAssignment ??
          globalDefaults.notifyOnAssignment
      ),
      toFlag(
        preferences.notifyOnDeletion ??
          defaults?.defaultNotifyOnDeletion ??
          globalDefaults.notifyOnDeletion
      ),
      toFlag(
        preferences.emailEnabled ?? defaults?.defaultEmailEnabled ?? globalDefaults.emailEnabled
      ),
      now,
      now
    );
    // A concurrent call created the row in between: apply these preferences to it
    if (inserted.changes === 0) return this.upsert(userId, projectId, preferences, globalDefaults);
    return (await this.findByUserAndProject(userId, projectId))!;
  },

  async delete(userId, projectId) {
    const result = await pg.run(
      'DELETE FROM notification_preferences WHERE user_id = ? AND project_id = ?',
      userId,
      projectId
    );
    return result.changes > 0;
  },

  async getOrCreate(userId, projectId, globalDefaults) {
    const existing = await this.findByUserAndProject(userId, projectId);
    if (existing) return existing;
    return this.upsert(userId, projectId, {}, globalDefaults);
  },
};

export const pgProjectNotificationDefaultsRepo: typeof projectNotificationDefaultsRepo = {
  async findByProject(projectId) {
    const row = await pg.get<ProjectNotificationDefaultsRow>(
      'SELECT * FROM project_notification_defaults WHERE project_id = ?',
      projectId
    );
    return row ? mapRowToDefaults(row) : null;
  },

  async upsert(projectId, defaults) {
    const now = new Date().toISOString();
    const existing = await this.findByProject(projectId);

    if (existing) {
      const sets: string[] = ['updated_at = ?'];
      const params: (string | number)[] = [now];
      const flags: [boolean | undefined, string][] = [
        [defaults.defaultNotifyOnNewReport, 'default_notify_on_new_report'],
        [defaults.defaultNotifyOnStatusChange, 'default_notify_on_status_change'],
        [defaults.defaultNotifyOnPriorityChange, 'default_notify_on_priority_change'],
        [defaults.defaultNotifyOnAssignment, 'default_notify_on_assignment'],
        [defaults.defaultNotifyOnDeletion, 'default_notify_on_deletion'],
        [defaults.defaultEmailEnabled, 'default_email_enabled'],
      ];
      for (const [value, column] of flags) {
        if (value === undefined) continue;
        sets.push(`${column} = ?`);
        params.push(value ? 1 : 0);
      }
      await pg.run(
        `UPDATE project_notification_defaults SET ${sets.join(', ')} WHERE id = ?`,
        ...params,
        existing.id
      );
      return (await this.findByProject(projectId))!;
    }

    const inserted = await pg.run(
      `INSERT INTO project_notification_defaults (
        id, project_id,
        default_notify_on_new_report, default_notify_on_status_change,
        default_notify_on_priority_change, default_notify_on_assignment,
        default_notify_on_deletion, default_email_enabled, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (project_id) DO NOTHING`,
      randomUUID(),
      projectId,
      (defaults.defaultNotifyOnNewReport ?? true) ? 1 : 0,
      (defaults.defaultNotifyOnStatusChange ?? true) ? 1 : 0,
      (defaults.defaultNotifyOnPriorityChange ?? true) ? 1 : 0,
      (defaults.defaultNotifyOnAssignment ?? true) ? 1 : 0,
      (defaults.defaultNotifyOnDeletion ?? true) ? 1 : 0,
      (defaults.defaultEmailEnabled ?? true) ? 1 : 0,
      now,
      now
    );
    // A concurrent call created the row in between: apply these defaults to it
    if (inserted.changes === 0) return this.upsert(projectId, defaults);
    return (await this.findByProject(projectId))!;
  },

  async delete(projectId) {
    const result = await pg.run(
      'DELETE FROM project_notification_defaults WHERE project_id = ?',
      projectId
    );
    return result.changes > 0;
  },
};
