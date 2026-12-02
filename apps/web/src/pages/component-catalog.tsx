import { Plus, Trash2 } from 'lucide-react';
import { Button } from '../components/ui/button.js';
import { Card, CardTitle } from '../components/ui/card.js';
import { EmptyState } from '../components/ui/empty-state.js';
import { FormField } from '../components/ui/form-field.js';
import { InlineAlert } from '../components/ui/inline-alert.js';
import { PageHeader } from '../components/ui/page-header.js';
import { Skeleton } from '../components/ui/skeleton.js';
import { StatusChip } from '../components/ui/status-chip.js';

/**
 * Component catalogue (UX-04: "isolated component catalog … for visual review; do not
 * add a runtime dependency"). Development builds only: /dev/components.
 */
export function ComponentCatalog() {
  return (
    <>
      <PageHeader title="Component catalogue" meta="Development only · IMP-04 · UX-04" />
      <div className="grid gap-6">
        <Card>
          <CardTitle>Buttons</CardTitle>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button>
              <Plus aria-hidden="true" />
              Save draft
            </Button>
            <Button variant="secondary">Cancel</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="destructive">
              <Trash2 aria-hidden="true" />
              Archive client
            </Button>
            <Button pending>Saving…</Button>
            <Button disabled>Disabled</Button>
            <Button size="sm">Small</Button>
            <Button size="lg">Large</Button>
          </div>
        </Card>
        <Card>
          <CardTitle>Status chips</CardTitle>
          <div className="mt-3 flex flex-wrap gap-2">
            <StatusChip tone="neutral">Draft</StatusChip>
            <StatusChip tone="info">Queued</StatusChip>
            <StatusChip tone="success">Paid</StatusChip>
            <StatusChip tone="attention">Overdue</StatusChip>
            <StatusChip tone="error">PDF failed</StatusChip>
          </div>
        </Card>
        <Card>
          <CardTitle>Inline alerts</CardTitle>
          <div className="mt-3 grid gap-3">
            <InlineAlert tone="info" title="Checking invoice status. Do not issue again." />
            <InlineAlert tone="success" title="Draft saved" />
            <InlineAlert tone="warning" title="This draft changed since you opened it.">
              Load the latest revision and review the differences.
            </InlineAlert>
            <InlineAlert tone="error" title="Payment could not be recorded">
              Nothing was saved. Request ID shown for support.
            </InlineAlert>
          </div>
        </Card>
        <Card>
          <CardTitle>Form fields</CardTitle>
          <div className="mt-3 grid max-w-md gap-4">
            <FormField label="Client name" required hint="As it appears on invoices." />
            <FormField
              label="Unit price (INR)"
              inputMode="decimal"
              defaultValue="10000.0.0"
              error="Enter an amount like 10000.00"
            />
          </div>
        </Card>
        <Card>
          <CardTitle>Empty and loading</CardTitle>
          <div className="mt-3 grid gap-3">
            <EmptyState title="No invoices yet">Create your first draft to get started.</EmptyState>
            <Skeleton className="h-10 w-full" />
          </div>
        </Card>
      </div>
    </>
  );
}
