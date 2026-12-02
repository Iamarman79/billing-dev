import {
  type SubmitEvent,
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
} from 'react';
import { Button } from '../components/ui/button.js';
import { Dialog } from '../components/ui/dialog.js';
import { FormField } from '../components/ui/form-field.js';
import { InlineAlert } from '../components/ui/inline-alert.js';
import { ApiRequestError } from '../lib/api.js';
import { describeError } from '../lib/errors.js';
import { auth } from '../lib/supabase.js';
import { useSession } from './session.js';

type Run = <T>(action: () => Promise<T>) => Promise<T>;

const ReauthContext = createContext<Run | null>(null);

/**
 * Re-authentication for risky actions (IMP-07; D03 #9: sign-in older than 60 minutes).
 * Wrap a mutation with `withReauth`: if the API answers REAUTHENTICATION_REQUIRED, the
 * user re-enters their password (and authenticator code if their role needs MFA), and
 * the action is retried once. Nothing is lost from the form being edited.
 */
export function ReauthProvider(props: { children: ReactNode }) {
  const { session, refresh } = useSession();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waiter = useRef<{ resume: () => void; cancel: (e: unknown) => void } | null>(null);

  const withReauth: Run = useCallback(async (action) => {
    try {
      return await action();
    } catch (error) {
      if (!(error instanceof ApiRequestError) || error.code !== 'REAUTHENTICATION_REQUIRED')
        throw error;
      await new Promise<void>((resolve, reject) => {
        waiter.current = { resume: resolve, cancel: reject };
        setPassword('');
        setCode('');
        setError(null);
        setOpen(true);
      });
      return action();
    }
  }, []);

  const needsCode = session?.mfa.required === true;

  const onSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (auth === null || session === null) return;
    setPending(true);
    setError(null);
    try {
      const { error: signInError } = await auth.signInWithPassword({
        email: session.user.email,
        password,
      });
      if (signInError !== null) throw signInError;
      if (needsCode) {
        const { data, error: listError } = await auth.mfa.listFactors();
        if (listError !== null) throw listError;
        const factor = data.totp[0];
        if (factor === undefined) throw new Error('No authenticator is set up for this account.');
        const { error: verifyError } = await auth.mfa.challengeAndVerify({
          factorId: factor.id,
          code: code.trim(),
        });
        if (verifyError !== null) throw verifyError;
      }
      await refresh();
      setOpen(false);
      waiter.current?.resume();
      waiter.current = null;
    } catch (e) {
      setError(describeError(e));
    } finally {
      setPending(false);
    }
  };

  const onOpenChange = (next: boolean) => {
    if (!next) {
      waiter.current?.cancel(new Error('Confirmation cancelled. Nothing was changed.'));
      waiter.current = null;
    }
    setOpen(next);
  };

  return (
    <ReauthContext.Provider value={withReauth}>
      {props.children}
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        title="Confirm it’s you"
        description="For your security, sensitive changes need a recent sign-in. Nothing has been changed yet."
      >
        <form className="grid gap-4" onSubmit={(e) => void onSubmit(e)} noValidate>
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
          {needsCode && (
            <FormField
              label="6-digit authenticator code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              value={code}
              onChange={(e) => {
                setCode(e.target.value.replace(/\D/g, ''));
              }}
            />
          )}
          {error !== null && <InlineAlert tone="error" title={error} />}
          <Button
            type="submit"
            pending={pending}
            disabled={password === '' || (needsCode && code.length !== 6)}
          >
            Confirm and continue
          </Button>
        </form>
      </Dialog>
    </ReauthContext.Provider>
  );
}

export function useReauth(): Run {
  const value = useContext(ReauthContext);
  if (value === null) throw new Error('useReauth must be used inside <ReauthProvider>');
  return value;
}
