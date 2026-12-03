import { normalizePasswordPolicy, type PasswordPolicy } from '@shared/password-policy';
import type {
  AppSettings,
  TwoFactorPolicy,
  ThemeColors,
  GlobalScreenshotSettings,
  NotificationDefaultSettings,
  BrandingSettings,
  AdminButtonColors,
  ReporterNotificationSettings,
  ProjectLanguageSettings,
  PrivacySettings,
} from '@shared/types';
import {
  settingsRepo,
  camelCase,
  mergeGlobalWidgetLauncherButton,
  KEY_MAP,
  DEFAULT_ADMIN_BUTTON,
  DEFAULT_BRANDING,
  DEFAULT_LANGUAGE,
  DEFAULT_NOTIFICATIONS,
  DEFAULT_PRIVACY,
  DEFAULT_REPORTER_NOTIFICATIONS,
  DEFAULT_SCREENSHOT,
  DEFAULT_WIDGET_DIALOG,
  type SettingRow,
} from '../../../database/repositories/settings.repo.js';
import { pg } from '../client.js';

const UPSERT = `INSERT INTO settings (key, value, updated_at)
  VALUES (?, ?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`;

function synchronousOnly(name: string): never {
  // Upstream exposes these synchronously (bun:sqlite); Postgres cannot answer synchronously.
  // Nothing in this codebase calls them; fail loudly instead of returning a Promise.
  throw new Error(`settingsRepo.${name}() is synchronous and not supported on Postgres`);
}

export const pgSettingsRepo: typeof settingsRepo = {
  async get<T>(key: string): Promise<T | null> {
    const row = await pg.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key);
    return row ? (JSON.parse(row.value) as T) : null;
  },

  async set<T>(key: string, value: T): Promise<void> {
    await pg.run(UPSERT, key, JSON.stringify(value), new Date().toISOString());
  },

  compareAndSet() {
    return synchronousOnly('compareAndSet');
  },

  mutate() {
    return synchronousOnly('mutate');
  },

  // Mirrors upstream settingsRepo.getAll(); keep in sync when upstream adds a setting
  async getAll(): Promise<AppSettings> {
    const rows = await pg.all<SettingRow>('SELECT key, value FROM settings');
    const settings: Record<string, unknown> = {};
    for (const row of rows) {
      settings[camelCase(row.key)] = JSON.parse(row.value);
    }

    return {
      appName: (settings.appName as string) ?? 'BugPin',
      appUrl: (settings.appUrl as string) ?? '',
      retentionDays: (settings.retentionDays as number) ?? 90,
      rateLimitPerMinute: (settings.rateLimitPerMinute as number) ?? 10,
      sessionMaxAgeDays: (settings.sessionMaxAgeDays as number) ?? 7,
      invitationExpirationDays: (settings.invitationExpirationDays as number) ?? 7,
      updateCheckEnabled: (settings.updateCheckEnabled as boolean) ?? true,
      enforceHttps: (settings.enforceHttps as boolean) ?? false,
      twoFactorPolicy: (settings.twoFactorPolicy as TwoFactorPolicy) ?? 'off',
      passwordPolicy: normalizePasswordPolicy(settings.passwordPolicy as Partial<PasswordPolicy>),
      privacy: {
        ...DEFAULT_PRIVACY,
        ...(settings.privacy as Partial<PrivacySettings>),
      },
      smtpEnabled: (settings.smtpEnabled as boolean) ?? false,
      smtpConfig: (settings.smtpConfig as AppSettings['smtpConfig']) ?? {},
      s3Enabled: (settings.s3Enabled as boolean) ?? false,
      s3Config: (settings.s3Config as AppSettings['s3Config']) ?? {},
      widgetLauncherButton: mergeGlobalWidgetLauncherButton(settings.widgetLauncherButton),
      widgetDialog: {
        ...DEFAULT_WIDGET_DIALOG,
        ...(settings.widgetDialog as Partial<ThemeColors>),
      },
      screenshot: {
        ...DEFAULT_SCREENSHOT,
        ...(settings.screenshot as Partial<GlobalScreenshotSettings>),
        maxVideoUploadSizeMb: Math.min(
          (settings.screenshot as Partial<GlobalScreenshotSettings>)?.maxVideoUploadSizeMb ??
            DEFAULT_SCREENSHOT.maxVideoUploadSizeMb,
          100
        ),
      },
      notifications: {
        ...DEFAULT_NOTIFICATIONS,
        ...(settings.notifications as Partial<NotificationDefaultSettings>),
      },
      reporterNotifications: {
        ...DEFAULT_REPORTER_NOTIFICATIONS,
        ...(settings.reporterNotifications as Partial<ReporterNotificationSettings>),
      },
      branding: {
        ...DEFAULT_BRANDING,
        ...(settings.branding as Partial<BrandingSettings>),
      },
      adminButton: {
        ...DEFAULT_ADMIN_BUTTON,
        ...(settings.adminButton as Partial<AdminButtonColors>),
      },
      language: {
        ...DEFAULT_LANGUAGE,
        ...(settings.language as Partial<ProjectLanguageSettings>),
      },
    };
  },

  async updateAll(updates) {
    const now = new Date().toISOString();
    await pg.transaction(async () => {
      for (const [propName, value] of Object.entries(updates)) {
        const dbKey = KEY_MAP[propName];
        if (dbKey && value !== undefined) {
          await pg.run(UPSERT, dbKey, JSON.stringify(value), now);
        }
      }
    });
    return this.getAll();
  },

  async updateNested(key, updates) {
    const current = await this.getAll();
    const currentValue = current[key];
    const newValue =
      typeof currentValue === 'object' && currentValue !== null
        ? { ...currentValue, ...updates }
        : updates;
    const dbKey = KEY_MAP[key];
    if (dbKey) await this.set(dbKey, newValue);
    return this.getAll();
  },

  async delete(key) {
    return (await pg.run('DELETE FROM settings WHERE key = ?', key)).changes > 0;
  },
};
