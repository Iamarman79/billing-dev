import { type ReactNode, useEffect } from 'react';
import { Navigate, type RouteObject, useLocation } from 'react-router';
import { AppShell } from '../components/shell/app-shell.js';
import { DashboardPage } from '../pages/dashboard-page.js';
import { EntryPlaceholder } from '../pages/entry-placeholder.js';
import { ForbiddenPage, NotFoundPage } from '../pages/forbidden-page.js';
import { LoginPage, safeNext } from '../pages/login-page.js';
import { ScreenPlaceholder } from '../pages/screen-placeholder.js';
import { SystemStatusPage } from '../pages/system-status.js';
import { type ReleaseScope, type Screen, canAccess, screensInScope } from './screens.js';
import { useSession } from './session.js';

function useDocumentTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} · Invoice & Billing`;
  }, [title]);
}

/** Route guard 1: a session is required; otherwise go to sign-in and come back after. */
export function RequireSession(props: { children: ReactNode }) {
  const { session, signedOut } = useSession();
  const location = useLocation();
  if (session === null) {
    if (signedOut) return <Navigate to="/login" replace />;
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />;
  }
  return props.children;
}

/** Route guard 2: the role must be allowed for this screen; otherwise "Access denied". */
export function RequireRole(props: { screen: Screen; children: ReactNode }) {
  const { session } = useSession();
  const allowed = canAccess(props.screen, session?.role);
  useDocumentTitle(allowed ? props.screen.title : 'Access denied');
  return allowed ? props.children : <ForbiddenPage />;
}

function PublicRoute(props: { title: string; children: ReactNode }) {
  useDocumentTitle(props.title);
  return props.children;
}

function LoginRoute() {
  const { session } = useSession();
  const location = useLocation();
  useDocumentTitle('Sign in');
  // Already signed in (including right after signing in): continue to the requested page.
  const next = safeNext(new URLSearchParams(location.search).get('next'));
  return session === null ? <LoginPage /> : <Navigate to={next} replace />;
}

function NotFoundRoute() {
  useDocumentTitle('Page not found');
  return <NotFoundPage />;
}

/** All routes for a release scope (IMP-04). P1 screens outside the scope do not exist. */
export function buildRoutes(
  scope: ReleaseScope,
  options: { devRoutes?: RouteObject[] } = {},
): RouteObject[] {
  const screens = screensInScope(scope);
  const publicScreens = screens.filter((s) => s.access === 'public' && s.id !== 'S-01');
  const protectedScreens = screens.filter((s) => s.access !== 'public');

  return [
    { path: '/login', element: <LoginRoute /> },
    ...publicScreens.map((screen) => ({
      path: screen.path,
      element: (
        <PublicRoute title={screen.title}>
          <EntryPlaceholder screen={screen} />
        </PublicRoute>
      ),
    })),
    {
      path: '/system-status',
      element: (
        <PublicRoute title="System status">
          <SystemStatusPage />
        </PublicRoute>
      ),
    },
    {
      element: (
        <RequireSession>
          <AppShell />
        </RequireSession>
      ),
      children: [
        { index: true, element: <Navigate to="/dashboard" replace /> },
        { path: '/settings', element: <Navigate to="/settings/company" replace /> },
        ...protectedScreens.map((screen) => ({
          path: screen.path,
          element: (
            <RequireRole screen={screen}>
              {screen.id === 'S-03' ? (
                <DashboardPage screen={screen} />
              ) : (
                <ScreenPlaceholder screen={screen} />
              )}
            </RequireRole>
          ),
        })),
        ...(options.devRoutes ?? []),
        { path: '*', element: <NotFoundRoute /> },
      ],
    },
  ];
}
