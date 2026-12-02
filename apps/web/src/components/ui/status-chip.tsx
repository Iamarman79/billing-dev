import type { ReactNode } from 'react';
import { cn } from '../../lib/cn.js';

export type StatusTone = 'neutral' | 'success' | 'attention' | 'error' | 'info';

const TONES: Record<StatusTone, string> = {
  neutral: 'bg-neutral-bg text-foreground',
  success: 'bg-success-bg text-success',
  attention: 'bg-warning-bg text-warning',
  error: 'bg-destructive-bg text-destructive',
  info: 'bg-info-bg text-info',
};

/** StatusChip (UX-04): always carries text; colour is never the only signal. */
export function StatusChip(props: { tone: StatusTone; children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-[var(--radius-control)] px-2 py-0.5 text-caption font-medium',
        TONES[props.tone],
        props.className,
      )}
    >
      {props.children}
    </span>
  );
}
