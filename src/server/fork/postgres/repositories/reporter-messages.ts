import { randomUUID } from 'crypto';
import {
  reporterMessagesRepo,
  mapRowToMessage,
  type ReporterMessageRow,
} from '../../../database/repositories/reporter-messages.repo.js';
import { pg } from '../client.js';

const SELECT_WITH_USER = `SELECT rm.*, u.name as user_name
  FROM reporter_messages rm
  JOIN users u ON u.id = rm.user_id`;

export const pgReporterMessagesRepo: typeof reporterMessagesRepo = {
  async create(reportId, userId, message) {
    const id = randomUUID();
    const now = new Date().toISOString();
    await pg.run(
      `INSERT INTO reporter_messages (id, report_id, user_id, message, sent_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      reportId,
      userId,
      message,
      now,
      now
    );
    const row = await pg.get<ReporterMessageRow>(`${SELECT_WITH_USER} WHERE rm.id = ?`, id);
    return mapRowToMessage(row!);
  },

  async findByReportId(reportId) {
    const rows = await pg.all<ReporterMessageRow>(
      `${SELECT_WITH_USER} WHERE rm.report_id = ? ORDER BY rm.created_at ASC`,
      reportId
    );
    return rows.map(mapRowToMessage);
  },

  async findLatestByReportId(reportId) {
    const row = await pg.get<ReporterMessageRow>(
      `${SELECT_WITH_USER} WHERE rm.report_id = ? ORDER BY rm.created_at DESC LIMIT 1`,
      reportId
    );
    return row ? mapRowToMessage(row) : null;
  },
};
