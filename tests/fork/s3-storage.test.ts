/**
 * S3 media storage against a real S3-compatible server (see docs/fork.md for the container).
 * Skipped unless TEST_S3_ENDPOINT is set. The bucket must exist or be auto-created by the
 * server (SeaweedFS does); TEST_S3_BUCKET overrides the default name.
 */
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { S3Client } from 'bun';
import * as fs from 'fs';
import * as path from 'path';
import { tmpdir } from 'os';
import { config } from '../../src/server/config';
import {
  initDatabase,
  initSchema,
  runMigrations,
  closeDatabase,
} from '../../src/server/database/database';
import { settingsRepo } from '../../src/server/database/repositories/settings.repo';
import { createS3StorageProvider, initS3Storage } from '../../src/server/fork/s3';
import { resetEEHooks, getEEHooks } from '../../src/server/utils/ee-hooks';
import {
  saveFile,
  readStoredFile,
  deleteFile,
  saveAvatar,
  deleteAvatar,
  deleteAllAvatars,
} from '../../src/server/storage/files';
import { getAvatarStore } from '../../src/server/fork/avatar-store';

const endpoint = process.env.TEST_S3_ENDPOINT;
const s3 = {
  bucket: process.env.TEST_S3_BUCKET ?? 'bugpin-test',
  endpoint,
  region: 'us-east-1',
  accessKeyId: process.env.TEST_S3_ACCESS_KEY_ID ?? 'bugpin',
  secretAccessKey: process.env.TEST_S3_SECRET_ACCESS_KEY ?? 'bugpin-secret',
  virtualHostedStyle: false,
};

const png = Buffer.from(
  '89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000A49444154789C6360000000020001E221BC330000000049454E44AE426082',
  'hex'
);

const originalConfig = { ...config };
let tempDir = '';

describe.skipIf(!endpoint)('S3 media storage', () => {
  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(tmpdir(), 'bugpin-s3-'));
    Object.assign(config, {
      dataDir: tempDir,
      dbPath: path.join(tempDir, 'bugpin.db'),
      uploadsDir: path.join(tempDir, 'uploads'),
      screenshotsDir: path.join(tempDir, 'uploads', 'screenshots'),
      attachmentsDir: path.join(tempDir, 'uploads', 'attachments'),
      brandingDir: path.join(tempDir, 'uploads', 'branding'),
      avatarsDir: path.join(tempDir, 'uploads', 'avatars'),
    });
    await initDatabase();
    await initSchema();
    await runMigrations();
    // Writing creates the bucket on SeaweedFS/MinIO test servers
    await new S3Client(s3).write('.bugpin-test-bucket', '');
  });

  afterAll(() => {
    resetEEHooks();
    closeDatabase();
    fs.rmSync(tempDir, { recursive: true, force: true });
    Object.assign(config, originalConfig);
  });

  it('uploads, reads, reads ranges and deletes objects', async () => {
    const provider = createS3StorageProvider(s3);
    expect((await provider.testConnection()).success).toBe(true);

    const uploaded = await provider.upload({
      key: 'screenshot/rpt_1/a.png',
      body: png,
      contentType: 'image/png',
    });
    if (!uploaded.success) throw new Error(uploaded.error);
    const stored = `s3://${uploaded.value.bucket}/${uploaded.value.key}`;

    const read = await provider.read(stored);
    expect(read.success && Buffer.from(read.value).equals(png)).toBe(true);
    const range = await provider.readRange!(stored, 1, 3);
    expect(range.success && Buffer.from(range.value).toString('latin1')).toBe('PNG');
    expect(await provider.exists(stored)).toEqual({ success: true, value: true });

    expect((await provider.delete(stored)).success).toBe(true);
    expect(await provider.exists(stored)).toEqual({ success: true, value: false });
  });

  it('refuses objects from another bucket', async () => {
    const result = await createS3StorageProvider(s3).read('s3://someone-else/key.png');
    expect(result).toMatchObject({ success: false, code: 'S3_WRONG_BUCKET' });
  });

  it('fails the connection test with wrong credentials', async () => {
    const result = await createS3StorageProvider({
      ...s3,
      secretAccessKey: 'wrong',
    }).testConnection();
    expect(result.success).toBe(false);
  });

  it('fails the connection test for a missing bucket', async () => {
    const result = await createS3StorageProvider({
      ...s3,
      bucket: `bugpin-missing-${Date.now()}`,
    }).testConnection();
    expect(result.success).toBe(false);
  });

  it('stores report media through upstream saveFile() once enabled', async () => {
    await initS3Storage(s3);
    expect((await settingsRepo.getAll()).s3Enabled).toBe(true);
    expect(getEEHooks().getStorageProvider()).not.toBeNull();

    const saved = await saveFile({
      reportId: 'rpt_e2e',
      type: 'screenshot',
      mimeType: 'image/png',
      filename: 'shot.png',
      data: png,
    });
    expect(saved.path).toStartWith(`s3://${s3.bucket}/screenshot/rpt_e2e/`);
    expect(fs.existsSync(path.join(config.screenshotsDir, 'rpt_e2e'))).toBe(false);
    expect((await readStoredFile(saved.path))?.equals(png)).toBe(true);
    expect(await deleteFile(saved.path)).toBe(true);
    expect(await readStoredFile(saved.path)).toBeNull();
  });

  it('keeps avatars in S3, removing the previous one on re-upload', async () => {
    const userId = `usr_avatar_${Date.now()}`;
    // Same sequence as the upload route: deleteAllAvatars() then saveAvatar()
    const first = await saveAvatar({ userId, filename: 'a.png', mimeType: 'image/png', data: png });
    deleteAllAvatars(userId);
    const second = await saveAvatar({
      userId,
      filename: 'b.png',
      mimeType: 'image/png',
      data: png,
    });
    expect(second.path).toStartWith(`s3://${s3.bucket}/avatars/${userId}/`);
    expect(fs.existsSync(path.join(config.avatarsDir, userId))).toBe(false);

    const store = getAvatarStore()!;
    const served = await store.serve(userId, second.filename);
    expect(served.headers.get('Content-Type')).toBe('image/png');
    expect(Buffer.from(await served.arrayBuffer()).equals(png)).toBe(true);
    expect((await store.serve(userId, first.filename)).status).toBe(404);
    expect((await store.serve(userId, '../x.png')).status).toBe(404);

    deleteAllAvatars(userId);
    const third = await saveAvatar({ userId, filename: 'c.png', mimeType: 'image/png', data: png }); // waits
    expect((await store.serve(userId, second.filename)).status).toBe(404);

    expect(deleteAvatar(userId, '../x.png')).toBe(false);
    expect(deleteAvatar(userId, third.filename)).toBe(true);
    await saveAvatar({ userId, filename: 'd.png', mimeType: 'image/png', data: png }); // waits
    expect((await store.serve(userId, third.filename)).status).toBe(404);
  });

  it('switches s3Enabled off when S3 is no longer configured', async () => {
    resetEEHooks();
    await initS3Storage(null);
    expect((await settingsRepo.getAll()).s3Enabled).toBe(false);
    expect(getAvatarStore()).toBeNull();
  });
});
