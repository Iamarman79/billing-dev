/**
 * Screen inventory S-01–S-17 (WFD-003 routes; UXD-004 §06–10). Single source for the
 * router, navigation and tests (IMP-04).
 *
 * Access here only decides what the UI shows ("hide unauthorized controls", UX-01).
 * The API enforces every permission independently (TR-12); this table is a convenience
 * mirror and must never be the only control. Role mapping follows TRD-002 TR-12 and
 * UXD §10 and is PROVISIONAL until product decision D03 (record visibility) is made.
 */

export const ROLES = ['ADMIN', 'FINANCE', 'STAFF', 'VIEWER'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: 'Administrator',
  FINANCE: 'Finance',
  STAFF: 'Staff',
  VIEWER: 'Viewer',
};

export type NavGroup = 'Overview' | 'Sales' | 'Directory' | 'Management';
export type Phase = 'P0' | 'P1';
export type IconName =
  | 'dashboard'
  | 'quotes'
  | 'invoices'
  | 'recurring'
  | 'payments'
  | 'credits'
  | 'clients'
  | 'services'
  | 'reports'
  | 'team'
  | 'audit'
  | 'settings';

export interface Screen {
  /** WFD screen ID; several routes may share one (e.g. S-02, S-08, S-17). */
  readonly id: `S-${string}`;
  readonly path: string;
  readonly title: string;
  readonly summary: string;
  /** `public` screens need no session; otherwise the roles that may open it. */
  readonly access: 'public' | readonly Role[];
  /** P1 screens are hidden in the MVP release scope (UXD §10). */
  readonly phase: Phase;
  /** Task that delivers the real screen. */
  readonly deliveredBy: string;
  readonly nav?: { readonly group: NavGroup; readonly label: string; readonly icon: IconName };
}

const ALL: readonly Role[] = ROLES;
const EDITORS: readonly Role[] = ['ADMIN', 'FINANCE', 'STAFF'];
const FINANCE: readonly Role[] = ['ADMIN', 'FINANCE'];
const ADMIN: readonly Role[] = ['ADMIN'];

