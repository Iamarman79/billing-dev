import type { ReactNode } from 'react';

/** Centered 400px layout for entry screens (UXD §06: S-01/S-02). No financial data. */
export function PublicLayout(props: { children: ReactNode }) {
  return (
    <main id="main" className="grid min-h-dvh place-items-center bg-background px-4 py-10">
      <div className="w-full max-w-[400px]">
        <div className="mb-6 flex items-center gap-2 font-semibold">
          <span
            aria-hidden="true"
            className="grid size-8 place-items-center rounded-[var(--radius-control)] bg-primary text-primary-foreground"
          >
            IB
          </span>
          Invoice &amp; Billing
        </div>
        {props.children}
      </div>
    </main>
  );
}
