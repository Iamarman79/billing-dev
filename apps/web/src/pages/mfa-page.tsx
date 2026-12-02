import { type SubmitEvent, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useSession } from '../app/session.js';
import { Button } from '../components/ui/button.js';
import { Card } from '../components/ui/card.js';
import { FormField } from '../components/ui/form-field.js';
import { InlineAlert } from '../components/ui/inline-alert.js';
import { describeError } from '../lib/errors.js';
import { auth } from '../lib/supabase.js';
import { safeNext } from './login-page.js';
import { PublicLayout } from './public-layout.js';

type Step =
  | { kind: 'loading' }
  | { kind: 'verify'; factorId: string }
  | { kind: 'enroll'; factorId: string; qrCode: string; secret: string }
  | { kind: 'error'; message: string };

/**
 * Two-step verification (IMP-07; D03 #5: required for Administrators and Finance).
 * First time: scan the QR code with an authenticator app, then enter its 6-digit code.
 * Afterwards: enter the current code at each sign-in.
 */
export function MfaPage() {
  const { refresh, signOut } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const next = safeNext(new URLSearchParams(location.search).get('next'));
  const [step, setStep] = useState<Step>({ kind: 'loading' });
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (auth === null) return;
    const client = auth;
    const controller = new AbortController();
    void (async () => {
      try {
        const { data: s } = await client.getSession();
        if (s.session === null) {
          void navigate('/login', { replace: true });
          return;
        }
        const { data, error: listError } = await client.mfa.listFactors();
        if (listError !== null) throw listError;
        const verified = data.totp[0];
        if (verified !== undefined) {
          if (!controller.signal.aborted) setStep({ kind: 'verify', factorId: verified.id });
          return;
        }
        // Remove abandoned, never-verified enrolments before starting a new one.
        for (const factor of data.all.filter((f) => f.status === 'unverified')) {
          await client.mfa.unenroll({ factorId: factor.id });
        }
        const enrolled = await client.mfa.enroll({
          factorType: 'totp',
          friendlyName: `Authenticator ${String(Date.now())}`,
        });
        if (enrolled.error !== null) throw enrolled.error;
        if (!controller.signal.aborted) {
          setStep({
            kind: 'enroll',
            factorId: enrolled.data.id,
            qrCode: enrolled.data.totp.qr_code,
            secret: enrolled.data.totp.secret,
          });
        }
      } catch (e) {
        if (!controller.signal.aborted) setStep({ kind: 'error', message: describeError(e) });
      }
    })();
    return () => {
      controller.abort();
    };
  }, [navigate]);

  const onSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (auth === null || (step.kind !== 'verify' && step.kind !== 'enroll')) return;
    setPending(true);
    setError(null);
    try {
      const { error: verifyError } = await auth.mfa.challengeAndVerify({
        factorId: step.factorId,
        code: code.trim(),
      });
      if (verifyError !== null) throw verifyError;
      const status = await refresh();
      void navigate(status === 'signedIn' ? next : '/login', { replace: true });
    } catch (e) {
      setError(describeError(e));
      setCode('');
    } finally {
      setPending(false);
    }
  };

  return (
    <PublicLayout>
      <Card>
        <h1 className="text-h1 font-semibold">Two-step verification</h1>
        <p className="mt-1 text-muted-foreground">
          Your role requires a code from an authenticator app (for example Google Authenticator,
          Microsoft Authenticator or 1Password).
        </p>
        <div role="status" aria-live="polite">
          {step.kind === 'loading' && <p className="mt-4">Preparing…</p>}
        </div>
        {step.kind === 'error' && (
          <InlineAlert tone="error" title={step.message} className="mt-4" />
        )}
        {step.kind === 'enroll' && (
          <div className="mt-4 grid gap-3">
            <p>
              <strong>1.</strong> In your authenticator app, add an account by scanning this code:
            </p>
            <img
              src={step.qrCode}
              alt="QR code for your authenticator app"
              width={180}
              height={180}
              className="rounded border border-border bg-surface"
            />
            <p className="text-caption text-muted-foreground">
              Can’t scan? Enter this key manually:{' '}
              <code className="font-mono break-all">{step.secret}</code>
            </p>
            <p>
              <strong>2.</strong> Enter the 6-digit code the app shows.
            </p>
          </div>
        )}
        {(step.kind === 'verify' || step.kind === 'enroll') && (
          <form className="mt-4 grid gap-4" onSubmit={(e) => void onSubmit(e)} noValidate>
            <FormField
              label="6-digit code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              value={code}
              onChange={(e) => {
                setCode(e.target.value.replace(/\D/g, ''));
              }}
            />
            {error !== null && <InlineAlert tone="error" title={error} />}
            <Button type="submit" pending={pending} disabled={code.length !== 6}>
              {pending ? 'Verifying…' : 'Verify'}
            </Button>
          </form>
        )}
        <p className="mt-6">
          <button
            type="button"
            className="text-primary underline underline-offset-2"
            onClick={() => {
              void signOut().then(() => navigate('/login', { replace: true }));
            }}
          >
            Sign out and use a different account
          </button>
        </p>
      </Card>
    </PublicLayout>
  );
}
