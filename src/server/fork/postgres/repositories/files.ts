import {
  filesRepo,
  mapRowToFile,
  type FileRow,
} from '../../../database/repositories/files.repo.js';
import { generateFileId } from '../../../utils/id.js';
import { pg } from '../client.js';
import { syncQuery } from '../sync-query.js';

export const pgFilesRepo: typeof filesRepo = {
  async create(data) {
    const id = generateFileId();
    const now = new Date().toISOString();
    await pg.run(
      `INSERT INTO files (id, report_id, type, filename, path, mime_type, size_bytes, width, height, captured_at, duration_ms, recording_quality, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      data.reportId,
      data.type,
      data.filename,
      data.path,
      data.mimeType,
      data.sizeBytes,
      data.width ?? null,
      data.height ?? null,
      data.capturedAt ?? null,
      data.durationMs ?? null,
      data.recordingQuality ?? null,
      now
    );
    const file = await this.findById(id);
    if (!file) throw new Error('Failed to create file record');
    return file;
  },

  async findById(id) {
    const row = await pg.get<FileRow>('SELECT * FROM files WHERE id = ?', id);
    return row ? mapRowToFile(row) : null;
  },

  async findByReportId(reportId) {
    const rows = await pg.all<FileRow>(
      'SELECT * FROM files WHERE report_id = ? ORDER BY created_at ASC',
      reportId
    );
    return rows.map(mapRowToFile);
  },

  async findByReportIdAndType(reportId, type) {
    const rows = await pg.all<FileRow>(
      'SELECT * FROM files WHERE report_id = ? AND type = ? ORDER BY created_at ASC',
      reportId,
      type
    );
    return rows.map(mapRowToFile);
  },

  async delete(id) {
    return (await pg.run('DELETE FROM files WHERE id = ?', id)).changes > 0;
  },

  async deleteByReportId(reportId) {
    return (await pg.run('DELETE FROM files WHERE report_id = ?', reportId)).changes;
  },

  async getTotalSize() {
    const row = await pg.get<{ total: string | null }>(
      'SELECT SUM(size_bytes) AS total FROM files'
    );
    return Number(row?.total ?? 0);
  },

  async getSizeByReportId(reportId) {
    const row = await pg.get<{ total: string | null }>(
      'SELECT SUM(size_bytes) AS total FROM files WHERE report_id = ?',
      reportId
    );
    return Number(row?.total ?? 0);
  },

  // Synchronous by contract: the video quota checks and reserves without yielding
  getVideoSizeByProjectSince(projectId, since) {
    const [row] = syncQuery<{ total: string | number | null }>(
      `SELECT SUM(files.size_bytes) AS total
       FROM files
       JOIN reports ON reports.id = files.report_id
       WHERE reports.project_id = ? AND files.type = 'video' AND files.created_at >= ?`,
      projectId,
      since
    );
    return Number(row?.total ?? 0);
  },

  async findAll() {
    const rows = await pg.all<FileRow>('SELECT * FROM files ORDER BY created_at DESC');
    return rows.map(mapRowToFile);
  },

  async updatePath(id, newPath) {
    return (await pg.run('UPDATE files SET path = ? WHERE id = ?', newPath, id)).changes > 0;
  },

  async countByStorageType() {
    const counts = await pg.get<{ s3: number; total: number }>(
      `SELECT
         COALESCE(SUM(CASE WHEN path ILIKE 's3://%' OR path ILIKE 'https://%' OR path ILIKE 'http://%' THEN 1 ELSE 0 END), 0)::int AS s3,
         COUNT(*)::int AS total
       FROM files`
    );
    const s3 = counts?.s3 ?? 0;
    return { local: (counts?.total ?? 0) - s3, s3 };
  },
};
