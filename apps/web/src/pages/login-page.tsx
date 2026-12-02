import { Link, useLocation, useNavigate } from 'react-router';
import { ROLES, ROLE_LABELS, type Role } from '../app/screens.js';
import { FIXTURE_SESSIONS_ENABLED, useSession } from '../app/session.js';
import { Button } from '../components/ui/button.js';
import { Card } from '../components/ui/card.js';
import { InlineAlert } from '../components/ui/inline-alert.js';
import { PublicLayout } from './public-layout.js';

/** Only same-app relative paths may be used as the post-login destination (no open redirect). */
export function safeNext(raw: string | null): string {
  if (raw === null || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\'))
    return '/dashboard';
  return raw;
}

/** S-01 placeholder. Real invite-only sign-in with MFA arrives in IMP-07. */
export function LoginPage() {
  const { signInWithFixture } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const next = safeNext(new URLSearchParams(location.search).get('next'));

  const signIn = (role: Role) => {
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
        <InlineAlert tone="info" title="Sign-in is not available yet" className="mt-4">
          Secure sign-in (Supabase Auth with MFA) is delivered in IMP-07.
        </InlineAlert>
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
              Synthetic users for testing screens and permissions. Only in development builds; the
              API does not accept them.
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {ROLES.map((role) => (
                <Button
                  key={role}
                  variant="secondary"
                  onClick={() => {
                    signIn(role);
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
