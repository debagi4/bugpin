import {
  widgetVersionObservationsRepo,
  type ObservationRow,
} from '../../../database/repositories/widget-version-observations.repo.js';
import { pg } from '../client.js';

export const pgWidgetVersionObservationsRepo: typeof widgetVersionObservationsRepo = {
  async upsert(observation, staleBefore, maxPerProject) {
    await pg.transaction(async () => {
      await pg.run('DELETE FROM widget_version_observations WHERE last_seen_at < ?', staleBefore);
      await pg.run(
        `INSERT INTO widget_version_observations
           (project_id, deployment_key, version, last_seen_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(project_id, deployment_key) DO UPDATE SET
           version = excluded.version,
           last_seen_at = excluded.last_seen_at`,
        observation.projectId,
        observation.deploymentKey,
        observation.version,
        observation.lastSeenAt
      );
      await pg.run(
        `DELETE FROM widget_version_observations
         WHERE project_id = ?
           AND deployment_key NOT IN (
             SELECT deployment_key
             FROM widget_version_observations
             WHERE project_id = ?
             ORDER BY last_seen_at DESC, deployment_key DESC
             LIMIT ?
           )`,
        observation.projectId,
        observation.projectId,
        maxPerProject
      );
    });
  },

  async listRecent(staleBefore) {
    return pg.transaction(async () => {
      await pg.run('DELETE FROM widget_version_observations WHERE last_seen_at < ?', staleBefore);
      // COLLATE "C" matches SQLite's binary text ordering
      const rows = await pg.all<ObservationRow>(
        `SELECT
           observations.project_id,
           projects.name AS project_name,
           observations.deployment_key,
           observations.version,
           observations.last_seen_at
         FROM widget_version_observations AS observations
         JOIN projects ON projects.id = observations.project_id
         WHERE observations.last_seen_at >= ?
           AND projects.is_active = 1
           AND projects.deleted_at IS NULL
         ORDER BY projects.name COLLATE "C" ASC, projects.id COLLATE "C" ASC,
                  observations.deployment_key COLLATE "C" ASC`,
        staleBefore
      );
      return rows.map((row) => ({
        projectId: row.project_id,
        projectName: row.project_name,
        deploymentKey: row.deployment_key,
        version: row.version,
        lastSeenAt: row.last_seen_at,
      }));
    });
  },
};
