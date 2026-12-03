import {
  reportsRepo,
  mapRowToReport,
  type ReportRow,
} from '../../../database/repositories/reports.repo.js';
import { generateReportId } from '../../../utils/id.js';
import { UNASSIGNED_FILTER } from '@shared/types';
import type { ReportStatus, ReportPriority } from '@shared/types';
import { pg } from '../client.js';
import { syncQuery } from '../sync-query.js';

const SELECT_WITH_ASSIGNEE = `SELECT reports.*,
         users.id as assignee_id,
         users.name as assignee_name,
         users.email as assignee_email,
         users.avatar_url as assignee_avatar_url
  FROM reports
  LEFT JOIN users ON users.id = reports.assigned_to`;

export const pgReportsRepo: typeof reportsRepo = {
  async create(data) {
    const id = generateReportId();
    const now = new Date().toISOString();
    await pg.run(
      `INSERT INTO reports (
        id, project_id, source, title, description, status, priority,
        annotations, metadata, reporter_email, reporter_name, reporter_locale, assigned_to,
        submission_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      data.projectId,
      data.source ?? 'widget',
      data.title,
      data.description ?? null,
      'open',
      data.priority ?? 'medium',
      data.annotations ? JSON.stringify(data.annotations) : null,
      JSON.stringify(data.metadata),
      data.reporterEmail ?? null,
      data.reporterName ?? null,
      data.reporterLocale ?? 'en',
      data.assignedTo ?? null,
      data.submissionId ?? null,
      now,
      now
    );
    const report = await this.findById(id);
    if (!report) throw new Error('Failed to create report');
    return report;
  },

  // Synchronous by contract (answers widget retries without yielding)
  findIdBySubmission(projectId, submissionId) {
    const [row] = syncQuery<{ id: string }>(
      'SELECT id FROM reports WHERE project_id = ? AND submission_id = ?',
      projectId,
      submissionId
    );
    return row?.id ?? null;
  },

  async findById(id) {
    const row = await pg.get<ReportRow>(`${SELECT_WITH_ASSIGNEE} WHERE reports.id = ?`, id);
    return row ? mapRowToReport(row) : null;
  },

  async find(filter) {
    const params: (string | number)[] = [];
    const conditions: string[] = [];

    if (filter.projectId) {
      conditions.push('reports.project_id = ?');
      params.push(filter.projectId);
    }
    if (filter.source) {
      conditions.push('reports.source = ?');
      params.push(filter.source);
    }
    if (filter.status && filter.status.length > 0) {
      conditions.push(`reports.status IN (${filter.status.map(() => '?').join(', ')})`);
      params.push(...filter.status);
    }
    if (filter.priority && filter.priority.length > 0) {
      conditions.push(`reports.priority IN (${filter.priority.map(() => '?').join(', ')})`);
      params.push(...filter.priority);
    }
    if (filter.assignedTo === UNASSIGNED_FILTER) {
      conditions.push('reports.assigned_to IS NULL');
    } else if (filter.assignedTo) {
      conditions.push('reports.assigned_to = ?');
      params.push(filter.assignedTo);
    }
    if (filter.createdAfter) {
      conditions.push('reports.created_at >= ?');
      params.push(filter.createdAfter);
    }
    if (filter.createdBefore) {
      conditions.push('reports.created_at <= ?');
      params.push(filter.createdBefore);
    }
    // Replaces the SQLite FTS5 join; served by idx_reports_search
    if (filter.search) {
      conditions.push(
        "to_tsvector('simple', reports.title || ' ' || COALESCE(reports.description, '')) @@ websearch_to_tsquery('simple', ?)"
      );
      params.push(filter.search);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRow = await pg.get<{ count: number }>(
      `SELECT COUNT(*)::int as count FROM reports ${whereClause}`,
      ...params
    );
    const total = countRow?.count ?? 0;

    const sortBy = filter.sortBy || 'created_at';
    const sortOrder = filter.sortOrder === 'asc' ? 'ASC' : 'DESC';
    const validSortColumns = ['created_at', 'updated_at', 'title', 'status', 'priority'];
    const orderBy = validSortColumns.includes(sortBy) ? sortBy : 'created_at';

    const page = Math.max(1, filter.page ?? 1);
    const limit = Math.min(100, Math.max(1, filter.limit ?? 20));
    const offset = (page - 1) * limit;

    // COLLATE "C" keeps SQLite's byte-wise text ordering
    const rows = await pg.all<ReportRow & { project_name: string }>(
      `SELECT reports.*,
              projects.name as project_name,
              users.id as assignee_id,
              users.name as assignee_name,
              users.email as assignee_email,
              users.avatar_url as assignee_avatar_url
       FROM reports
       LEFT JOIN projects ON reports.project_id = projects.id
       LEFT JOIN users ON users.id = reports.assigned_to
       ${whereClause}
       ORDER BY reports.${orderBy} COLLATE "C" ${sortOrder}
       LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset
    );

    return { data: rows.map(mapRowToReport), total };
  },

  async update(id, updates) {
    const now = new Date().toISOString();
    const sets: string[] = ['updated_at = ?'];
    const params: (string | null)[] = [now];

    if (updates.title !== undefined) {
      sets.push('title = ?');
      params.push(updates.title);
    }
    if (updates.description !== undefined) {
      sets.push('description = ?');
      params.push(updates.description ?? null);
    }
    if (updates.status !== undefined) {
      sets.push('status = ?');
      params.push(updates.status);
      // Preserve timestamps and the resolver when the status has not changed.
      if (updates.status === 'resolved') {
        sets.push("resolved_at = CASE WHEN status = 'resolved' THEN resolved_at ELSE ? END");
        params.push(now);
        if (updates.resolvedBy) {
          sets.push("resolved_by = CASE WHEN status = 'resolved' THEN resolved_by ELSE ? END");
          params.push(updates.resolvedBy);
        }
      } else if (updates.status === 'closed') {
        sets.push("closed_at = CASE WHEN status = 'closed' THEN closed_at ELSE ? END");
        params.push(now);
      } else if (updates.status === 'open' || updates.status === 'in_progress') {
        sets.push('resolved_at = NULL, resolved_by = NULL, closed_at = NULL');
      }
    }
    if (updates.priority !== undefined) {
      sets.push('priority = ?');
      params.push(updates.priority);
    }
    if (Object.prototype.hasOwnProperty.call(updates, 'assignedTo')) {
      sets.push('assigned_to = ?');
      params.push((updates as { assignedTo?: string | null }).assignedTo ?? null);
    }
    if (updates.annotations !== undefined) {
      sets.push('annotations = ?');
      params.push(updates.annotations ? JSON.stringify(updates.annotations) : null);
    }
    if (updates.forwardedTo !== undefined) {
      sets.push('forwarded_to = ?');
      params.push(updates.forwardedTo ? JSON.stringify(updates.forwardedTo) : null);
    }

    await pg.run(`UPDATE reports SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
    return this.findById(id);
  },

  async delete(id) {
    return (await pg.run('DELETE FROM reports WHERE id = ?', id)).changes > 0;
  },

  async bulkUpdate(ids, updates) {
    let count = 0;
    for (const id of ids) {
      if (await this.update(id, updates)) count++;
    }
    return count;
  },

  async countByProject(projectId) {
    const row = await pg.get<{ count: number }>(
      'SELECT COUNT(*)::int as count FROM reports WHERE project_id = ?',
      projectId
    );
    return row?.count ?? 0;
  },

  async getStats(projectId) {
    const whereClause = projectId ? 'WHERE project_id = ?' : '';
    const params = projectId ? [projectId] : [];

    const total =
      (
        await pg.get<{ count: number }>(
          `SELECT COUNT(*)::int as count FROM reports ${whereClause}`,
          ...params
        )
      )?.count ?? 0;
    const statusRows = await pg.all<{ status: ReportStatus; count: number }>(
      `SELECT status, COUNT(*)::int as count FROM reports ${whereClause} GROUP BY status`,
      ...params
    );
    const priorityRows = await pg.all<{ priority: ReportPriority; count: number }>(
      `SELECT priority, COUNT(*)::int as count FROM reports ${whereClause} GROUP BY priority`,
      ...params
    );

    const byStatus: Record<ReportStatus, number> = {
      open: 0,
      in_progress: 0,
      resolved: 0,
      closed: 0,
    };
    for (const row of statusRows) byStatus[row.status] = row.count;

    const byPriority: Record<ReportPriority, number> = {
      lowest: 0,
      low: 0,
      medium: 0,
      high: 0,
      highest: 0,
    };
    for (const row of priorityRows) byPriority[row.priority] = row.count;

    return { total, byStatus, byPriority };
  },

  async findIdsOlderThan(days) {
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - days);
    const rows = await pg.all<{ id: string }>(
      'SELECT id FROM reports WHERE created_at < ?',
      cutoffDate.toISOString()
    );
    return rows.map((row) => row.id);
  },

  async updateGitHubSyncStatus(id, data) {
    const now = new Date().toISOString();
    await pg.run(
      `UPDATE reports SET
        github_sync_status = ?,
        github_sync_error = ?,
        github_issue_number = COALESCE(?::int, github_issue_number),
        github_issue_url = COALESCE(?::text, github_issue_url),
        github_synced_at = CASE WHEN ?::text = 'synced' THEN ? ELSE github_synced_at END,
        updated_at = ?
      WHERE id = ?`,
      data.status,
      data.error ?? null,
      data.issueNumber ?? null,
      data.issueUrl ?? null,
      data.status,
      now,
      now,
      id
    );
    return this.findById(id);
  },

  async findByGitHubSyncStatus(status, projectId) {
    let query = 'SELECT * FROM reports WHERE github_sync_status = ?';
    const params: string[] = [status];
    if (projectId) {
      query += ' AND project_id = ?';
      params.push(projectId);
    }
    const rows = await pg.all<ReportRow>(query, ...params);
    return rows.map(mapRowToReport);
  },

  async findUnsyncedByProject(projectId) {
    const rows = await pg.all<ReportRow>(
      'SELECT * FROM reports WHERE project_id = ? AND github_sync_status IS NULL',
      projectId
    );
    return rows.map(mapRowToReport);
  },

  async findSyncedByProject(projectId) {
    const rows = await pg.all<ReportRow>(
      'SELECT * FROM reports WHERE project_id = ? AND github_issue_number IS NOT NULL ORDER BY created_at DESC',
      projectId
    );
    return rows.map(mapRowToReport);
  },

  async findByGitHubIssueNumber(projectId, issueNumber) {
    const row = await pg.get<ReportRow>(
      'SELECT * FROM reports WHERE project_id = ? AND github_issue_number = ?',
      projectId,
      issueNumber
    );
    return row ? mapRowToReport(row) : null;
  },

  async markPendingSync(id) {
    await pg.run(
      'UPDATE reports SET github_sync_status = ?, updated_at = ? WHERE id = ?',
      'pending',
      new Date().toISOString(),
      id
    );
  },

  // Synchronous by contract. All-or-nothing like the SQLite transaction: the rows are
  // locked first and nothing changes unless every distinct id still exists.
  markPendingSyncBatch(ids) {
    if (ids.length === 0) return;
    const rows = syncQuery<{ id: string }>(
      `UPDATE reports SET github_sync_status = 'pending', updated_at = ?
       WHERE id = ANY(?::text[])
         AND (SELECT COUNT(*) FROM (SELECT 1 FROM reports WHERE id = ANY(?::text[]) FOR UPDATE) locked)
             = (SELECT COUNT(DISTINCT x) FROM unnest(?::text[]) AS x)
       RETURNING id`,
      new Date().toISOString(),
      ids,
      ids,
      ids
    );
    if (rows.length === 0) throw new Error('Report no longer exists');
  },

  async clearGitHubSyncStatus(id) {
    await pg.run(
      `UPDATE reports SET
        github_sync_status = NULL,
        github_sync_error = NULL,
        github_issue_number = NULL,
        github_issue_url = NULL,
        github_synced_at = NULL,
        updated_at = ?
      WHERE id = ?`,
      new Date().toISOString(),
      id
    );
  },
};
