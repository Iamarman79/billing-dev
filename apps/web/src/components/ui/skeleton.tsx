import { cn } from '../../lib/cn.js';

/** Loading placeholder with stable layout (UX-13). Decorative: hidden from assistive tech. */
export function Skeleton(props: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn('animate-pulse rounded-[var(--radius-control)] bg-neutral-bg', props.className)}
    />
  );
}
