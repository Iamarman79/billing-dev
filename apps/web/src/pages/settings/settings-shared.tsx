import { Readiness, TaxRegistration, dataEnvelope } from '@billing/validation';
import { useQuery } from '@tanstack/react-query';
import { NavLink } from 'react-router';
import { z } from 'zod';
import { InlineAlert } from '../../components/ui/inline-alert.js';
import { cn } from '../../lib/cn.js';
import { useApi } from '../../lib/use-api.js';

const SECTIONS = [
  { to: '/settings/company', label: 'Company' },
  { to: '/settings/tax', label: 'Tax and currencies' },
  { to: '/settings/numbering', label: 'Numbering' },
  { to: '/settings/template', label: 'Invoice template' },
];

/** Section navigation shared by the S-17 settings screens. */
export function SettingsNav() {
  return (
    <nav
      aria-label="Settings sections"
      className="mb-6 flex flex-wrap gap-2 border-b border-border"
    >
      {SECTIONS.map((s) => (
        <NavLink
          key={s.to}
          to={s.to}
          className={({ isActive }) =>
            cn(
              '-mb-px border-b-2 px-3 py-2 text-label font-medium max-md:min-h-11',
              isActive
                ? 'border-primary text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )
          }
        >
          {s.label}
        </NavLink>
      ))}
    </nav>
  );
}

export function useReadiness() {
  const call = useApi();
  return useQuery({
    queryKey: ['settings', 'readiness'],
    queryFn: async () =>
      (await call('/settings/readiness', { schema: dataEnvelope(Readiness) })).data,
  });
}

export function useRegistrations() {
  const call = useApi();
  return useQuery({
    queryKey: ['settings', 'registrations'],
    queryFn: async () =>
      (await call('/settings/registrations', { schema: dataEnvelope(z.array(TaxRegistration)) }))
        .data,
  });
}

/** "Ready to issue invoices" or the list of what still blocks it, with links to fix. */
export function ReadinessPanel() {
  const readiness = useReadiness();
  if (readiness.data === undefined) return null;
  if (readiness.data.ready)
    return (
      <InlineAlert tone="success" title="Ready to issue invoices" className="mb-6">
        Company details, an approved tax registration and invoice numbering are in place.
      </InlineAlert>
    );
  return (
    <InlineAlert tone="warning" title="Invoices can’t be issued yet" className="mb-6">
      <ul className="list-disc pl-5">
        {readiness.data.blockers.map((b) => (
          <li key={b.code}>
            {b.message}{' '}
            <NavLink className="underline" to={b.fixAt}>
              Fix this
            </NavLink>
          </li>
        ))}
      </ul>
    </InlineAlert>
  );
}

/** Every settings change refreshes readiness too. */
export const SETTINGS_KEYS = [['settings'], ['currencies']] as const;
