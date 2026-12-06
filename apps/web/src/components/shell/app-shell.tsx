import * as Dialog from '@radix-ui/react-dialog';
import { LogOut, Menu, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link, Outlet, useLocation } from 'react-router';
import { RELEASE_SCOPE } from '../../app/release.js';
import { ROLE_LABELS, screensInScope } from '../../app/screens.js';
import { useSession } from '../../app/session.js';
import { useUiStore } from '../../app/ui-store.js';
import { cn } from '../../lib/cn.js';
import { Button } from '../ui/button.js';
import { ThemeSwitch } from './theme-switch.js';
import { StatusChip } from '../ui/status-chip.js';
import { SidebarNav } from './sidebar-nav.js';

const APP_ENV = import.meta.env.VITE_APP_ENV ?? (import.meta.env.DEV ? 'development' : '');

/**
 * Application shell (UXD §06 wireframe A; UX-11/12): skip link, 64px header with user
 * menu, 240px sidebar (collapsible to 64px) at ≥1024px, focus-trapped drawer below.
 */
export function AppShell() {
  const { session, signOut, consumeJustSignedIn } = useSession();
  const location = useLocation();
  const { mobileNavOpen, setMobileNavOpen, sidebarCollapsed, toggleSidebar } = useUiStore();
  const screens = screensInScope(RELEASE_SCOPE);
  const previousPath = useRef(location.pathname);

  // Move focus to the page title after client-side navigation (and right after
  // signing in), so keyboard and screen-reader users land on and hear the new page.
  // A full page load keeps the browser's natural order: the first Tab hits the skip link.
  // (Compares paths rather than counting renders: React StrictMode runs effects twice.)
  useEffect(() => {
    const cameFromSignIn = consumeJustSignedIn();
    const navigated = previousPath.current !== location.pathname;
    previousPath.current = location.pathname;
    if (navigated || cameFromSignIn) document.getElementById('page-title')?.focus();
  }, [location.pathname, consumeJustSignedIn]);

  if (session === null) return null;

  const onSignOut = () => {
    // The session guard sends the user to a plain /login (no "return to" page).
    void signOut();
  };

  return (
    <div className="min-h-dvh bg-background">
      <a
        href="#main"
        className="sr-only z-50 rounded-[var(--radius-control)] bg-surface px-4 py-2 font-medium focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to main content
      </a>

      <header className="sticky top-0 z-30 flex h-16 items-center gap-2 border-b border-border bg-surface px-3 sm:px-4">
        <Dialog.Root open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
          <Dialog.Trigger asChild>
            <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open navigation">
              <Menu aria-hidden="true" />
            </Button>
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50 lg:hidden" />
            <Dialog.Content className="fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] overflow-y-auto bg-surface shadow-[var(--shadow-popover)] lg:hidden">
              <div className="flex h-16 items-center justify-between border-b border-border px-4">
                <Dialog.Title className="text-h3 font-semibold">Navigation</Dialog.Title>
                <Dialog.Description className="sr-only">
                  Main application navigation
                </Dialog.Description>
                <Dialog.Close asChild>
                  <Button variant="ghost" size="icon" aria-label="Close navigation">
                    <X aria-hidden="true" />
                  </Button>
                </Dialog.Close>
              </div>
              <SidebarNav
                screens={screens}
                role={session.role}
                onNavigate={() => {
                  setMobileNavOpen(false);
                }}
              />
              <div className="border-t border-border p-4">
                <p className="mb-2 text-caption text-muted-foreground">Theme</p>
                <ThemeSwitch large />
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>

        <Link to="/dashboard" className="flex min-w-0 items-center gap-2 font-semibold">
          <span
            aria-hidden="true"
            className="grid size-8 shrink-0 place-items-center rounded-[var(--radius-control)] bg-primary text-primary-foreground"
          >
            IB
          </span>
          <span className="truncate max-sm:sr-only">Invoice &amp; Billing</span>
        </Link>
        {APP_ENV !== '' && APP_ENV !== 'production' && (
          <StatusChip tone="attention" className="shrink-0">
            {APP_ENV}
          </StatusChip>
        )}

        <div className="ml-auto flex min-w-0 items-center gap-2">
          <div className="min-w-0 text-right max-sm:hidden">
            <p className="truncate font-medium">{session.user.name}</p>
            <p className="text-caption text-muted-foreground">
              {ROLE_LABELS[session.role]}
              {session.kind === 'fixture' && ' · test session'}
            </p>
          </div>
          <ThemeSwitch className="max-sm:hidden" />
          <Button variant="secondary" size="sm" onClick={onSignOut}>
            <LogOut aria-hidden="true" />
            Sign out
          </Button>
        </div>
      </header>

      <div className="flex">
        <aside
          aria-label="Sidebar"
          className={cn(
            'sticky top-16 hidden h-[calc(100dvh-4rem)] shrink-0 flex-col overflow-y-auto border-r border-border bg-surface lg:flex',
            sidebarCollapsed ? 'w-16' : 'w-60',
          )}
        >
          <SidebarNav screens={screens} role={session.role} collapsed={sidebarCollapsed} />
          <div className="mt-auto border-t border-border p-3">
            <Button
              variant="ghost"
              size="sm"
              className="w-full"
              onClick={toggleSidebar}
              aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-expanded={!sidebarCollapsed}
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen aria-hidden="true" />
              ) : (
                <PanelLeftClose aria-hidden="true" />
              )}
              {!sidebarCollapsed && 'Collapse'}
            </Button>
          </div>
        </aside>

        <main
          id="main"
          tabIndex={-1}
          className="min-w-0 flex-1 px-4 py-6 outline-none md:px-6 xl:px-8"
        >
          <Outlet />
        </main>
      </div>
    </div>
  );
}
