import { type SubmitEvent, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useSession } from '../app/session.js';
import { Button } from '../components/ui/button.js';
import { Card } from '../components/ui/card.js';
import { FormField } from '../components/ui/form-field.js';
import { InlineAlert } from '../components/ui/inline-alert.js';
import { describeError } from '../lib/errors.js';
import { ARRIVAL_LINK_ERROR, ARRIVAL_LINK_TYPE, auth } from '../lib/supabase.js';
import { MIN_PASSWORD_LENGTH } from './invite-page.js';
import { PublicLayout } from './public-layout.js';

/**
 * S-02 Recover access (IMP-07; SR-01.1). Requesting a link always shows the same
 * message, so the page never reveals whether an account exists (UXD §06).
 */
export function RecoverPage() {
  const { signOut } = useSession();
  const navigate = useNavigate();
  const [mode, setMode] = useState<'request' | 'sent' | 'reset' | 'invalid'>(() =>
    ARRIVAL_LINK_ERROR !== null ? 'invalid' : 'request',
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (ARRIVAL_LINK_ERROR !== null) return;
    if (ARRIVAL_LINK_TYPE === 'recovery' && auth !== null) {
      void auth.getSession().then(({ data }) => {
        setMode(data.session === null ? 'invalid' : 'reset');
      });
    }
  }, []);

  const requestLink = async (event: SubmitEvent) => {
    event.preventDefault();
    if (auth === null) return;
    setPending(true);
    // The outcome is deliberately not shown: same message whether or not the account exists.
    await auth
      .resetPasswordForEmail(email.trim(), { redirectTo: `${window.location.origin}/recover` })
      .catch(() => undefined);
    setPending(false);
    setMode('sent');
  };

  const setNewPassword = async (event: SubmitEvent) => {
    event.preventDefault();
    if (auth === null) return;
    setPending(true);
    setError(null);
    try {
      const { error: updateError } = await auth.updateUser({ password });
      if (updateError !== null) throw updateError;
      await signOut();
      void navigate('/login?reset=1', { replace: true });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setPending(false);
    }
  };

  const passwordProblem =
    password.length < MIN_PASSWORD_LENGTH
      ? `Use at least ${String(MIN_PASSWORD_LENGTH)} characters.`
      : confirm !== password
        ? 'The passwords do not match.'
        : null;

  return (
    <PublicLayout>
      <Card>
        <h1 className="text-h1 font-semibold">Recover access</h1>
        {auth === null && (
          <InlineAlert tone="info" title="Not available yet" className="mt-4">
            Sign-in is not configured for this environment.
          </InlineAlert>
        )}
        {auth !== null && (mode === 'request' || mode === 'invalid') && (
          <form className="mt-4 grid gap-4" onSubmit={(e) => void requestLink(e)} noValidate>
            <p className="text-muted-foreground">
              Enter your work email. We’ll send a link to set a new password.
            </p>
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
            <Button type="submit" pending={pending} disabled={email.trim() === ''}>
              Send reset link
            </Button>
          </form>
        )}
        {mode === 'sent' && (
          <InlineAlert tone="success" title="Check your email" className="mt-4">
            If an account exists for that address, a link to reset the password is on its way. The
            link expires soon, so use it promptly.
          </InlineAlert>
        )}
        {mode === 'invalid' && (
          <InlineAlert tone="warning" title="This link is invalid or has expired" className="mt-4">
            Request a new reset link below.
          </InlineAlert>
        )}
        {mode === 'reset' && (
          <form className="mt-4 grid gap-4" onSubmit={(e) => void setNewPassword(e)} noValidate>
            <FormField
              label="New password"
              type="password"
              autoComplete="new-password"
              hint={`At least ${String(MIN_PASSWORD_LENGTH)} characters.`}
              required
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
            />
            <FormField
              label="Confirm new password"
              type="password"
              autoComplete="new-password"
              required
              value={confirm}
              onChange={(e) => {
                setConfirm(e.target.value);
              }}
            />
            {error !== null && <InlineAlert tone="error" title={error} />}
            <Button type="submit" pending={pending} disabled={passwordProblem !== null}>
              Set new password
            </Button>
          </form>
        )}
        <p className="mt-6">
          <Link
            className="text-primary underline underline-offset-2"
            to="/login"
            onClick={() => {
              if (mode === 'invalid') setMode('request');
            }}
          >
            Back to sign in
          </Link>
        </p>
      </Card>
    </PublicLayout>
  );
}
