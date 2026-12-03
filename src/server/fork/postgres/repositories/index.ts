import { apiTokensRepo } from '../../../database/repositories/api-tokens.repo.js';
import { pgApiTokensRepo } from './api-tokens.js';
import { filesRepo } from '../../../database/repositories/files.repo.js';
import { pgFilesRepo } from './files.js';
import { integrationsRepo } from '../../../database/repositories/integrations.repo.js';
import { pgIntegrationsRepo } from './integrations.js';
import {
  notificationPreferencesRepo,
  projectNotificationDefaultsRepo,
} from '../../../database/repositories/notification-preferences.repo.js';
import {
  pgNotificationPreferencesRepo,
  pgProjectNotificationDefaultsRepo,
} from './notification-preferences.js';
import { projectsRepo } from '../../../database/repositories/projects.repo.js';
import { pgProjectsRepo } from './projects.js';
import { reportHistoryRepo } from '../../../database/repositories/report-history.repo.js';
import { pgReportHistoryRepo } from './report-history.js';
import { reporterMessagesRepo } from '../../../database/repositories/reporter-messages.repo.js';
import { pgReporterMessagesRepo } from './reporter-messages.js';
import { reportsRepo } from '../../../database/repositories/reports.repo.js';
import { pgReportsRepo } from './reports.js';
import { sessionsRepo } from '../../../database/repositories/sessions.repo.js';
import { pgSessionsRepo } from './sessions.js';
import { settingsRepo } from '../../../database/repositories/settings.repo.js';
import { pgSettingsRepo } from './settings.js';
import { twoFactorRepo } from '../../../database/repositories/two-factor.repo.js';
import { pgTwoFactorRepo } from './two-factor.js';
import { usersRepo } from '../../../database/repositories/users.repo.js';
import { pgUsersRepo } from './users.js';
import { webhooksRepo } from '../../../database/repositories/webhooks.repo.js';
import { pgWebhooksRepo } from './webhooks.js';
import { widgetVersionObservationsRepo } from '../../../database/repositories/widget-version-observations.repo.js';
import { pgWidgetVersionObservationsRepo } from './widget-version-observations.js';

/**
 * Every upstream repository singleton paired with its Postgres implementation.
 *
 * Services import the SQLite singletons directly, so instead of editing every import
 * upstream, the Postgres methods are copied onto those same objects at startup. Each
 * implementation is typed as `typeof <upstreamRepo>`, so a method added upstream fails
 * typecheck here until it is ported.
 */
const REPOSITORIES: [string, object, object][] = [
  ['apiTokensRepo', apiTokensRepo, pgApiTokensRepo],
  ['filesRepo', filesRepo, pgFilesRepo],
  ['integrationsRepo', integrationsRepo, pgIntegrationsRepo],
  ['notificationPreferencesRepo', notificationPreferencesRepo, pgNotificationPreferencesRepo],
  [
    'projectNotificationDefaultsRepo',
    projectNotificationDefaultsRepo,
    pgProjectNotificationDefaultsRepo,
  ],
  ['projectsRepo', projectsRepo, pgProjectsRepo],
  ['reportHistoryRepo', reportHistoryRepo, pgReportHistoryRepo],
  ['reporterMessagesRepo', reporterMessagesRepo, pgReporterMessagesRepo],
  ['reportsRepo', reportsRepo, pgReportsRepo],
  ['sessionsRepo', sessionsRepo, pgSessionsRepo],
  ['settingsRepo', settingsRepo, pgSettingsRepo],
  ['twoFactorRepo', twoFactorRepo, pgTwoFactorRepo],
  ['usersRepo', usersRepo, pgUsersRepo],
  ['webhooksRepo', webhooksRepo, pgWebhooksRepo],
  ['widgetVersionObservationsRepo', widgetVersionObservationsRepo, pgWidgetVersionObservationsRepo],
];

/** Upstream SQLite methods as they were before installation; used by parity tests */
export const upstreamImplementations = new Map<string, Record<string, unknown>>();

export function installPostgresRepositories(): void {
  for (const [name, target, implementation] of REPOSITORIES) {
    if (!upstreamImplementations.has(name)) upstreamImplementations.set(name, { ...target });
    const missing = Object.entries(target)
      .filter(([key, value]) => typeof value === 'function' && !Object.hasOwn(implementation, key))
      .map(([key]) => key);
    if (missing.length > 0) {
      throw new Error(`Postgres implementation of ${name} lacks: ${missing.join(', ')}`);
    }
    Object.assign(target, implementation);
  }
}
