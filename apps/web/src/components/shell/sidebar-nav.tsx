import { NavLink } from 'react-router';
import { NAV_GROUPS, type Role, type Screen, canAccess } from '../../app/screens.js';
import { cn } from '../../lib/cn.js';
import { NAV_ICONS } from './nav-icons.js';

/**
 * Grouped navigation (UXD §06 wireframe A). Shows only screens in the release scope
 * that the current role may open ("hide unauthorized controls").
 */
export function SidebarNav(props: {
  screens: readonly Screen[];
  role: Role;
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  const visible = props.screens.filter((s) => s.nav !== undefined && canAccess(s, props.role));
  return (
    <nav aria-label="Main" className="flex flex-col gap-4 p-3">
      {NAV_GROUPS.map((group) => {
        const items = visible.filter((s) => s.nav?.group === group);
        if (items.length === 0) return null;
        const headingId = `nav-${group.toLowerCase()}`;
        return (
          <div key={group}>
            <h2
              id={headingId}
              className={cn(
                'px-3 pb-1 text-caption font-semibold text-muted-foreground',
                props.collapsed === true && 'sr-only',
              )}
            >
              {group}
            </h2>
            <ul aria-labelledby={headingId} className="flex flex-col gap-0.5">
              {items.map((screen) => {
                const nav = screen.nav;
                if (nav === undefined) return null;
                const Icon = NAV_ICONS[nav.icon];
                return (
                  <li key={screen.path}>
                    <NavLink
                      to={screen.path}
                      onClick={props.onNavigate}
                      title={props.collapsed === true ? nav.label : undefined}
                      className={({ isActive }) =>
                        cn(
                          'flex min-h-10 items-center gap-3 rounded-[var(--radius-control)] px-3 text-label font-medium text-foreground hover:bg-neutral-bg max-md:min-h-11',
                          isActive && 'bg-info-bg text-info',
                          props.collapsed === true && 'justify-center px-0',
                        )
                      }
                    >
                      <Icon aria-hidden="true" className="size-5 shrink-0" />
                      <span className={cn(props.collapsed === true && 'sr-only')}>{nav.label}</span>
                    </NavLink>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}
