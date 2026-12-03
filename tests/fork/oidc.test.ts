/**
 * OIDC sign-in end to end: a fake identity provider signs real RS256 ID tokens and the
 * flow runs through openid-client (discovery, PKCE, state, nonce, ID token validation).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { tmpdir } from 'os';
import { config } from '../../src/server/config';
import {
  initDatabase,
  initSchema,
  runMigrations,
  closeDatabase,
  getDb,
} from '../../src/server/database/database';
import { usersRepo } from '../../src/server/database/repositories/users.repo';
import { authService } from '../../src/server/services/auth.service';
import { createOidcRoutes } from '../../src/server/fork/oidc/routes';
import { forkConfig } from '../../src/server/fork/config';

const CLIENT_ID = 'bugpin';
const REDIRECT_URI = 'http://bugpin.test/api/auth/oidc/callback';

// ---------------------------------------------------------------------------
// Fake identity provider

interface Identity {
  email: string;
  email_verified?: boolean | string;
  [claim: string]: unknown;
}

let identity: Identity = { email: 'alice@example.com', email_verified: true };
/** Extra claims of the access token, which the fake provider issues as a JWT like Keycloak */
let accessClaims: Record<string, unknown> = {};
const pending = new Map<string, { nonce: string; challenge: string }>();
let idp: ReturnType<typeof Bun.serve>;
let issuer = '';
let signingKey: CryptoKey;
let publicJwk: JsonWebKey;

const b64url = (data: string | Uint8Array) => Buffer.from(data).toString('base64url');

async function signIdToken(claims: Record<string, unknown>): Promise<string> {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test' }));
  const payload = b64url(JSON.stringify(claims));
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    signingKey,
    new TextEncoder().encode(`${header}.${payload}`)
  );
  return `${header}.${payload}.${b64url(new Uint8Array(signature))}`;
}

async function startIdentityProvider() {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  signingKey = pair.privateKey;
  publicJwk = {
    ...(await crypto.subtle.exportKey('jwk', pair.publicKey)),
    kid: 'test',
    alg: 'RS256',
    use: 'sig',
  };

  idp = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === '/.well-known/openid-configuration') {
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          code_challenge_methods_supported: ['S256'],
        });
      }
      if (url.pathname === '/jwks') return Response.json({ keys: [publicJwk] });
      if (url.pathname === '/authorize') {
        const code = crypto.randomUUID();
        pending.set(code, {
          nonce: url.searchParams.get('nonce')!,
          challenge: url.searchParams.get('code_challenge')!,
        });
        const back = new URL(url.searchParams.get('redirect_uri')!);
        back.searchParams.set('code', code);
        back.searchParams.set('state', url.searchParams.get('state')!);
        return Response.redirect(back.href, 302);
      }
      if (url.pathname === '/token') {
        const form = new URLSearchParams(await request.text());
        const grant = pending.get(form.get('code')!);
        pending.delete(form.get('code')!);
        const verifier = form.get('code_verifier') ?? '';
        const challenge = b64url(
          new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
        );
        if (!grant || grant.challenge !== challenge) {
          return Response.json({ error: 'invalid_grant' }, { status: 400 });
        }
        const now = Math.floor(Date.now() / 1000);
        return Response.json({
          access_token: await signIdToken({
            iss: issuer,
            sub: `sub-${identity.email}`,
            ...accessClaims,
          }),
          token_type: 'Bearer',
          expires_in: 300,
          id_token: await signIdToken({
            iss: issuer,
            aud: CLIENT_ID,
            sub: `sub-${identity.email}`,
            iat: now,
            exp: now + 300,
            nonce: grant.nonce,
            ...identity,
          }),
        });
      }
      return new Response('not found', { status: 404 });
    },
  });
  issuer = `http://localhost:${idp.port}`;
}

// ---------------------------------------------------------------------------
// BugPin side

const settings = () => ({
  issuer,
  clientId: CLIENT_ID,
  clientSecret: 'secret',
  redirectUri: REDIRECT_URI,
  scopes: 'openid email profile',
  buttonLabel: 'Sign in with SSO',
  requireVerifiedEmail: true,
  only: false,
  rolesClaim: undefined as string | undefined,
});

let app: ReturnType<typeof createOidcRoutes>;
const originalConfig = { ...config };
const originalOidc = forkConfig.oidc;
let tempDir = '';

function cookieFrom(response: Response, name: string): string | null {
  for (const header of response.headers.getSetCookie()) {
    const [pair] = header.split(';');
    if (pair.startsWith(`${name}=`) && pair.length > name.length + 1) return pair;
  }
  return null;
}

