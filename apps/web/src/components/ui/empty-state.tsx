import type { ReactNode } from 'react';

/** Empty / not-yet-available state (UX-13). Never stands in for a failed request. */
export function EmptyState(props: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-[var(--radius-panel)] border border-dashed border-input-border bg-surface p-6">
      <p className="text-h3 font-semibold">{props.title}</p>
      {props.children !== undefined && (
        <div className="text-muted-foreground">{props.children}</div>
      )}
      {props.action}
    </div>
  );
}
