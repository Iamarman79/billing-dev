import { useQueryClient } from '@tanstack/react-query';
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Role } from './screens.js';

/**
 * Client-side session (IMP-04 shell). Real sign-in (Supabase Auth, MFA) arrives with
 * IMP-07; until then production builds have NO way to sign in, so every protected
 * route redirects to /login.
 *
 * Development and automated tests may sign in as a **synthetic fixture user** of a
 * chosen role. That code is guarded by `import.meta.env.DEV`, so Vite removes it from
 * production bundles (asserted by a build test). Fixture sessions grant nothing on the
 * server: the API still rejects every request without a verified token.
 */
export interface Session {
  readonly user: { readonly id: string; readonly name: string };
  readonly role: Role;
  readonly kind: 'fixture' | 'authenticated';
}

interface SessionContextValue {
  readonly session: Session | null;
  /** True after an explicit sign-out (no "return to" page for the next person). */
  readonly signedOut: boolean;
  /** One-shot, in memory only: the shell moves focus to the page title once after sign-in. */
  readonly consumeJustSignedIn: () => boolean;
  readonly signInWithFixture: (role: Role) => void;
  readonly signOut: () => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

/** Fixture sign-in exists only in development/test builds. */
export const FIXTURE_SESSIONS_ENABLED = import.meta.env.DEV;

const FIXTURE_STORAGE_KEY = 'billing.fixture-role';

export function fixtureSession(role: Role): Session {
  return {
    user: {
      id: `fixture-${role.toLowerCase()}`,
      name: `Test ${role.charAt(0)}${role.slice(1).toLowerCase()}`,
    },
    role,
    kind: 'fixture',
  };
}

function initialSession(): Session | null {
  if (!FIXTURE_SESSIONS_ENABLED || typeof sessionStorage === 'undefined') return null;
  // Only the synthetic role name is kept (never tokens or user data), per tab.
  const stored = sessionStorage.getItem(FIXTURE_STORAGE_KEY);
  return stored === 'ADMIN' || stored === 'FINANCE' || stored === 'STAFF' || stored === 'VIEWER'
    ? fixtureSession(stored)
    : null;
}

export function SessionProvider(props: { children: ReactNode; initial?: Session | null }) {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<Session | null>(() => props.initial ?? initialSession());
  const [signedOut, setSignedOut] = useState(false);
  const justSignedIn = useRef(false);
  const consumeJustSignedIn = useCallback(() => {
    const value = justSignedIn.current;
    justSignedIn.current = false;
    return value;
  }, []);

  const signInWithFixture = useCallback((role: Role) => {
    if (!FIXTURE_SESSIONS_ENABLED) return;
    sessionStorage.setItem(FIXTURE_STORAGE_KEY, role);
    setSignedOut(false);
    justSignedIn.current = true;
    setSession(fixtureSession(role));
  }, []);

  const signOut = useCallback(() => {
    if (FIXTURE_SESSIONS_ENABLED && typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(FIXTURE_STORAGE_KEY);
    }
    // Clear protected server-state cache on sign-out / role change (UXD §13).
    queryClient.clear();
    setSignedOut(true);
    setSession(null);
  }, [queryClient]);

  const value = useMemo(
    () => ({ session, signedOut, consumeJustSignedIn, signInWithFixture, signOut }),
    [session, signedOut, consumeJustSignedIn, signInWithFixture, signOut],
  );
  return <SessionContext.Provider value={value}>{props.children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (value === null) throw new Error('useSession must be used inside <SessionProvider>');
  return value;
}
