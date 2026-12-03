import type { S3Client } from 'bun';
import type { AvatarStore } from '../avatar-store.js';
import { generateFileId } from '../../utils/id.js';
import { logger } from '../../utils/logger.js';

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};
const CONTENT_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};
const FILENAME = /^[A-Za-z0-9_-]+\.(png|jpg|gif|webp)$/;

const prefixOf = (userId: string) => `avatars/${userId}/`;

/** User avatars as `avatars/<userId>/<file>` in the media bucket */
export function createS3AvatarStore(client: S3Client, bucket: string): AvatarStore {
  // Upstream calls the synchronous deleteAllAvatars() right before saveAvatar(); the
  // removal runs in the background and save() waits for it, so the new avatar survives
  const removals = new Map<string, Promise<void>>();

  /** Runs a removal after earlier ones for the same user; save() awaits the chain */
  function enqueue(userId: string, remove: () => Promise<void>): void {
    const removal = (removals.get(userId) ?? Promise.resolve())
      .then(remove)
      .catch((error) => logger.error('Failed to delete avatar from S3', error, { userId }));
    removals.set(userId, removal);
    void removal.finally(() => {
      if (removals.get(userId) === removal) removals.delete(userId);
    });
  }

  async function removeAll(userId: string): Promise<void> {
    let startAfter: string | undefined;
    for (;;) {
      const page = await client.list({ prefix: prefixOf(userId), startAfter });
      const keys = (page.contents ?? []).map((object) => object.key);
      await Promise.all(keys.map((key) => client.delete(key)));
      if (!page.isTruncated || keys.length === 0) return;
      startAfter = keys[keys.length - 1];
    }
  }

  return {
    async save({ userId, mimeType, data }) {
      await removals.get(userId);
      const filename = `${generateFileId()}.${EXTENSIONS[mimeType] ?? 'bin'}`;
      const key = prefixOf(userId) + filename;
      const body = data instanceof Uint8Array ? data : new Uint8Array(data);
      await client.write(key, body, { type: mimeType });
      logger.info('Avatar saved', { userId, key, size: body.length });
      return {
        id: filename.split('.')[0],
        path: `s3://${bucket}/${key}`,
        filename,
        mimeType,
        sizeBytes: body.length,
      };
    },

    delete(userId, filename) {
      if (!FILENAME.test(filename)) return false;
      enqueue(userId, () => client.delete(prefixOf(userId) + filename));
      return true;
    },

    deleteAll(userId) {
      enqueue(userId, () => removeAll(userId));
      return 0; // not known synchronously
    },

    async serve(userId, filename) {
      const notFound = () =>
        Response.json(
          { success: false, error: 'NOT_FOUND', message: 'Avatar not found' },
          { status: 404 }
        );
      if (!FILENAME.test(filename)) return notFound();
      try {
        const bytes = await client.file(prefixOf(userId) + filename).arrayBuffer();
        return new Response(bytes, {
          headers: { 'Content-Type': CONTENT_TYPES[filename.split('.').pop()!] },
        });
      } catch (error) {
        if ((error as { code?: string }).code === 'NoSuchKey') return notFound();
        logger.error('Failed to read avatar from S3', error, { userId, filename });
        return Response.json(
          { success: false, error: 'READ_FAILED', message: 'Failed to read avatar' },
          { status: 500 }
        );
      }
    },
  };
}
