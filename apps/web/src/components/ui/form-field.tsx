import { type InputHTMLAttributes, useId } from 'react';
import { cn } from '../../lib/cn.js';

export interface FormFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  readonly label: string;
  readonly hint?: string | undefined;
  readonly error?: string | undefined;
}

/**
 * FormField (UX-04): label above input, never placeholder-only; hint and error are
 * linked with aria-describedby; invalid state is announced, not only coloured.
 */
export function FormField({ label, hint, error, className, required, ...props }: FormFieldProps) {
  const id = useId();
  const hintId = hint === undefined ? undefined : `${id}-hint`;
  const errorId = error === undefined ? undefined : `${id}-error`;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <label htmlFor={id} className="text-label font-medium">
        {label}
        {required === true && <span className="text-muted-foreground"> (required)</span>}
      </label>
      <input
        id={id}
        required={required}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={describedBy}
        className={cn(
          'h-10 rounded-[var(--radius-control)] border border-input-border bg-surface px-3 text-body max-md:min-h-11 max-md:text-base',
          error !== undefined && 'border-destructive',
        )}
        {...props}
      />
      {hint !== undefined && (
        <p id={hintId} className="text-caption text-muted-foreground">
          {hint}
        </p>
      )}
      {error !== undefined && (
        <p id={errorId} className="text-caption text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
