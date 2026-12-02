import { type InputHTMLAttributes, useId } from 'react';

/** Native checkbox with its label as the click target (44px row on touch). */
export function CheckboxField({
  label,
  hint,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { label: string; hint?: string }) {
  const id = useId();
  return (
    <div className="flex items-start gap-2 max-md:min-h-11">
      <input
        id={id}
        type="checkbox"
        className="mt-1 size-4 accent-[var(--color-primary)]"
        {...props}
      />
      <label htmlFor={id} className="text-label">
        <span className="font-medium">{label}</span>
        {hint !== undefined && (
          <span className="block text-caption text-muted-foreground">{hint}</span>
        )}
      </label>
    </div>
  );
}
