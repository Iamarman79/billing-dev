import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn.js';

export type AlertTone = 'info' | 'success' | 'warning' | 'error';

const STYLE: Record<AlertTone, { box: string; Icon: typeof Info; label: string }> = {
  info: { box: 'border-info/30 bg-info-bg text-info', Icon: Info, label: 'Information' },
  success: {
    box: 'border-success/30 bg-success-bg text-success',
    Icon: CheckCircle2,
    label: 'Success',
  },
  warning: {
    box: 'border-warning/30 bg-warning-bg text-warning',
    Icon: AlertTriangle,
    label: 'Warning',
  },
  error: {
    box: 'border-destructive/30 bg-destructive-bg text-destructive',
    Icon: XCircle,
    label: 'Error',
  },
};

/**
 * InlineAlert (UX-04): persistent, not a transient toast, for anything financial.
 * Errors use role="alert"; others are polite status messages.
 */
export function InlineAlert(props: {
  tone: AlertTone;
  title: string;
  children?: ReactNode;
  className?: string;
}) {
  const { box, Icon, label } = STYLE[props.tone];
  return (
    <div
      role={props.tone === 'error' ? 'alert' : 'status'}
      className={cn('flex gap-3 rounded-[var(--radius-panel)] border p-4', box, props.className)}
    >
      <Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
      <div className="min-w-0">
        <p className="font-semibold">
          <span className="sr-only">{label}: </span>
          {props.title}
        </p>
        {props.children !== undefined && (
          <div className="mt-1 text-foreground">{props.children}</div>
        )}
      </div>
    </div>
  );
}
