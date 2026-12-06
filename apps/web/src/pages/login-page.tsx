import { type SubmitEvent, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { ROLES, ROLE_LABELS, type Role } from '../app/screens.js';
import { FIXTURE_SESSIONS_ENABLED, MeEnvelope, useSession } from '../app/session.js';
import { Button } from '../components/ui/button.js';
import { Card } from '../components/ui/card.js';
import { FormField } from '../components/ui/form-field.js';
import { InlineAlert } from '../components/ui/inline-alert.js';
import { ApiRequestError, apiRequest } from '../lib/api.js';
import { describeError } from '../lib/errors.js';
import { AUTH_CONFIGURED, auth } from '../lib/supabase.js';
import { PublicLayout } from './public-layout.js';

/** Only same-app relative paths may be used as the post-login destination (no open redirect). */
export function safeNext(raw: string | null): string {
  if (raw === null || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\'))
    return '/dashboard';
  return raw;
}

/** Tries to accept the signed-in identity's pending invitation; false if there is none. */
export async function acceptPendingInvitation(): Promise<boolean> {
  if (auth === null) return false;
  const { data } = await auth.getSession();
  const token = data.session?.access_token;
  if (token === undefined) return false;
  try {
    await apiRequest('/invitations/accept', {
      method: 'POST',
      body: {},
      token,
      schema: MeEnvelope,
    });
    return true;
  } catch (error) {
    if (error instanceof ApiRequestError && (error.status === 409 || error.status === 401))
      return false;
    throw error;
  }
}

/** S-01 Sign in (IMP-07; SR-01.1): invite-only; MFA continues on /mfa. */
export function LoginPage() {
  const { signInWithFixture, refresh } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const next = safeNext(params.get('next'));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (auth === null) return;
    setPending(true);
    setError(null);
    try {
      const { error: signInError } = await auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (signInError !== null) throw signInError;
      let status = await refresh();
      if (status === 'signedOut') {
        // Correct password but no internal user yet: accept a pending invitation for this
        // verified email (e.g. the account existed before the invitation, so no invite
        // email was sent). Same check as the email link: email match, pending, unexpired.
        const accepted = await acceptPendingInvitation();
        if (accepted) status = await refresh();
      }
      if (status === 'signedOut') {
        await auth.signOut({ scope: 'local' });
        // Same message for unknown, uninvited and deactivated accounts.
        throw new Error(
          'This account does not have access. Ask an administrator for an invitation.',
        );
      }
      void navigate(status === 'needsMfa' ? `/mfa?next=${encodeURIComponent(next)}` : next, {
        replace: true,
      });
    } catch (e) {
      setError(describeError(e));
      setPassword('');
    } finally {
      setPending(false);
    }
  };

  const signInAsFixture = (role: Role) => {
    signInWithFixture(role);
    void navigate(next, { replace: true });
  };

  return (
    <PublicLayout>
      <Card>
        <h1 className="text-h1 font-semibold">Sign in</h1>
        <p className="mt-1 text-muted-foreground">
          S-01 · Invite-only access. There is no public sign-up.
        </p>
        {params.get('reset') === '1' && (
          <InlineAlert tone="success" title="Password updated" className="mt-4">
            Sign in with your new password.
          </InlineAlert>
        )}
        {AUTH_CONFIGURED ? (
          <form className="mt-4 grid gap-4" onSubmit={(e) => void onSubmit(e)} noValidate>
            <FormField
              label="Email"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
              }}
            />
            <FormField
              label="Password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
            />
            {error !== null && <InlineAlert tone="error" title={error} />}
            <Button type="submit" pending={pending} disabled={email === '' || password === ''}>
              {pending ? 'Signing in…' : 'Sign in'}
            </Button>
          </form>
        ) : (
          <InlineAlert tone="info" title="Sign-in is not available yet" className="mt-4">
            Sign-in is not configured for this environment.
          </InlineAlert>
        )}
        {FIXTURE_SESSIONS_ENABLED && (
          <section
            aria-labelledby="fixture-heading"
            className="mt-6 border-t border-border pt-4"
            data-fixture-sessions
          >
            <h2 id="fixture-heading" className="text-h3 font-semibold">
              Development: sign in as a test user
            </h2>
            <p className="mt-1 text-caption text-muted-foreground">
              Synthetic users for trying screens and permissions. Only in development builds; the
              API does not accept them, so live data (Team, Activity) needs a real sign-in.
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {ROLES.map((role) => (
                <Button
                  key={role}
                  variant="secondary"
                  onClick={() => {
                    signInAsFixture(role);
                  }}
                >
                  {ROLE_LABELS[role]}
                </Button>
              ))}
            </div>
          </section>
        )}
        <p className="mt-6 flex flex-wrap gap-x-4 gap-y-2">
          <Link className="text-primary underline underline-offset-2" to="/recover">
            Forgot your password?
          </Link>
          <Link className="text-primary underline underline-offset-2" to="/system-status">
            System status
          </Link>
        </p>
      </Card>
    </PublicLayout>
  );
}
