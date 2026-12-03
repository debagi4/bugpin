import { randomUUID } from 'crypto';
import {
  reportHistoryRepo,
  mapRowToEntry,
  type ReportHistoryRow,
} from '../../../database/repositories/report-history.repo.js';
import { pg } from '../client.js';

export const pgReportHistoryRepo: typeof reportHistoryRepo = {
  async create(data) {
    const id = randomUUID();
    const now = new Date().toISOString();
    await pg.run(
      `INSERT INTO report_history (id, report_id, user_id, action, old_value, new_value, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      data.reportId,
      data.userId ?? null,
      data.action,
      data.oldValue ?? null,
      data.newValue ?? null,
      now
    );
    const row = await pg.get<ReportHistoryRow>(
      `SELECT rh.*, u.name as user_name
       FROM report_history rh
       LEFT JOIN users u ON u.id = rh.user_id
       WHERE rh.id = ?`,
      id
    );
    return mapRowToEntry(row!);
  },

  async findByReportId(reportId) {
    const rows = await pg.all<ReportHistoryRow>(
      `SELECT rh.*, u.name as user_name
       FROM report_history rh
       LEFT JOIN users u ON u.id = rh.user_id
       WHERE rh.report_id = ?
       ORDER BY rh.created_at ASC`,
      reportId
    );
    return rows.map(mapRowToEntry);
  },

  async findUserNameById(userId) {
    const row = await pg.get<{ name: string }>('SELECT name FROM users WHERE id = ?', userId);
    return row?.name;
  },
};
