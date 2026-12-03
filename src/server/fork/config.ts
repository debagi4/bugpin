import { z } from 'zod';

/**
 * Configuration of the fork plugins, read from the environment once.
 *
 *   DATABASE_URL            postgres://user:pass@host:5432/db — use Postgres instead of SQLite
 *   SECRET_KEY              instance secret instead of DATA_DIR/.secret (required with
 *                           DATABASE_URL + S3_BUCKET, when nothing is kept on disk)
 *   S3_BUCKET               store report media in S3 (plus S3_ENDPOINT, S3_REGION,
 *                           S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_VIRTUAL_HOSTED_STYLE)
 *   OIDC_ISSUER             enable "Sign in with SSO" (plus OIDC_CLIENT_ID, OIDC_CLIENT_SECRET,
 *                           OIDC_REDIRECT_URI, OIDC_SCOPES, OIDC_BUTTON_LABEL,
 *                           OIDC_REQUIRE_VERIFIED_EMAIL, OIDC_ONLY, OIDC_ROLES_CLAIM)
 */

const optional = z
  .string()
  .optional()
  .transform((value) => (value?.trim() ? value.trim() : undefined));

const flag = (fallback: boolean) =>
  optional.transform((value) => (value === undefined ? fallback : /^(1|true|yes)$/i.test(value)));

const schema = z
  .object({
    DATABASE_URL: optional.refine(
      (value) => value === undefined || /^postgres(ql)?:\/\//.test(value),
      'DATABASE_URL must be a postgres:// URL'
    ),

    S3_BUCKET: optional,
    S3_ENDPOINT: optional,
    S3_REGION: optional,
    S3_ACCESS_KEY_ID: optional,
    S3_SECRET_ACCESS_KEY: optional,
    // Path-style URLs by default (works with AWS, MinIO and most S3-compatible services)
    S3_VIRTUAL_HOSTED_STYLE: flag(false),

    OIDC_ISSUER: optional.pipe(z.string().url().optional()),
    OIDC_CLIENT_ID: optional,
    OIDC_CLIENT_SECRET: optional,
    OIDC_REDIRECT_URI: optional.pipe(z.string().url().optional()),
    OIDC_SCOPES: optional.transform((value) => value ?? 'openid email profile'),
    OIDC_BUTTON_LABEL: optional.transform((value) => value ?? 'Sign in with SSO'),
    // Accounts are matched by email, so only an address the provider vouches for may sign in.
    // Turn off only for providers that never send email_verified and own every address.
    OIDC_REQUIRE_VERIFIED_EMAIL: flag(true),
    // Disable password and passkey sign-in for everyone except ADMIN_EMAIL (break-glass)
    OIDC_ONLY: flag(false),
    // Dotted path to the user's roles in the token, e.g. resource_access.bugpin.roles for
    // Keycloak client roles. When set, users with an admin/editor/viewer role there are
    // created on first sign-in and get that role on every sign-in; others are refused.
    OIDC_ROLES_CLAIM: optional,

    // Read by upstream config.ts; checked here only for the stateless mode below
    SECRET_KEY: optional,
    NODE_ENV: optional,
  })
  .superRefine((env, ctx) => {
    if (env.OIDC_ISSUER && !env.OIDC_CLIENT_ID) {
      ctx.addIssue({ code: 'custom', message: 'OIDC_CLIENT_ID is required with OIDC_ISSUER' });
    }
    // With Postgres and S3 nothing is written to DATA_DIR, so the key that encrypts stored
    // secrets (2FA seeds, integration tokens) cannot live in DATA_DIR/.secret either
    const keyFromFile = env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test';
    if (env.DATABASE_URL && env.S3_BUCKET && keyFromFile && !env.SECRET_KEY) {
      ctx.addIssue({
        code: 'custom',
        message:
          'SECRET_KEY is required with DATABASE_URL and S3_BUCKET (when migrating, use the contents of DATA_DIR/.secret)',
      });
    }
    if (env.OIDC_ONLY && !env.OIDC_ISSUER) {
      ctx.addIssue({ code: 'custom', message: 'OIDC_ONLY requires OIDC_ISSUER' });
    }
  });

function load() {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(
      (issue) => `  - ${issue.path.join('.')} ${issue.message}`
    );
    throw new Error(`Invalid fork configuration:\n${issues.join('\n')}`);
  }
  const env = parsed.data;
  return {
    databaseUrl: env.DATABASE_URL,
    s3: env.S3_BUCKET
      ? {
          bucket: env.S3_BUCKET,
          endpoint: env.S3_ENDPOINT,
          region: env.S3_REGION,
          accessKeyId: env.S3_ACCESS_KEY_ID,
          secretAccessKey: env.S3_SECRET_ACCESS_KEY,
          virtualHostedStyle: env.S3_VIRTUAL_HOSTED_STYLE,
        }
      : null,
    oidc: env.OIDC_ISSUER
      ? {
          issuer: env.OIDC_ISSUER,
          clientId: env.OIDC_CLIENT_ID!,
          clientSecret: env.OIDC_CLIENT_SECRET,
          redirectUri: env.OIDC_REDIRECT_URI,
          scopes: env.OIDC_SCOPES,
          buttonLabel: env.OIDC_BUTTON_LABEL,
          requireVerifiedEmail: env.OIDC_REQUIRE_VERIFIED_EMAIL,
          only: env.OIDC_ONLY,
          rolesClaim: env.OIDC_ROLES_CLAIM,
        }
      : null,
  };
}

export type ForkConfig = ReturnType<typeof load>;

export const forkConfig: ForkConfig = load();
