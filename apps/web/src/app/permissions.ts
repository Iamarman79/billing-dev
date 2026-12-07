import type { Role } from './screens.js';
import type { Session } from './session.js';

/**
 * What the UI shows (UX-01 "hide unauthorized controls"). Real sessions use the
 * permissions the API returned for this user; development test users (no API access)
 * use a mirror of the seeded role grants. The API enforces every permission itself.
 */
const FIXTURE_GRANTS: Record<Role, readonly string[]> = {
  ADMIN: [
    'client.read',
    'client.manage',
    'service.read',
    'service.manage',
    'settings.manage',
    'invoice.read',
    'invoice.create',
    'invoice.submit',
    'quotation.manage',
    'invoice.approve',
    'invoice.issue',
    'invoice.cancel',
    'invoice.discard',
    'document.approveown',
    'payment.read',
    'payment.record',
    'payment.reverse',
    'credit.manage',
    'recurring.manage',
    'report.read',
    'report.export',
  ],
  FINANCE: [
    'client.read',
    'client.manage',
    'service.read',
    'service.manage',
    'invoice.read',
    'invoice.create',
    'invoice.submit',
    'quotation.manage',
    'invoice.issue',
    'payment.read',
    'payment.record',
    'payment.reverse',
    'credit.manage',
    'recurring.manage',
    'report.read',
    'report.export',
  ],
  STAFF: [
    'client.read',
    'client.manage',
    'service.read',
    'service.manage',
    'invoice.read',
    'invoice.create',
    'invoice.submit',
    'quotation.manage',
  ],
  VIEWER: ['client.read', 'service.read', 'invoice.read', 'report.read'],
};

export function hasPermission(session: Session | null, permission: string): boolean {
  if (session === null) return false;
  const granted =
    session.kind === 'authenticated' ? session.permissions : FIXTURE_GRANTS[session.role];
  return granted.includes(permission);
}