/** Runs the browser side of the flow; returns BugPin's final response */
async function signIn(tamper?: (callback: URL) => void): Promise<Response> {
  const start = await app.request('/login');
  expect(start.status).toBe(302);
  const flowCookie = cookieFrom(start, 'oidc_flow')!;
  const atProvider = await fetch(start.headers.get('location')!, { redirect: 'manual' });
  const callback = new URL(atProvider.headers.get('location')!);
  tamper?.(callback);
  expect(callback.pathname).toBe('/api/auth/oidc/callback');
  return app.request(`/callback${callback.search}`, { headers: { cookie: flowCookie } });
}

async function createUser(email: string, extra: { isActive?: boolean } = {}) {
  const user = await usersRepo.create({
    email,
    passwordHash: await Bun.password.hash('Password-123', { algorithm: 'bcrypt', cost: 4 }),
    name: email,
    role: 'editor',
  });
  if (extra.isActive === false) await usersRepo.update(user.id, { isActive: false });
  return user;
}

beforeAll(async () => {
  await startIdentityProvider();
  tempDir = fs.mkdtempSync(path.join(tmpdir(), 'bugpin-oidc-'));
  Object.assign(config, { dataDir: tempDir, dbPath: path.join(tempDir, 'bugpin.db') });
  await initDatabase();
  await initSchema();
  await runMigrations();
});

afterAll(() => {
  idp.stop(true);
  closeDatabase();
  fs.rmSync(tempDir, { recursive: true, force: true });
  Object.assign(config, originalConfig);
  forkConfig.oidc = originalOidc;
});

beforeEach(() => {
  getDb().exec('DELETE FROM sessions');
  getDb().exec('DELETE FROM users');
  identity = { email: 'alice@example.com', email_verified: true };
  accessClaims = {};
  forkConfig.oidc = null;
  app = createOidcRoutes(settings());
});

