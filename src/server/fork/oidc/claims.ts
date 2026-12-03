import type { UserRole } from '@shared/types';

type Claims = Record<string, unknown>;

/** BugPin roles from the most to the least privileged */
const ROLES: UserRole[] = ['admin', 'editor', 'viewer'];
const MAX_NAME_LENGTH = 100;

/**
 * Payload of a JWT access token (Keycloak puts client roles only there). The token comes
 * straight from the token endpoint over TLS in the code exchange, so it is read without
 * verifying its signature, as OIDC allows for token endpoint responses. Opaque tokens
 * yield no claims.
 */
export function accessTokenClaims(token: string): Claims {
  const payload = token.split('.')[1];
  if (!payload) return {};
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return claims && typeof claims === 'object' ? claims : {};
  } catch {
    return {};
  }
}

/** Value at a dotted path such as `resource_access.bugpin.roles` */
function claimAt(claims: Claims, path: string): unknown {
  let value: unknown = claims;
  for (const key of path.split('.')) {
    if (!value || typeof value !== 'object') return undefined;
    value = (value as Claims)[key];
  }
  return value;
}

/**
 * The most privileged BugPin role among the roles at `path` in the first claim set that
 * has them, or null when there is none.
 */
export function roleFromClaims(sources: Claims[], path: string): UserRole | null {
  for (const claims of sources) {
    const value = claimAt(claims, path);
    if (!Array.isArray(value)) continue;
    const granted = new Set(value.filter((role): role is string => typeof role === 'string'));
    return ROLES.find((role) => granted.has(role)) ?? null;
  }
  return null;
}

/** Display name: `name`, else given + family name, else `preferred_username` */
export function nameFromClaims(claims: Claims): string | null {
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const name =
    text(claims.name) ||
    [text(claims.given_name), text(claims.family_name)].filter(Boolean).join(' ') ||
    text(claims.preferred_username);
  // BugPin requires at least two characters
  return name.length >= 2 ? name.slice(0, MAX_NAME_LENGTH) : null;
}
