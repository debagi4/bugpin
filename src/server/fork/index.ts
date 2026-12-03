/**
 * Fork plugins: Postgres (fork/postgres), S3 media storage (fork/s3) and OIDC sign-in
 * (fork/oidc). Each is enabled by its environment variables (see fork/config.ts) and is
 * wired into upstream code through a handful of marked one-line hooks — see docs/fork.md.
 */
import type { Hono } from 'hono';
import { forkConfig } from './config.js';
import { initS3Storage } from './s3/index.js';
import { createOidcRoutes } from './oidc/routes.js';

/** Called once the database is ready and EE hooks are set up */
export async function initForkPlugins(): Promise<void> {
  await initS3Storage(forkConfig.s3);
}

/** API routes added by fork plugins, keyed by mount path under /api */
export function getForkRoutes(): [string, Hono][] {
  return forkConfig.oidc ? [['/auth/oidc', createOidcRoutes(forkConfig.oidc)]] : [];
}
