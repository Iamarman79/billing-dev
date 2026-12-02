import * as RadixDialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { Button } from './button.js';

/**
 * Dialog (UX-04): focus is trapped while open and restored to the trigger on close;
 * Escape closes. Use for confirmations of consequential actions (UXD §13 microcopy).
 */
export function Dialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string | undefined;
  children: ReactNode;
}) {
  // Controlled dialogs opened from table buttons have no Radix trigger, so remember what
  // had focus and return there on close (WCAG 2.4.3). If it is gone (e.g. the row
  // changed), fall back to the page title.
  const returnTo = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (props.open && document.activeElement instanceof HTMLElement)
      returnTo.current = document.activeElement;
  }, [props.open]);
  return (
    <RadixDialog.Root open={props.open} onOpenChange={props.onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-40 bg-foreground/40" />
        <RadixDialog.Content
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target =
              returnTo.current?.isConnected === true
                ? returnTo.current
                : document.getElementById('page-title');
            target?.focus();
          }}
          className="fixed top-1/2 left-1/2 z-50 max-h-[90dvh] w-[calc(100vw-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[var(--radius-dialog)] bg-surface p-6 shadow-[var(--shadow-popover)]"
        >
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <RadixDialog.Title className="text-h2 font-semibold">{props.title}</RadixDialog.Title>
              {props.description === undefined ? (
                <RadixDialog.Description className="sr-only">{props.title}</RadixDialog.Description>
              ) : (
                <RadixDialog.Description className="mt-1 text-muted-foreground">
                  {props.description}
                </RadixDialog.Description>
              )}
            </div>
            <RadixDialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label="Close">
                <X aria-hidden="true" />
              </Button>
            </RadixDialog.Close>
          </div>
          {props.children}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
