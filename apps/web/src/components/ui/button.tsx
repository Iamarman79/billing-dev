import { Slot } from '@radix-ui/react-slot';
import { type VariantProps, cva } from 'class-variance-authority';
import type { ButtonHTMLAttributes } from 'react';
import { cn } from '../../lib/cn.js';

/** Button (UX-04): primary, secondary, ghost, destructive; sm/default/lg. */
export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 rounded-[var(--radius-control)] font-medium text-label transition-colors duration-150 disabled:pointer-events-none disabled:opacity-60 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-primary text-primary-foreground hover:bg-primary-hover',
        secondary: 'border border-input-border bg-surface text-foreground hover:bg-neutral-bg',
        ghost: 'text-foreground hover:bg-neutral-bg',
        destructive: 'bg-destructive text-primary-foreground hover:opacity-90',
      },
      size: {
        // 40px default; 44px touch targets on narrow viewports (UX-03 / UX-12).
        sm: 'h-9 px-3 max-md:min-h-11',
        default: 'h-10 px-4 max-md:min-h-11',
        lg: 'h-11 px-6',
        icon: 'size-10 max-md:size-11',
      },
    },
    defaultVariants: { variant: 'primary', size: 'default' },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  /** Render the child element (e.g. a router Link) with button styling. */
  readonly asChild?: boolean;
  /** Pending: disables repeat clicks but keeps the label (UX-04 contract). */
  readonly pending?: boolean;
}

export function Button({
  className,
  variant,
  size,
  asChild = false,
  pending = false,
  disabled,
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={asChild ? undefined : disabled === true || pending}
      aria-busy={pending || undefined}
      {...(asChild ? {} : { type: props.type ?? 'button' })}
      {...props}
    />
  );
}
