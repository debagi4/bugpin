import { pg } from './client.js';
import { logger } from '../../utils/logger.js';

/**
 * Postgres schema for BugPin.
 *
 * Column types deliberately mirror the SQLite schema (TEXT ids, timestamps and JSON,
 * INTEGER flags) so rows map through the same code paths and API output stays
 * byte-identical. tests/fork/postgres-schema.test.ts compares both schemas column by
 * column, so an upstream schema change fails the test until a migration lands here.
 *
 * After rebasing onto an upstream release that adds src/server/database/migrations/NNN_*.sql:
 *   1. add a migration below that makes the same change in Postgres syntax;
 *   2. list the upstream file in UPSTREAM_MIGRATIONS_COVERED;
 *   3. port the repository changes in fork/postgres/repositories/.
 */

/** Upstream SQLite migrations whose effect the Postgres migrations below already include */
export const UPSTREAM_MIGRATIONS_COVERED = [
  '001_add_reporter_messages.sql',
  '002_add_report_source.sql',
  '003_add_reporter_locale.sql',
  '004_add_report_history.sql',
  '005_add_widget_version_observations.sql',
  '006_add_user_password_fields.sql',
  '007_add_two_factor.sql',
  '008_add_media_metadata.sql',
];

interface Migration {
  name: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    // Equivalent of upstream initSchema() plus SQLite migrations 001–008
    name: '0001_initial',
    sql: `
      CREATE TABLE users (
            id TEXT PRIMARY KEY,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            name TEXT NOT NULL,
            avatar_url TEXT,
            role TEXT NOT NULL DEFAULT 'viewer' CHECK(role IN ('admin', 'editor', 'viewer')),
            is_active INTEGER DEFAULT 1 NOT NULL CHECK(is_active IN (0, 1)),
            must_change_password INTEGER DEFAULT 0 NOT NULL CHECK(must_change_password IN (0, 1)),
            password_changed_at TEXT,
            created_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL,
            updated_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL,
            last_login_at TEXT,
            invitation_token TEXT UNIQUE,
            invitation_token_expires_at TEXT,
            invitation_sent_at TEXT,
            invitation_accepted_at TEXT
          );

      CREATE TABLE projects (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            api_key_hash TEXT UNIQUE NOT NULL,
            api_key_prefix TEXT NOT NULL,
            api_key TEXT NOT NULL DEFAULT '',
            settings TEXT DEFAULT '{}',
            reports_count INTEGER DEFAULT 0 NOT NULL,
            is_active INTEGER DEFAULT 1 NOT NULL CHECK(is_active IN (0, 1)),
            position INTEGER DEFAULT 0 NOT NULL,
            created_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL,
            updated_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL,
            deleted_at TEXT
          );

      CREATE TABLE sessions (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            ip_address TEXT,
            user_agent TEXT,
            created_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL,
            expires_at TEXT NOT NULL,
            last_activity_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL
          );

      CREATE TABLE user_totp (
            user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            secret_encrypted TEXT NOT NULL,
            confirmed_at TEXT,
            last_used_step INTEGER,
            created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'))
          );

      CREATE TABLE user_recovery_codes (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            code_hash TEXT NOT NULL,
            used_at TEXT,
            created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'))
          );

      CREATE TABLE user_passkeys (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            credential_id TEXT NOT NULL UNIQUE,
            public_key TEXT NOT NULL,
            counter INTEGER NOT NULL DEFAULT 0,
            transports TEXT,
            device_type TEXT,
            backed_up INTEGER NOT NULL DEFAULT 0 CHECK(backed_up IN (0, 1)),
            name TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')),
            last_used_at TEXT
          );

      CREATE TABLE reports (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            source TEXT DEFAULT 'widget' NOT NULL CHECK(source IN ('widget', 'manual')),
            title TEXT NOT NULL,
            description TEXT,
            status TEXT DEFAULT 'open' NOT NULL CHECK(status IN ('open', 'in_progress', 'resolved', 'closed')),
            priority TEXT DEFAULT 'medium' NOT NULL CHECK(priority IN ('lowest', 'low', 'medium', 'high', 'highest')),
            annotations TEXT,
            metadata TEXT NOT NULL,
            reporter_email TEXT,
            reporter_name TEXT,
            assigned_to TEXT REFERENCES users(id) ON DELETE SET NULL,
            custom_fields TEXT DEFAULT '{}',
            created_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL,
            updated_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL,
            resolved_at TEXT,
            resolved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
            closed_at TEXT,
            forwarded_to TEXT DEFAULT '[]',
            github_sync_status TEXT NULL CHECK(github_sync_status IN ('pending', 'synced', 'error')),
            github_sync_error TEXT NULL,
            github_issue_number INTEGER NULL,
            github_issue_url TEXT NULL,
            github_synced_at TEXT NULL,
            reporter_locale TEXT NOT NULL DEFAULT 'en',
            submission_id TEXT
          );

      CREATE TABLE report_history (
            id TEXT PRIMARY KEY,
            report_id TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
            user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
            action TEXT NOT NULL CHECK(action IN ('created', 'status_changed', 'priority_changed', 'assignee_changed')),
            old_value TEXT,
            new_value TEXT,
            created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'))
          );

      CREATE TABLE reporter_messages (
        id TEXT PRIMARY KEY,
        report_id TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id),
        message TEXT NOT NULL,
        sent_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')),
        created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'))
      );

      CREATE TABLE files (
            id TEXT PRIMARY KEY,
            report_id TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
            type TEXT NOT NULL CHECK(type IN ('screenshot', 'video', 'attachment')),
            filename TEXT NOT NULL,
            path TEXT NOT NULL,
            mime_type TEXT NOT NULL,
            size_bytes INTEGER NOT NULL,
            width INTEGER,
            height INTEGER,
            captured_at TEXT,
            duration_ms INTEGER,
            recording_quality TEXT CHECK(recording_quality IN ('low', 'standard', 'high')),
            created_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL
          );

      CREATE TABLE webhooks (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            url TEXT NOT NULL,
            secret TEXT,
            events TEXT DEFAULT '["report.created"]' NOT NULL,
            is_active INTEGER DEFAULT 1 NOT NULL CHECK(is_active IN (0, 1)),
            last_triggered_at TEXT,
            last_status_code INTEGER,
            failure_count INTEGER DEFAULT 0 NOT NULL,
            created_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL,
            updated_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL
          );

      CREATE TABLE integrations (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            type TEXT NOT NULL CHECK(type IN ('github', 'jira', 'slack', 'linear', 'webhook')),
            name TEXT NOT NULL,
            config TEXT NOT NULL,
            is_active INTEGER DEFAULT 1 NOT NULL CHECK(is_active IN (0, 1)),
            last_used_at TEXT,
            usage_count INTEGER DEFAULT 0 NOT NULL,
            created_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL,
            updated_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL
          );

      CREATE TABLE notification_preferences (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            notify_on_new_report INTEGER DEFAULT 1 NOT NULL,
            notify_on_status_change INTEGER DEFAULT 1 NOT NULL,
            notify_on_priority_change INTEGER DEFAULT 1 NOT NULL,
            notify_on_assignment INTEGER DEFAULT 1 NOT NULL,
            notify_on_deletion INTEGER DEFAULT 1 NOT NULL,
            email_enabled INTEGER DEFAULT 1 NOT NULL,
            created_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL,
            updated_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL,
            UNIQUE(user_id, project_id)
          );

      CREATE TABLE project_notification_defaults (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
            default_notify_on_new_report INTEGER DEFAULT 1 NOT NULL,
            default_notify_on_status_change INTEGER DEFAULT 1 NOT NULL,
            default_notify_on_priority_change INTEGER DEFAULT 1 NOT NULL,
            default_notify_on_assignment INTEGER DEFAULT 1 NOT NULL,
            default_notify_on_deletion INTEGER DEFAULT 1 NOT NULL,
            default_email_enabled INTEGER DEFAULT 1 NOT NULL,
            created_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL,
            updated_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL
          );

      CREATE TABLE api_tokens (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            token_hash TEXT UNIQUE NOT NULL,
            token_prefix TEXT NOT NULL,
            scopes TEXT DEFAULT '["read"]' NOT NULL,
            last_used_at TEXT,
            expires_at TEXT,
            created_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL,
            revoked_at TEXT
          );

      CREATE TABLE settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL
          );

      CREATE TABLE widget_version_observations (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        deployment_key TEXT NOT NULL CHECK(length(deployment_key) = 64),
        version TEXT NOT NULL CHECK(length(version) BETWEEN 5 AND 32),
        last_seen_at TEXT NOT NULL,
        PRIMARY KEY (project_id, deployment_key)
      );

      CREATE INDEX idx_api_tokens_expires ON api_tokens(expires_at) WHERE revoked_at IS NULL;

      CREATE INDEX idx_api_tokens_hash ON api_tokens(token_hash) WHERE revoked_at IS NULL;

      CREATE INDEX idx_api_tokens_user ON api_tokens(user_id);

      CREATE INDEX idx_files_report ON files(report_id);

      CREATE INDEX idx_files_type ON files(type);

      CREATE INDEX idx_integrations_active ON integrations(is_active) WHERE is_active = 1;

      CREATE INDEX idx_integrations_project ON integrations(project_id);

      CREATE INDEX idx_integrations_project_type ON integrations(project_id, type);

      CREATE INDEX idx_integrations_type ON integrations(type);

      CREATE INDEX idx_notification_preferences_enabled ON notification_preferences(email_enabled) WHERE email_enabled = 1;

      CREATE INDEX idx_notification_preferences_project ON notification_preferences(project_id);

      CREATE INDEX idx_notification_preferences_user ON notification_preferences(user_id);

      CREATE INDEX idx_projects_api_key_hash ON projects(api_key_hash) WHERE deleted_at IS NULL;

      CREATE INDEX idx_projects_created_at ON projects(created_at DESC);

      CREATE INDEX idx_projects_is_active ON projects(is_active) WHERE deleted_at IS NULL;

      CREATE INDEX idx_projects_position ON projects(position ASC) WHERE deleted_at IS NULL;

      CREATE INDEX idx_report_history_created_at ON report_history(report_id, created_at DESC);

      CREATE INDEX idx_report_history_report_id ON report_history(report_id);

      CREATE INDEX idx_reporter_messages_report_id ON reporter_messages(report_id);

      CREATE INDEX idx_reports_assigned_to ON reports(assigned_to);

      CREATE INDEX idx_reports_created_at ON reports(created_at DESC);

      CREATE INDEX idx_reports_github_sync_status ON reports(github_sync_status) WHERE github_sync_status IS NOT NULL;

      CREATE INDEX idx_reports_priority ON reports(priority);

      CREATE INDEX idx_reports_project ON reports(project_id);

      CREATE INDEX idx_reports_project_created ON reports(project_id, created_at DESC);

      CREATE INDEX idx_reports_project_status ON reports(project_id, status);

      CREATE UNIQUE INDEX idx_reports_project_submission ON reports(project_id, submission_id) WHERE submission_id IS NOT NULL;

      CREATE INDEX idx_reports_source ON reports(source);

      CREATE INDEX idx_reports_status ON reports(status);

      CREATE INDEX idx_sessions_expires ON sessions(expires_at);

      CREATE INDEX idx_sessions_user ON sessions(user_id);

      CREATE INDEX idx_user_passkeys_user ON user_passkeys(user_id);

      CREATE INDEX idx_user_recovery_codes_user ON user_recovery_codes(user_id);

      CREATE INDEX idx_users_email ON users(email);

      CREATE INDEX idx_users_invitation_token ON users(invitation_token) WHERE invitation_token IS NOT NULL;

      CREATE INDEX idx_users_role ON users(role);

      CREATE INDEX idx_webhooks_active ON webhooks(is_active) WHERE is_active = 1;

      CREATE INDEX idx_webhooks_project ON webhooks(project_id);

      CREATE INDEX idx_widget_version_observations_last_seen
        ON widget_version_observations(last_seen_at);

      -- Search: replaces the SQLite FTS5 table reports_fts (unicode61 tokenizer ~ 'simple')
      CREATE INDEX idx_reports_search ON reports
        USING GIN (to_tsvector('simple', title || ' ' || COALESCE(description, '')));

      -- Keep projects.reports_count in sync (SQLite triggers reports_count_insert/_delete)
      CREATE FUNCTION bugpin_reports_count() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'INSERT' THEN
          UPDATE projects SET reports_count = reports_count + 1 WHERE id = NEW.project_id;
        ELSE
          UPDATE projects SET reports_count = reports_count - 1 WHERE id = OLD.project_id;
        END IF;
        RETURN NULL;
      END $$ LANGUAGE plpgsql;

      CREATE TRIGGER reports_count_insert AFTER INSERT ON reports
        FOR EACH ROW EXECUTE FUNCTION bugpin_reports_count();
      CREATE TRIGGER reports_count_delete AFTER DELETE ON reports
        FOR EACH ROW EXECUTE FUNCTION bugpin_reports_count();
    `,
  },
];

