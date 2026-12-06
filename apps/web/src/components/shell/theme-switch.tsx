import { Monitor, Moon, Sun } from 'lucide-react';
import { type ThemePreference, setThemePreference, useThemePreference } from '../../app/theme.js';
import { cn } from '../../lib/cn.js';

const CHOICES: { value: ThemePreference; label: string; Icon: typeof Sun }[] = [
  { value: 'light', label: 'Light theme', Icon: Sun },
  { value: 'dark', label: 'Dark theme', Icon: Moon },
  { value: 'system', label: 'Use the system theme', Icon: Monitor },
];

/**
 * Three-way theme switch (a radio group, keyboard and screen-reader friendly). `large`
 * gives 44px touch targets (used in the mobile navigation drawer).
 */
export function ThemeSwitch(props: { className?: string; large?: boolean }) {
  const current = useThemePreference();
  return (
    <div
      role="radiogroup"
      aria-label="Colour theme"
      className={cn(
        'flex rounded-[var(--radius-control)] border border-border p-0.5',
        props.className,
      )}
    >
      {CHOICES.map(({ value, label, Icon }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={current === value}
          aria-label={label}
          title={label}
          onClick={() => {
            setThemePreference(value);
          }}
          className={cn(
            'inline-flex items-center justify-center rounded-[calc(var(--radius-control)-2px)]',
            props.large === true ? 'size-11' : 'size-8',
            current === value
              ? 'bg-neutral-bg text-foreground'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          <Icon aria-hidden="true" className="size-4" />
        </button>
      ))}
    </div>
  );
}
