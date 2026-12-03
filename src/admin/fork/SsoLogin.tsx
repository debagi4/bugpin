import { useEffect, useState, type ReactNode } from 'react';
import { LogIn } from 'lucide-react';
import { Button } from '../components/ui/button';
import { Alert, AlertDescription } from '../components/ui/alert';
import { Separator } from '../components/ui/separator';

interface SsoConfig {
  label: string;
  passwordLogin: boolean;
}

// Codes sent by src/server/fork/oidc/routes.ts
const ERRORS: Record<string, string> = {
  unavailable: 'Single sign-on is unavailable right now. Please try again later.',
  failed: 'Single sign-on failed. Please try again.',
  email_missing: 'Your identity provider did not share an email address.',
  email_unverified: 'Your identity provider has not verified your email address.',
  no_account: 'There is no BugPin account for your email address. Ask an administrator to add you.',
  no_role: 'Your account has no access to BugPin. Ask an administrator to grant you a BugPin role.',
  account_disabled: 'Your account is disabled.',
};

/**
 * Fork: adds "Sign in with SSO" above the password form when the server has OIDC enabled.
 * With OIDC_ONLY the password form (children) stays behind a link for the break-glass admin.
 */
export function SsoLogin({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<SsoConfig | null>(null);
  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const errorCode = new URLSearchParams(window.location.search).get('sso_error');
  const error = errorCode ? (ERRORS[errorCode] ?? ERRORS.failed) : null;

  useEffect(() => {
    let active = true;
    fetch('/api/auth/oidc/config', { credentials: 'same-origin' })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => active && setConfig(body))
      .catch(() => active && setConfig(null));
    return () => {
      active = false;
    };
  }, []);

  if (!config) return <>{children}</>;

  return (
    <div className="space-y-4">
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <Button
        type="button"
        className="w-full"
        onClick={() => window.location.assign('/api/auth/oidc/login')}
      >
        <LogIn className="mr-2 h-4 w-4" />
        {config.label}
      </Button>
      {config.passwordLogin || showPasswordForm ? (
        <>
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <Separator className="flex-1" />
            or
            <Separator className="flex-1" />
          </div>
          {children}
        </>
      ) : (
        <button
          type="button"
          className="block w-full text-center text-xs text-muted-foreground underline-offset-4 hover:underline"
          onClick={() => setShowPasswordForm(true)}
        >
          Administrator sign-in with password
        </button>
      )}
    </div>
  );
}