/** Default settings, inserted on every start like upstream initSchema() does */
const DEFAULT_SETTINGS_SQL = `
  INSERT INTO settings (key, value) VALUES
    ('app_name', '"BugPin"'),
    ('app_url', '""'),
    ('smtp_enabled', 'false'),
    ('smtp_config', '{}'),
    ('retention_days', '90'),
    ('max_screenshot_size_mb', '10'),
    ('rate_limit_per_minute', '10'),
    ('update_check_enabled', 'true')
  ON CONFLICT (key) DO NOTHING
`;

export async function migratePostgres(): Promise<void> {
  await pg.exec(`
    CREATE TABLE IF NOT EXISTS migrations (
      id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      applied_at TEXT DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) NOT NULL
    )
  `);

  // One server migrates at a time; the lock is released when the transaction ends
  await pg.transaction(async () => {
    await pg.run('SELECT pg_advisory_xact_lock(4242001)');
    const applied = new Set(
      (await pg.all<{ name: string }>('SELECT name FROM migrations')).map((row) => row.name)
    );

    const known = new Set(MIGRATIONS.map((m) => m.name));
    const unknown = [...applied].filter((name) => !known.has(name));
    if (unknown.length > 0) {
      throw new Error(
        `This Postgres database was migrated by a newer build. Unknown migrations: ${unknown.join(', ')}`
      );
    }

    for (const migration of MIGRATIONS) {
      if (applied.has(migration.name)) continue;
      logger.info('Applying Postgres migration', { name: migration.name });
      await pg.exec(migration.sql);
      await pg.run('INSERT INTO migrations (name) VALUES (?)', migration.name);
    }

    await pg.exec(DEFAULT_SETTINGS_SQL);
  });
}
