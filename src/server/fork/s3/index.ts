import { S3Client } from 'bun';
import type { Readable } from 'node:stream';
import type { StorageProvider } from '../../types/ee-plugin.js';
import { getEEHooks, registerEEHooks } from '../../utils/ee-hooks.js';
import { settingsRepo } from '../../database/repositories/settings.repo.js';
import { settingsCacheService } from '../../services/settings-cache.service.js';
import { Result } from '../../utils/result.js';
import { logger } from '../../utils/logger.js';
import type { ForkConfig } from '../config.js';
import { registerAvatarStore } from '../avatar-store.js';
import { createS3AvatarStore } from './avatars.js';

type S3Config = NonNullable<ForkConfig['s3']>;

/**
 * Report media (screenshots, videos, attachments) and user avatars in S3 or any
 * S3-compatible store.
 *
 * Upstream storage/files.ts already routes media through the StorageProvider hook and
 * stores objects as `s3://<bucket>/<key>`; this plugin supplies the provider. Files saved
 * locally before S3 was enabled keep their local paths and are still served from disk.
 */
function createClient(config: S3Config): S3Client {
  return new S3Client({
    bucket: config.bucket,
    endpoint: config.endpoint,
    region: config.region,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    virtualHostedStyle: config.virtualHostedStyle,
  });
}

export function createS3StorageProvider(
  config: S3Config,
  client: S3Client = createClient(config)
): StorageProvider {
  /** Accepts `s3://bucket/key` as stored in the database, or a bare key */
  function keyOf(pathOrKey: string): Result<string> {
    if (!pathOrKey.startsWith('s3://')) return Result.ok(pathOrKey);
    const rest = pathOrKey.slice('s3://'.length);
    const slash = rest.indexOf('/');
    const bucket = slash === -1 ? rest : rest.slice(0, slash);
    if (bucket !== config.bucket || slash === -1) {
      return Result.fail(
        `Object ${pathOrKey} is not in bucket ${config.bucket}`,
        'S3_WRONG_BUCKET'
      );
    }
    return Result.ok(rest.slice(slash + 1));
  }

  async function attempt<T>(action: string, fn: () => Promise<T>): Promise<Result<T>> {
    try {
      return Result.ok(await fn());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return Result.fail(`S3 ${action} failed: ${message}`, 'S3_ERROR');
    }
  }

  return {
    acceptsUploads: () => true,

    async read(path) {
      const key = keyOf(path);
      if (!key.success) return key;
      return attempt(
        'read',
        async () => new Uint8Array(await client.file(key.value).arrayBuffer())
      );
    },

    async readRange(path, start, end) {
      const key = keyOf(path);
      if (!key.success) return key;
      return attempt(
        'read',
        async () =>
          new Uint8Array(
            await client
              .file(key.value)
              .slice(start, end + 1)
              .arrayBuffer()
          )
      );
    },

    async upload({ key, body, contentType }) {
      return attempt('upload', async () => {
        const data =
          body instanceof Uint8Array
            ? body
            : body instanceof ReadableStream
              ? await new Response(body).bytes()
              : Buffer.concat(await Array.fromAsync(body as Readable));
        await client.write(key, data, { type: contentType });
        return { key, bucket: config.bucket, url: `s3://${config.bucket}/${key}` };
      });
    },

    async delete(path) {
      const key = keyOf(path);
      if (!key.success) return key;
      return attempt('delete', () => client.delete(key.value));
    },

    async exists(path) {
      const key = keyOf(path);
      if (!key.success) return key;
      return attempt('exists', () => client.exists(key.value));
    },

    async testConnection() {
      // Listing throws for bad credentials and for a missing bucket (HEAD of an object
      // answers 404 either way, so exists() cannot tell them apart)
      return attempt('connection test', async () => {
        await client.list({ maxKeys: 1 });
      });
    },

    async getStatus() {
      return Result.ok({
        enabled: true,
        configured: true,
        bucket: config.bucket,
        region: config.region,
        endpoint: config.endpoint,
      });
    },
  };
}

/** Registers the provider and keeps settings.s3Enabled in line with the environment */
export async function initS3Storage(config: S3Config | null): Promise<void> {
  if (config) {
    const client = createClient(config);
    const provider = createS3StorageProvider(config, client);
    const connection = await provider.testConnection();
    if (!connection.success) throw new Error(connection.error);
    registerEEHooks({ ...getEEHooks(), getStorageProvider: () => provider });
    registerAvatarStore(createS3AvatarStore(client, config.bucket));
    logger.info('S3 media storage enabled', { bucket: config.bucket, endpoint: config.endpoint });
  } else {
    registerAvatarStore(null);
  }

  // upstream saveFile() uploads to the provider only while s3Enabled is set
  const enabled = config !== null;
  if ((await settingsRepo.getAll()).s3Enabled !== enabled) {
    await settingsRepo.updateAll({ s3Enabled: enabled });
    settingsCacheService.invalidate();
  }
}
