import { type SubmitEvent, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useSession, MeEnvelope } from '../app/session.js';
import { Button } from '../components/ui/button.js';
import { Card } from '../components/ui/card.js';
import { FormField } from '../components/ui/form-field.js';
import { InlineAlert } from '../components/ui/inline-alert.js';
import { apiRequest } from '../lib/api.js';
import { describeError } from '../lib/errors.js';
import { ARRIVAL_LINK_ERROR, auth } from '../lib/supabase.js';
import { PublicLayout } from './public-layout.js';

export const MIN_PASSWORD_LENGTH = 12;

type State =
  { kind: 'checking' } | { kind: 'invalid' } | { kind: 'form'; email: string; name: string };

/** S-02 Accept invitation (IMP-07; SR-01.1): set name and password, then accept. */
export function InvitePage() {
  const { refresh } = useSession();
  const navigate = useNavigate();
  const [state, setState] = useState<State>(() =>
    auth === null || ARRIVAL_LINK_ERROR !== null ? { kind: 'invalid' } : { kind: 'checking' },
  );
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (auth === null || ARRIVAL_LINK_ERROR !== null) return;
    void auth.getSession().then(({ data }) => {
      const user = data.session?.user;
      if (user?.email === undefined) {
        setState({ kind: 'invalid' });
        return;
      }
      const suggested =
        typeof user.user_metadata.display_name === 'string' ? user.user_metadata.display_name : '';
      setName(suggested);
      setState({ kind: 'form', email: user.email, name: suggested });
    });
  }, []);

  const problems = [
    name.trim() === '' ? 'Enter your name.' : null,
    password.length < MIN_PASSWORD_LENGTH
      ? `Use at least ${String(MIN_PASSWORD_LENGTH)} characters.`
      : null,
    confirm !== password ? 'The passwords do not match.' : null,
  ].filter((p): p is string => p !== null);

  const onSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (auth === null || problems.length > 0) return;
    setPending(true);
    setError(null);
    try {
      const { error: updateError } = await auth.updateUser({ password });
      if (updateError !== null) throw updateError;
      const { data } = await auth.getSession();
      await apiRequest('/invitations/accept', {
        method: 'POST',
        body: { displayName: name.trim() },
        token: data.session?.access_token ?? null,
        schema: MeEnvelope,
      });
      const status = await refresh();
      void navigate(status === 'needsMfa' ? '/mfa' : '/dashboard', { replace: true });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setPending(false);
    }
  };

  return (
    <PublicLayout>
      <Card>
        <h1 className="text-h1 font-semibold">Accept invitation</h1>
        <div role="status" aria-live="polite">
          {state.kind === 'checking' && <p className="mt-4">Checking your invitation…</p>}
        </div>
        {state.kind === 'invalid' && (
          <InlineAlert
            tone="warning"
            title="This invitation link is invalid or has expired"
            className="mt-4"
          >
            Ask an administrator to send a new invitation.
          </InlineAlert>
        )}
        {state.kind === 'form' && (
          <form className="mt-4 grid gap-4" onSubmit={(e) => void onSubmit(e)} noValidate>
            <p className="text-muted-foreground">
              You were invited as <strong className="text-foreground">{state.email}</strong>.
            </p>
            <FormField
              label="Your name"
              autoComplete="name"
              required
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
            <FormField
              label="Choose a password"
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
              label="Confirm password"
              type="password"
              autoComplete="new-password"
              required
              value={confirm}
              onChange={(e) => {
                setConfirm(e.target.value);
              }}
            />
            {error !== null && <InlineAlert tone="error" title={error} />}
            <Button type="submit" pending={pending} disabled={problems.length > 0}>
              {pending ? 'Joining…' : 'Accept and continue'}
            </Button>
            {problems.length > 0 && (password !== '' || confirm !== '') && (
              <ul className="text-caption text-muted-foreground">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
          </form>
        )}
        <p className="mt-6">
          <Link className="text-primary underline underline-offset-2" to="/login">
            Back to sign in
          </Link>
        </p>
      </Card>
    </PublicLayout>
  );
}