describe('OIDC sign-in', () => {
  it('signs an existing user in and starts a regular session', async () => {
    const user = await createUser('alice@example.com');
    identity = { email: 'Alice@Example.com', email_verified: true };

    const response = await signIn();

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/admin/');
    const session = cookieFrom(response, 'session')!.split('=')[1];
    const validated = await authService.validateSession(session);
    expect(validated.success && validated.value.user.id).toBe(user.id);
  });

  it('tells the login page whether password sign-in stays available', async () => {
    const response = await app.request('/config');
    expect(await response.json()).toEqual({
      success: true,
      label: 'Sign in with SSO',
      passwordLogin: true,
    });
  });

  it('refuses people without a BugPin account', async () => {
    const response = await signIn();
    expect(response.headers.get('location')).toBe('/admin/login?sso_error=no_account');
    expect(cookieFrom(response, 'session')).toBeNull();
  });

  it('refuses an email the provider has not verified', async () => {
    await createUser('alice@example.com');
    identity = { email: 'alice@example.com', email_verified: false };
    const response = await signIn();
    expect(response.headers.get('location')).toBe('/admin/login?sso_error=email_unverified');
  });

  it('accepts a verified email sent as the string "true"', async () => {
    await createUser('alice@example.com');
    identity = { email: 'alice@example.com', email_verified: 'true' };
    const response = await signIn();
    expect(response.headers.get('location')).toBe('/admin/');
  });

  it('accepts a pending invitation and retires the invitation link', async () => {
    const invited = await usersRepo.createInvited({
      email: 'alice@example.com',
      name: 'Alice',
      role: 'editor',
      invitationToken: 'invite-token',
      invitationTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(invited.isActive).toBe(false);

    const response = await signIn();

    expect(response.headers.get('location')).toBe('/admin/');
    const user = await usersRepo.findById(invited.id);
    expect(user).toMatchObject({ isActive: true, invitationAcceptedAt: expect.any(String) });
    expect(await usersRepo.findByInvitationToken('invite-token')).toBeNull();
    expect((await authService.login('alice@example.com', '')).success).toBe(false);
  });

  it('keeps a disabled account disabled even if it was once invited', async () => {
    const invited = await usersRepo.createInvited({
      email: 'alice@example.com',
      name: 'Alice',
      invitationToken: 'invite-token',
      invitationTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    await usersRepo.acceptInvitation(invited.id, 'invite-token', 'hash');
    await usersRepo.update(invited.id, { isActive: false });
    const response = await signIn();
    expect(response.headers.get('location')).toBe('/admin/login?sso_error=account_disabled');
  });

  it('updates the display name from the provider on every sign-in', async () => {
    const user = await createUser('alice@example.com');
    identity = {
      email: 'alice@example.com',
      email_verified: true,
      given_name: 'Alice',
      family_name: 'Smith',
    };
    await signIn();
    expect((await usersRepo.findById(user.id))?.name).toBe('Alice Smith');
    identity = { ...identity, name: 'Alice S.' };
    await signIn();
    expect((await usersRepo.findById(user.id))?.name).toBe('Alice S.');
  });

  describe('with OIDC_ROLES_CLAIM', () => {
    const claimPath = `resource_access.${CLIENT_ID}.roles`;
    const grant = (...roles: string[]) => {
      accessClaims = { resource_access: { [CLIENT_ID]: { roles } } };
    };
    beforeEach(() => {
      app = createOidcRoutes({ ...settings(), rolesClaim: claimPath });
    });

    it('creates the account on first sign-in with the highest granted role', async () => {
      identity = { email: 'Bob@Example.com', email_verified: true, name: 'Bob Builder' };
      grant('viewer', 'editor', 'unrelated');

      const response = await signIn();

      expect(response.headers.get('location')).toBe('/admin/');
      const user = await usersRepo.findByEmail('bob@example.com');
      expect(user).toMatchObject({
        email: 'bob@example.com',
        name: 'Bob Builder',
        role: 'editor',
        isActive: true,
      });
      expect((await authService.login('bob@example.com', '')).success).toBe(false);
    });

    it('follows role changes made in the provider', async () => {
      const user = await createUser('alice@example.com');
      grant('admin');
      await signIn();
      expect((await usersRepo.findById(user.id))?.role).toBe('admin');
      grant('viewer');
      await signIn();
      expect((await usersRepo.findById(user.id))?.role).toBe('viewer');
    });

    it('refuses users without a BugPin role, even with an account', async () => {
      await createUser('alice@example.com');
      grant('unrelated');
      const response = await signIn();
      expect(response.headers.get('location')).toBe('/admin/login?sso_error=no_role');
      expect(cookieFrom(response, 'session')).toBeNull();
    });

    it('reads roles from the ID token when the provider puts them there', async () => {
      identity = {
        email: 'carol@example.com',
        email_verified: true,
        resource_access: { [CLIENT_ID]: { roles: ['viewer'] } },
      };
      await signIn();
      expect((await usersRepo.findByEmail('carol@example.com'))?.role).toBe('viewer');
    });

    it('keeps accounts disabled in BugPin disabled', async () => {
      await createUser('alice@example.com', { isActive: false });
      grant('admin');
      const response = await signIn();
      expect(response.headers.get('location')).toBe('/admin/login?sso_error=account_disabled');
    });

    it('leaves the break-glass admin role alone', async () => {
      const admin = await usersRepo.create({
        email: config.adminEmail,
        passwordHash: 'hash',
        name: 'Admin',
        role: 'admin',
      });
      identity = { email: config.adminEmail, email_verified: true };
      grant('viewer');
      expect((await signIn()).headers.get('location')).toBe('/admin/');
      accessClaims = {};
      expect((await signIn()).headers.get('location')).toBe('/admin/');
      expect((await usersRepo.findById(admin.id))?.role).toBe('admin');
    });
  });

  it('refuses disabled accounts', async () => {
    await createUser('alice@example.com', { isActive: false });
    const response = await signIn();
    expect(response.headers.get('location')).toBe('/admin/login?sso_error=account_disabled');
  });

  it('rejects a callback whose state was tampered with', async () => {
    await createUser('alice@example.com');
    const response = await signIn((callback) => callback.searchParams.set('state', 'forged'));
    expect(response.headers.get('location')).toBe('/admin/login?sso_error=failed');
    expect(cookieFrom(response, 'session')).toBeNull();
  });

  it('rejects a callback without the pending sign-in cookie', async () => {
    await createUser('alice@example.com');
    const start = await app.request('/login');
    const atProvider = await fetch(start.headers.get('location')!, { redirect: 'manual' });
    const callback = new URL(atProvider.headers.get('location')!);
    const response = await app.request(`/callback${callback.search}`);
    expect(response.headers.get('location')).toBe('/admin/login?sso_error=failed');
  });
});

describe('OIDC_ONLY', () => {
  beforeEach(() => {
    forkConfig.oidc = { ...settings(), only: true };
    app = createOidcRoutes(forkConfig.oidc);
  });

  it('closes password sign-in to everyone but the break-glass admin', async () => {
    await createUser('alice@example.com');
    const refused = await authService.login('alice@example.com', 'Password-123');
    expect(refused).toMatchObject({ success: false, code: 'SSO_REQUIRED' });

    await createUser(config.adminEmail);
    const admin = await authService.login(config.adminEmail, 'Password-123');
    expect(admin.success).toBe(true);
  });

  it('lifts a pending password change that would lock an SSO user out', async () => {
    const user = await createUser('alice@example.com');
    await usersRepo.setMustChangePassword(user.id, true);

    const response = await signIn();

    expect(response.headers.get('location')).toBe('/admin/');
    expect((await usersRepo.findById(user.id))?.mustChangePassword).toBe(false);
  });

  it('tells the login page to hide the password form', async () => {
    const response = await app.request('/config');
    expect((await response.json()).passwordLogin).toBe(false);
  });
});
