/**
 * Fork seam: lets the S3 plugin take over avatar storage from storage/files.ts and the
 * avatar route in routes/api/users.ts. Type-only imports keep it free of import cycles.
 */
import type { SaveAvatarOptions, SavedFile } from '../storage/files.js';

export interface AvatarStore {
  save(options: SaveAvatarOptions): Promise<SavedFile>;
  /**
   * Synchronous like upstream deleteAvatar()/deleteAllAvatars(): the removal runs in the
   * background and a later save() waits for it. delete() returns false only for a filename
   * that cannot be an avatar, since whether the object exists is not known synchronously.
   */
  delete(userId: string, filename: string): boolean;
  deleteAll(userId: string): number;
  serve(userId: string, filename: string): Promise<Response>;
}

let store: AvatarStore | null = null;

export function registerAvatarStore(avatarStore: AvatarStore | null): void {
  store = avatarStore;
}

export function getAvatarStore(): AvatarStore | null {
  return store;
}
