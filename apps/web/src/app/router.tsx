import {
  EditQuotePage,
  NewQuotePage,
  QuoteDetailPage,
  QuotesPage,
} from '../pages/quotes/quotes-page.js';
import {
  EditRecurringPage,
  NewRecurringPage,
  RecurringDetailPage,
  RecurringPage,
} from '../pages/recurring/recurring-page.js';
import {
  CreditNoteDetailPage,
  CreditNotesPage,
  NewCreditNotePage,
} from '../pages/credits/credit-notes-page.js';
import { type ReactNode, useEffect } from 'react';
import { Navigate, type RouteObject, useLocation } from 'react-router';
import { AppShell } from '../components/shell/app-shell.js';
import { DashboardPage } from '../pages/dashboard-page.js';
import { ActivityPage } from '../pages/activity-page.js';
import { ClientDetailPage } from '../pages/clients/client-detail-page.js';
import { InvoiceDetailPage } from '../pages/invoices/invoice-detail-page.js';
import { InvoiceEditorPage, NewInvoicePage } from '../pages/invoices/invoice-editor-page.js';
import { InvoiceReviewPage } from '../pages/invoices/invoice-review-page.js';
import { InvoicesPage } from '../pages/invoices/invoices-page.js';
import {
  PaymentDetailPage,
  PaymentsPage,
  RecordPaymentPage,
} from '../pages/payments/payments-page.js';
import { ClientsPage } from '../pages/clients/clients-page.js';
import { ServicesPage } from '../pages/services/services-page.js';
import { CompanySettingsPage } from '../pages/settings/company-settings-page.js';
import { NumberingSettingsPage } from '../pages/settings/numbering-settings-page.js';
import { TaxSettingsPage } from '../pages/settings/tax-settings-page.js';
import { TemplateSettingsPage } from '../pages/settings/template-settings-page.js';
import { InvitePage } from '../pages/invite-page.js';
import { MfaPage } from '../pages/mfa-page.js';
import { RecoverPage } from '../pages/recover-page.js';
import { ReportsPage } from '../pages/reports/reports-page.js';
import { TeamPage } from '../pages/team-page.js';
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
  const { session, status, signedOut } = useSession();
  const location = useLocation();
  if (status === 'loading') {
    return (
      <p role="status" className="p-6 text-muted-foreground">
        Loading…
      </p>
    );
  }
  if (status === 'needsMfa') {
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={`/mfa?next=${encodeURIComponent(next)}`} replace />;
  }
  if (session === null || status === 'signedOut') {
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
  const { status } = useSession();
  const location = useLocation();
  useDocumentTitle('Sign in');
  // Already signed in (including right after signing in): continue to the requested page.
  const next = safeNext(new URLSearchParams(location.search).get('next'));
  if (status === 'signedIn') return <Navigate to={next} replace />;
  if (status === 'needsMfa')
    return <Navigate to={`/mfa?next=${encodeURIComponent(next)}`} replace />;
  return <LoginPage />;
}

/** Real screens delivered so far; everything else is a placeholder. */
function screenElement(screen: Screen): ReactNode {
  if (screen.id === 'S-03') return <DashboardPage screen={screen} />;
  if (screen.id === 'S-15') return <TeamPage />;
  if (screen.id === 'S-16') return <ActivityPage />;
  const page = REAL_SCREENS[screen.path];
  if (page !== undefined) return page();
  return <ScreenPlaceholder screen={screen} />;
}

/** Routes with a delivered screen (IMP-10); the rest render ScreenPlaceholder. */
const REAL_SCREENS: Record<string, () => ReactNode> = {
  '/quotations': () => <QuotesPage />,
  '/quotations/new': () => <NewQuotePage />,
  '/quotations/:quoteId': () => <QuoteDetailPage />,
  '/quotations/:quoteId/edit': () => <EditQuotePage />,
  '/reports': () => <ReportsPage />,
  '/recurring': () => <RecurringPage />,
  '/recurring/new': () => <NewRecurringPage />,
  '/recurring/:scheduleId': () => <RecurringDetailPage />,
  '/recurring/:scheduleId/edit': () => <EditRecurringPage />,
  '/credit-notes': () => <CreditNotesPage />,
  '/credit-notes/new': () => <NewCreditNotePage />,
  '/credit-notes/:creditNoteId': () => <CreditNoteDetailPage />,
  '/payments': () => <PaymentsPage />,
  '/payments/new': () => <RecordPaymentPage />,
  '/payments/:paymentId': () => <PaymentDetailPage />,
  '/settings/template': () => <TemplateSettingsPage />,
  '/invoices': () => <InvoicesPage />,
  '/invoices/new': () => <NewInvoicePage />,
  '/invoices/:invoiceId/edit': () => <InvoiceEditorPage />,
  '/invoices/:invoiceId/review': () => <InvoiceReviewPage />,
  '/invoices/:invoiceId': () => <InvoiceDetailPage />,
  '/clients': () => <ClientsPage />,
  '/clients/:clientId': () => <ClientDetailPage />,
  '/services': () => <ServicesPage />,
  '/settings/company': () => <CompanySettingsPage />,
  '/settings/tax': () => <TaxSettingsPage />,
  '/settings/numbering': () => <NumberingSettingsPage />,
};

export const deliveredPaths: ReadonlySet<string> = new Set(Object.keys(REAL_SCREENS));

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
          {screen.path === '/invite' ? <InvitePage /> : <RecoverPage />}
        </PublicRoute>
      ),
    })),
    {
      path: '/mfa',
      element: (
        <PublicRoute title="Two-step verification">
          <MfaPage />
        </PublicRoute>
      ),
    },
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
          element: <RequireRole screen={screen}>{screenElement(screen)}</RequireRole>,
        })),
        ...(options.devRoutes ?? []),
        { path: '*', element: <NotFoundRoute /> },
      ],
    },
  ];
}
