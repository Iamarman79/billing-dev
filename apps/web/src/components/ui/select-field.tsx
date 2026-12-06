import { type SelectHTMLAttributes, useId } from 'react';
import { cn } from '../../lib/cn.js';

/** Native select with a visible label (keyboard and screen-reader friendly by default). */
export function SelectField({
  label,
  options,
  className,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & {
  label: string;
  options: readonly { value: string; label: string }[];
}) {
  const id = useId();
  return (
    <div className={cn('flex min-w-0 max-w-full flex-col gap-1', className)}>
      <label htmlFor={id} className="text-label font-medium">
        {label}
      </label>
      <select
        id={id}
        // w-full + min-w-0: a native select is otherwise as wide as its longest option.
        className="h-10 w-full min-w-0 rounded-[var(--radius-control)] border border-input-border bg-surface px-3 text-body max-md:min-h-11 max-md:text-base"
        {...props}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}