export const SCREENS: readonly Screen[] = [
  {
    id: 'S-01',
    path: '/login',
    title: 'Sign in',
    summary: 'Invite-only sign-in with MFA where configured. No public sign-up.',
    access: 'public',
    phase: 'P0',
    deliveredBy: 'IMP-07',
  },
  {
    id: 'S-02',
    path: '/invite',
    title: 'Accept invitation',
    summary: 'Validate the invitation, set credentials and verify identity.',
    access: 'public',
    phase: 'P0',
    deliveredBy: 'IMP-07',
  },
  {
    id: 'S-02',
    path: '/recover',
    title: 'Recover access',
    summary: 'Reset credentials without revealing whether an account exists.',
    access: 'public',
    phase: 'P0',
    deliveredBy: 'IMP-07',
  },
  {
    id: 'S-03',
    path: '/dashboard',
    title: 'Dashboard',
    summary:
      'Billed, collected, outstanding and overdue figures, approval queues and recent invoices.',
    access: ALL,
    phase: 'P0',
    deliveredBy: 'IMP-23',
    nav: { group: 'Overview', label: 'Dashboard', icon: 'dashboard' },
  },
  {
    id: 'S-06',
    path: '/quotations',
    title: 'Quotations',
    summary:
      'Quotes by status, client and validity; record acceptance and convert once to a draft.',
    access: EDITORS,
    phase: 'P1',
    deliveredBy: 'IMP-29',
    nav: { group: 'Sales', label: 'Quotes', icon: 'quotes' },
  },
  {
    id: 'S-06',
    path: '/quotations/new',
    title: 'New quotation',
    summary: 'Prepare a quotation for a client.',
    access: EDITORS,
    phase: 'P1',
    deliveredBy: 'IMP-29',
  },
  {
    id: 'S-06',
    path: '/quotations/:quoteId',
    title: 'Quotation',
    summary: 'A quotation, its revisions, acceptance and conversion.',
    access: EDITORS,
    phase: 'P1',
    deliveredBy: 'IMP-29',
  },
  {
    id: 'S-06',
    path: '/quotations/:quoteId/edit',
    title: 'Change quotation',
    summary: 'Edit a draft or revise a shared quotation.',
    access: EDITORS,
    phase: 'P1',
    deliveredBy: 'IMP-29',
  },
  {
    id: 'S-07',
    path: '/invoices',
    title: 'Invoices',
    summary: 'Search and filter invoices by date, currency, document and collection state.',
    access: ALL,
    phase: 'P0',
    deliveredBy: 'IMP-15',
    nav: { group: 'Sales', label: 'Invoices', icon: 'invoices' },
  },
  {
    id: 'S-08',
    path: '/invoices/new',
    title: 'New invoice',
    summary: 'Draft editor with server-calculated totals and a live preview.',
    access: EDITORS,
    phase: 'P0',
    deliveredBy: 'IMP-15',
  },
  {
    id: 'S-08',
    path: '/invoices/:invoiceId/edit',
    title: 'Edit invoice',
    summary: 'Draft editor with autosave, revision checks and conflict recovery.',
    access: EDITORS,
    phase: 'P0',
    deliveredBy: 'IMP-15',
  },
  {
    id: 'S-09',
    path: '/invoices/:invoiceId/review',
    title: 'Review invoice',
    summary: 'Finance review: approve the exact revision or return it with a reason.',
    access: FINANCE,
    phase: 'P0',
    deliveredBy: 'IMP-20',
  },
  {
    id: 'S-10',
    path: '/invoices/:invoiceId',
    title: 'Invoice details',
    summary: 'Issued invoice, document, delivery and payment status as separate dimensions.',
    access: ALL,
    phase: 'P0',
    deliveredBy: 'IMP-20',
  },
  {
    id: 'S-13',
    path: '/recurring',
    title: 'Recurring invoices',
    summary: 'Schedules, next run dates and generated drafts. Never issues automatically.',
    access: FINANCE,
    phase: 'P1',
    deliveredBy: 'IMP-32',
    nav: { group: 'Sales', label: 'Recurring', icon: 'recurring' },
  },
  {
    id: 'S-13',
    path: '/recurring/new',
    title: 'New recurring schedule',
    summary: 'Set up a schedule that prepares draft invoices.',
    access: FINANCE,
    phase: 'P1',
    deliveredBy: 'IMP-32',
  },
  {
    id: 'S-13',
    path: '/recurring/:scheduleId',
    title: 'Recurring schedule',
    summary: 'A schedule, its next dates, generated drafts and runs needing review.',
    access: FINANCE,
    phase: 'P1',
    deliveredBy: 'IMP-32',
  },
  {
    id: 'S-13',
    path: '/recurring/:scheduleId/edit',
    title: 'Change recurring schedule',
    summary: 'Edit a draft or paused schedule.',
    access: FINANCE,
    phase: 'P1',
    deliveredBy: 'IMP-32',
  },
  {
    id: 'S-11',
    path: '/payments',
    title: 'Payments',
    summary: 'Record, allocate and reverse payments against invoices.',
    access: FINANCE,
    phase: 'P0',
    deliveredBy: 'IMP-22',
    nav: { group: 'Sales', label: 'Payments', icon: 'payments' },
  },
  {
    id: 'S-11',
    path: '/payments/new',
    title: 'Record payment',
    summary: 'Record money received and apply it to open invoices.',
    access: FINANCE,
    phase: 'P0',
    deliveredBy: 'IMP-22',
  },
  {
    id: 'S-11',
    path: '/payments/:paymentId',
    title: 'Payment',
    summary: 'A recorded payment, its allocations and reversal.',
    access: FINANCE,
    phase: 'P0',
    deliveredBy: 'IMP-22',
  },
  {
    id: 'S-12',
    path: '/credit-notes',
    title: 'Credit notes',
    summary: 'Credit notes within approved caps, linked to the original invoice.',
    access: FINANCE,
    phase: 'P1',
    deliveredBy: 'IMP-27',
    nav: { group: 'Sales', label: 'Credits', icon: 'credits' },
  },
  {
    id: 'S-12',
    path: '/credit-notes/new',
    title: 'New credit note',
    summary: 'Credit lines of an issued invoice within what remains.',
    access: FINANCE,
    phase: 'P1',
    deliveredBy: 'IMP-27',
  },
  {
    id: 'S-12',
    path: '/credit-notes/:creditNoteId',
    title: 'Credit note',
    summary: 'A credit note, its approval, issue and application.',
    access: FINANCE,
    phase: 'P1',
    deliveredBy: 'IMP-27',
  },
  {
    id: 'S-04',
    path: '/clients',
    title: 'Clients',
    summary: 'Client directory with contacts, addresses, tax IDs and history.',
    access: ALL,
    phase: 'P0',
    deliveredBy: 'IMP-10',
    nav: { group: 'Directory', label: 'Clients', icon: 'clients' },
  },
  {
    id: 'S-04',
    path: '/clients/:clientId',
    title: 'Client details',
    summary: 'Contacts, addresses, tax details and archive state for one client.',
    access: ALL,
    phase: 'P0',
    deliveredBy: 'IMP-10',
  },
  {
    id: 'S-05',
    path: '/services',
    title: 'Services',
    summary: 'Service catalogue with rates, units, SAC/HSN codes and tax profiles.',
    access: ALL,
    phase: 'P0',
    deliveredBy: 'IMP-10',
    nav: { group: 'Directory', label: 'Services', icon: 'services' },
  },
  {
    id: 'S-14',
    path: '/reports',
    title: 'Reports',
    summary: 'Receivables, tax and currency reports with drill-down and export.',
    access: ['ADMIN', 'FINANCE', 'VIEWER'],
    phase: 'P1',
    deliveredBy: 'IMP-35',
    nav: { group: 'Management', label: 'Reports', icon: 'reports' },
  },
  {
    id: 'S-15',
    path: '/team',
    title: 'Team',
    summary: 'Members, roles and invitations; the last administrator is protected.',
    access: ADMIN,
    phase: 'P0',
    deliveredBy: 'IMP-07',
    nav: { group: 'Management', label: 'Team', icon: 'team' },
  },
  {
    id: 'S-16',
    path: '/audit',
    title: 'Activity',
    summary: 'Read-only audit trail filtered by actor, entity, date and action.',
    access: ADMIN,
    phase: 'P0',
    deliveredBy: 'IMP-07',
    nav: { group: 'Management', label: 'Activity', icon: 'audit' },
  },
  {
    id: 'S-17',
    path: '/settings/company',
    title: 'Company settings',
    summary: 'Legal entity, registrations, logo and bank details (versioned).',
    access: ADMIN,
    phase: 'P0',
    deliveredBy: 'IMP-10',
    nav: { group: 'Management', label: 'Settings', icon: 'settings' },
  },
  {
    id: 'S-17',
    path: '/settings/tax',
    title: 'Tax and currencies',
    summary:
      'GST registrations (draft, approved, retired) and the currencies you invoice in. Exchange-rate sources arrive with multi-currency invoicing.',
    access: ADMIN,
    phase: 'P0',
    deliveredBy: 'IMP-10',
  },
  {
    id: 'S-17',
    path: '/settings/numbering',
    title: 'Numbering settings',
    summary: 'Document number sequences per registration and financial year.',
    access: ADMIN,
    phase: 'P0',
    deliveredBy: 'IMP-10',
  },
  {
    id: 'S-17',
    path: '/settings/template',
    title: 'Invoice template',
    summary: 'Logo, accent colour, footer and optional sections of invoice PDFs (versioned).',
    access: ADMIN,
    phase: 'P0',
    deliveredBy: 'IMP-19',
  },
  {
    id: 'S-17',
    path: '/settings/notifications',
    title: 'Notification settings',
    summary: 'Sender, reminders and delivery options.',
    access: ADMIN,
    phase: 'P1',
    deliveredBy: 'IMP-33',
  },
];

export const NAV_GROUPS: readonly NavGroup[] = ['Overview', 'Sales', 'Directory', 'Management'];

export type ReleaseScope = 'mvp' | 'v1';

/** Screens shipped in a release scope: MVP hides P1 routes entirely (UXD §10). */
export function screensInScope(scope: ReleaseScope): readonly Screen[] {
  return SCREENS.filter((s) => scope === 'v1' || s.phase === 'P0');
}

export function canAccess(screen: Screen, role: Role | undefined): boolean {
  if (screen.access === 'public') return true;
  return role !== undefined && screen.access.includes(role);
}
