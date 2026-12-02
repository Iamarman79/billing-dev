import { Me } from '@billing/validation';
import { useQueryClient } from '@tanstack/react-query';
import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { z } from 'zod';
import { ApiRequestError, apiRequest } from '../lib/api.js';
import { auth } from '../lib/supabase.js';
import type { Role } from './screens.js';

/**
 * Client session (IMP-07). Real sign-in uses Supabase Auth; the API is the authority
 * on role, permissions and MFA state (`GET /api/v1/me`), re-read on every sign-in.
 *
 * Development builds may also sign in as a **synthetic fixture user** (screens only;
 * the API rejects it). That code sits behind `import.meta.env.DEV`, so production
 * bundles do not contain it (asserted by `pnpm check:bundle`).
 */
export interface Session {
  readonly user: { readonly id: string; readonly name: string; readonly email: string };
  readonly role: Role;
  readonly kind: 'fixture' | 'authenticated';
  readonly permissions: readonly string[];
  readonly mfa: { readonly required: boolean; readonly verified: boolean };
}

/** signedIn = full access; needsMfa = password OK but the role requires a second factor. */
export type AuthStatus = 'loading' | 'signedOut' | 'needsMfa' | 'signedIn';

interface SessionContextValue {
  readonly status: AuthStatus;
  readonly session: Session | null;
  /** True after an explicit sign-out (no "return to" page for the next person). */
  readonly signedOut: boolean;
  /** One-shot, in memory only: the shell moves focus to the page title once after sign-in. */
  readonly consumeJustSignedIn: () => boolean;
  readonly signInWithFixture: (role: Role) => void;
  /** Re-reads /me after an authentication change and returns the resulting status. */
  readonly refresh: () => Promise<AuthStatus>;
  readonly getAccessToken: () => Promise<string | null>;
  readonly signOut: () => Promise<void>;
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
      email: `${role.toLowerCase()}@test.invalid`,
    },
    role,
    kind: 'fixture',
    permissions: [],
    mfa: { required: false, verified: false },
  };
}

function storedFixture(): Session | null {
  if (!FIXTURE_SESSIONS_ENABLED || typeof sessionStorage === 'undefined') return null;
  const stored = sessionStorage.getItem(FIXTURE_STORAGE_KEY);
  return stored === 'ADMIN' || stored === 'FINANCE' || stored === 'STAFF' || stored === 'VIEWER'
    ? fixtureSession(stored)
    : null;
}

export const MeEnvelope = z.object({ data: Me, requestId: z.string() });

export function sessionFromMe(me: z.infer<typeof Me>): Session {
  return {
    user: { id: me.user.id, name: me.user.displayName, email: me.user.email },
    role: me.role,
    kind: 'authenticated',
    permissions: me.permissions,
    mfa: me.mfa,
  };
}

export function SessionProvider(props: { children: ReactNode; initial?: Session | null }) {
  const queryClient = useQueryClient();
  const [initial] = useState(() => (props.initial !== undefined ? props.initial : storedFixture()));
  const [session, setSession] = useState<Session | null>(initial);
  const [status, setStatus] = useState<AuthStatus>(() => {
    if (initial !== null) return 'signedIn';
    return props.initial === null || auth === null ? 'signedOut' : 'loading';
  });
  const [signedOut, setSignedOut] = useState(false);
  const justSignedIn = useRef(false);

  const consumeJustSignedIn = useCallback(() => {
    const value = justSignedIn.current;
    justSignedIn.current = false;
    return value;
  }, []);

  const getAccessToken = useCallback(async () => {
    if (auth === null) return null;
    const { data } = await auth.getSession();
    return data.session?.access_token ?? null;
  }, []);

  const refresh = useCallback(async (): Promise<AuthStatus> => {
    const token = await getAccessToken();
    if (token === null) {
      setSession(null);
      setStatus('signedOut');
      return 'signedOut';
    }
    try {
      const me = (await apiRequest('/me', { token, schema: MeEnvelope })).data;
      const nextStatus: AuthStatus = me.mfa.required && !me.mfa.verified ? 'needsMfa' : 'signedIn';
      setSession(sessionFromMe(me));
      setStatus(nextStatus);
      if (nextStatus === 'signedIn') {
        setSignedOut(false);
        justSignedIn.current = true;
      }
      return nextStatus;
    } catch (error) {
      // 401: a valid provider account but no active internal user (not yet invited,
      // or deactivated). Same answer either way.
      if (error instanceof ApiRequestError && error.status === 401) {
        setSession(null);
        setStatus('signedOut');
        return 'signedOut';
      }
      throw error;
    }
  }, [getAccessToken]);

  // Restore a real session on page load and follow sign-outs from other code paths.
  useEffect(() => {
    if (auth === null || initial !== null || props.initial !== undefined) return;
    const client = auth;
    let active = true;
    // Async restore on mount: state is set after awaiting the provider, not synchronously.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh()
      .catch(() => {
        if (active) setStatus('signedOut');
      })
      .finally(() => {
        justSignedIn.current = false; // a page load is not a fresh sign-in
      });
    const { data } = client.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT' && active) {
        setSession(null);
        setStatus('signedOut');
      }
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, [initial, props.initial, refresh]);

  const signInWithFixture = useCallback((role: Role) => {
    if (!FIXTURE_SESSIONS_ENABLED) return;
    sessionStorage.setItem(FIXTURE_STORAGE_KEY, role);
    setSignedOut(false);
    justSignedIn.current = true;
    setSession(fixtureSession(role));
    setStatus('signedIn');
  }, []);

  const signOut = useCallback(async () => {
    if (FIXTURE_SESSIONS_ENABLED && typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(FIXTURE_STORAGE_KEY);
    }
    // Clear protected server-state cache on sign-out (UXD §13).
    queryClient.clear();
    setSignedOut(true);
    setSession(null);
    setStatus('signedOut');
    if (auth !== null) await auth.signOut({ scope: 'local' }).catch(() => undefined);
  }, [queryClient]);

  const value = useMemo(
    () => ({
      status,
      session,
      signedOut,
      consumeJustSignedIn,
      signInWithFixture,
      refresh,
      getAccessToken,
      signOut,
    }),
    [
      status,
      session,
      signedOut,
      consumeJustSignedIn,
      signInWithFixture,
      refresh,
      getAccessToken,
      signOut,
    ],
  );
  return <SessionContext.Provider value={value}>{props.children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (value === null) throw new Error('useSession must be used inside <SessionProvider>');
  return value;
}
