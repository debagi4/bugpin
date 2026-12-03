import { config } from '../config.js';
import { forkConfig } from './config.js';

/**
 * Whether password and passkey sign-in are open to this account.
 *
 * With OIDC_ONLY every account signs in through the identity provider, so disabling a user
 * there locks them out here too. ADMIN_EMAIL keeps local sign-in as a break-glass account
 * for when the provider is down or misconfigured.
 */
export function localLoginAllowed(email: string): boolean {
  if (!forkConfig.oidc?.only) return true;
  return email.trim().toLowerCase() === config.adminEmail.trim().toLowerCase();
}
