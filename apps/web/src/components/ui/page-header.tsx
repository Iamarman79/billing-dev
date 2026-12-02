import type { ReactNode } from 'react';

/**
 * Page title + primary action (UX-01: one primary action per screen). The H1 receives
 * focus after navigation so screen-reader users hear the new page (see AppShell).
 */
export function PageHeader(props: { title: string; meta?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 id="page-title" tabIndex={-1} className="text-h1 font-semibold outline-none">
          {props.title}
        </h1>
        {props.meta !== undefined && <div className="mt-1 text-muted-foreground">{props.meta}</div>}
      </div>
      {props.action}
    </div>
  );
}

/** Screen id + one-line purpose, as page meta (screen ids are referenced in tests/docs). */
export function ScreenMeta(props: { id: string; children: ReactNode }) {
  return (
    <span className="flex flex-wrap gap-x-2">
      <span>{props.id}</span>
      <span>{props.children}</span>
    </span>
  );
}
