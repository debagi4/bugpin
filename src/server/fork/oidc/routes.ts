import { Hono, type Context } from 'hono';
import { deleteCookie, getSignedCookie, setSignedCookie } from 'hono/cookie';
import * as oidc from 'openid-client';
import { config } from '../../config.js';
import { usersRepo } from '../../database/repositories/users.repo.js';
import { settingsCacheService } from '../../services/settings-cache.service.js';
import { createSessionForUser } from '../../services/auth.service.js';
import { setSessionCookie } from '../../routes/api/auth.js';
import { rateLimiter } from '../../middleware/rate-limit.js';
import { getClientIp } from '../../utils/client-ip.js';
import { logger } from '../../utils/logger.js';
import type { ForkConfig } from '../config.js';
import { localLoginAllowed } from '../login-policy.js';

type OidcConfig = NonNullable<ForkConfig['oidc']>;

const FLOW_COOKIE = 'oidc_flow';
const FLOW_MAX_AGE_SECONDS = 10 * 60;
const CALLBACK_PATH = '/api/auth/oidc/callback';
const LOGIN_PAGE = '/admin/login';

/** Error codes the login page turns into messages (see src/admin/fork/SsoLogin.tsx) */
type SsoError =
  | 'unavailable'
  | 'failed'
  | 'email_missing'
  | 'email_unverified'
  | 'no_account'
  | 'account_disabled';

interface PendingFlow {
  state: string;
  nonce: string;
  verifier: string;
  redirectUri: string;
}

/**
 * "Sign in with SSO" via OpenID Connect (authorization code flow with PKCE).
 *
 * Only existing BugPin accounts may sign in; the provider's verified email selects the
 * account. The provider is responsible for MFA, so BugPin's own second factor is not asked
 * for. A successful sign-in creates the same session as a password sign-in.
 */
export function createOidcRoutes(settings: OidcConfig): Hono {
  const routes = new Hono();
  let discovered: Promise<oidc.Configuration> | null = null;

  // Discovered lazily so an unreachable provider does not keep BugPin from starting;
  // a failed discovery is retried on the next sign-in.
  function provider(): Promise<oidc.Configuration> {
    discovered ??= oidc
      .discovery(
        new URL(settings.issuer),
        settings.clientId,
        settings.clientSecret,
        settings.clientSecret ? undefined : oidc.None(),
        // Plain-http issuers (a local Keycloak, say) only when configured that way explicitly
        settings.issuer.startsWith('http://')
          ? { execute: [oidc.allowInsecureRequests] }
          : undefined
      )
      .catch((error) => {
        discovered = null;
        throw error;
      });
    return discovered;
  }

  async function redirectUri(): Promise<string | null> {
    if (settings.redirectUri) return settings.redirectUri;
    const appUrl = (await settingsCacheService.getAll()).appUrl?.trim().replace(/\/+$/, '');
    return appUrl ? `${appUrl}${CALLBACK_PATH}` : null;
  }

  function fail(c: Context, error: SsoError) {
    return c.redirect(`${LOGIN_PAGE}?sso_error=${error}`);
  }

  routes.get('/config', (c) =>
    c.json({ success: true, label: settings.buttonLabel, passwordLogin: !settings.only })
  );

  routes.get('/login', rateLimiter({ name: 'oidc-login', max: 20, window: 60 }), async (c) => {
    const callback = await redirectUri();
    if (!callback) {
      logger.error('OIDC sign-in needs OIDC_REDIRECT_URI or the App URL setting');
      return fail(c, 'unavailable');
    }

    let configuration: oidc.Configuration;
    try {
      configuration = await provider();
    } catch (error) {
      logger.error('OIDC discovery failed', error, { issuer: settings.issuer });
      return fail(c, 'unavailable');
    }

    const flow: PendingFlow = {
      state: oidc.randomState(),
      nonce: oidc.randomNonce(),
      verifier: oidc.randomPKCECodeVerifier(),
      redirectUri: callback,
    };
    await setSignedCookie(c, FLOW_COOKIE, JSON.stringify(flow), config.secretKey, {
      httpOnly: true,
      secure: config.isProd,
      sameSite: 'Lax', // sent on the top-level redirect back from the provider
      path: '/api/auth/oidc',
      maxAge: FLOW_MAX_AGE_SECONDS,
    });

    const url = oidc.buildAuthorizationUrl(configuration, {
      redirect_uri: callback,
      scope: settings.scopes,
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(flow.verifier),
      code_challenge_method: 'S256',
    });
    return c.redirect(url.href);
  });

  routes.get(
    '/callback',
    rateLimiter({ name: 'oidc-callback', max: 20, window: 60 }),
    async (c) => {
      const stored = await getSignedCookie(c, config.secretKey, FLOW_COOKIE);
      deleteCookie(c, FLOW_COOKIE, { path: '/api/auth/oidc' });
      if (!stored) {
        logger.warn('OIDC callback without a pending sign-in');
        return fail(c, 'failed');
      }
      const flow = JSON.parse(stored) as PendingFlow;

      let email: string | undefined;
      try {
        const configuration = await provider();
        // The provider redirected to flow.redirectUri; validate against that exact URL
        // rather than the internal request URL, which differs behind a reverse proxy.
        const current = new URL(flow.redirectUri);
        current.search = new URL(c.req.url).search;
        const tokens = await oidc.authorizationCodeGrant(configuration, current, {
          pkceCodeVerifier: flow.verifier,
          expectedState: flow.state,
          expectedNonce: flow.nonce,
          idTokenExpected: true,
        });
        let claims: Record<string, unknown> = tokens.claims() ?? {};
        if (typeof claims.email !== 'string') {
          claims = await oidc.fetchUserInfo(configuration, tokens.access_token, String(claims.sub));
        }
        if (typeof claims.email !== 'string' || !claims.email.trim())
          return fail(c, 'email_missing');
        if (settings.requireVerifiedEmail && claims.email_verified !== true) {
          logger.warn('OIDC sign-in refused: email not verified by the provider', {
            email: claims.email,
          });
          return fail(c, 'email_unverified');
        }
        email = claims.email.trim();
      } catch (error) {
        logger.warn('OIDC sign-in failed', {
          error: error instanceof Error ? error.message : error,
        });
        return fail(c, 'failed');
      }

      const user = await usersRepo.findByEmail(email);
      if (!user) {
        logger.warn('OIDC sign-in refused: no BugPin account', { email });
        return fail(c, 'no_account');
      }
      if (!user.isActive) {
        logger.warn('OIDC sign-in refused: account disabled', { userId: user.id });
        return fail(c, 'account_disabled');
      }

      // Under OIDC_ONLY the local password is unusable, so a pending "change your password"
      // requirement would lock the account out of everything; the break-glass admin keeps it.
      if (user.mustChangePassword && !localLoginAllowed(user.email)) {
        await usersRepo.setMustChangePassword(user.id, false);
        user.mustChangePassword = false;
      }

      const { session } = await createSessionForUser(
        user,
        getClientIp(c),
        c.req.header('user-agent')
      );
      await setSessionCookie(c, session.id);
      logger.info('User logged in with OIDC', { userId: user.id, email: user.email });
      return c.redirect('/admin/');
    }
  );

  return routes;
}
