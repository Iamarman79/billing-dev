import { DownloadLink, InvoiceDraft, dataEnvelope } from '@billing/validation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Download } from 'lucide-react';
import { type SubmitEvent, useState } from 'react';
import { Link, useParams } from 'react-router';
import { z } from 'zod';
import { hasPermission } from '../../app/permissions.js';
import { RELEASE_SCOPE } from '../../app/release.js';
import { useSession } from '../../app/session.js';
import { Button } from '../../components/ui/button.js';
import { Dialog } from '../../components/ui/dialog.js';
import { FormField } from '../../components/ui/form-field.js';
import { InlineAlert } from '../../components/ui/inline-alert.js';
import { NoticeBanner } from '../../components/ui/notice-banner.js';
import { PageHeader, ScreenMeta } from '../../components/ui/page-header.js';
import { Skeleton } from '../../components/ui/skeleton.js';
import { API_BASE } from '../../lib/api.js';
import { describeError } from '../../lib/errors.js';
import { useAction } from '../../lib/use-action.js';
import { useApi } from '../../lib/use-api.js';
import { type Invoice, InvoiceView, StatusChips } from './invoice-shared.js';

type Dialogs = 'issue' | 'reopen' | 'cancel' | 'discard' | null;

/** Polls while background work (IRP or PDF) is in progress. */
export function useLiveInvoice(id: string) {
  const call = useApi();
  return useQuery({
    queryKey: ['invoices', 'detail', id],
    queryFn: async () =>
      (await call(`/invoices/${id}`, { schema: dataEnvelope(InvoiceDraft) })).data,
    refetchInterval: (q) => {
      const inv = q.state.data;
      const busy =
        inv?.state === 'STATUTORY_PENDING' ||
        inv?.pdf?.status === 'QUEUED' ||
        inv?.pdf?.status === 'PROCESSING';
      return busy ? 3000 : false;
    },
  });
}

/** S-10 Invoice details (IMP-20; SR-06/07): status dimensions, actions, private download. */
export function InvoiceDetailPage() {
  const { invoiceId = '' } = useParams();
  const call = useApi();
  const queryClient = useQueryClient();
  const { session } = useSession();
  const can = (p: string) => hasPermission(session, p);
  const invoice = useLiveInvoice(invoiceId);
  const [dialog, setDialog] = useState<Dialogs>(null);
  const action = useAction({ invalidate: [['invoices']] });
  const [issueKey, setIssueKey] = useState(() => crypto.randomUUID());

  if (invoice.isPending)
    return (
      <>
        <PageHeader
          title="Invoice details"
          meta={<ScreenMeta id="S-10">An invoice and its history.</ScreenMeta>}
        />
        <Skeleton className="h-96 w-full" />
      </>
    );
  if (invoice.isError)
    return (
      <>
        <PageHeader
          title="Invoice details"
          meta={<ScreenMeta id="S-10">An invoice and its history.</ScreenMeta>}
        />
        <InlineAlert tone="error" title="This invoice could not be loaded">
          {describeError(invoice.error)}
        </InlineAlert>
      </>
    );
  const inv = invoice.data;
  const run = (message: string, fn: () => Promise<Invoice>) => {
    void action
      .run(async () => {
        const updated = await fn();
        queryClient.setQueryData(['invoices', 'detail', invoiceId], updated);
        return message;
      })
      .then((ok) => {
        if (ok) setDialog(null);
      });
  };
  const command = (path: string, body: object, key?: string) =>
    call(`/invoices/${invoiceId}/${path}`, {
      method: 'POST',
      body,
      ...(key === undefined ? {} : { headers: { 'Idempotency-Key': key } }),
      schema: dataEnvelope(InvoiceDraft),
    }).then((r) => r.data);

  const download = () => {
    const pdf = inv.pdf;
    if (pdf === null) return;
    void action.run(async () => {
      const link = await call(`/documents/${pdf.documentId}/link`, {
        method: 'POST',
        schema: dataEnvelope(DownloadLink),
      });
      window.location.assign(`${API_BASE}${link.data.url}`);
      return 'Download started.';
    });
  };
  const regenerate = () => {
    void action.run(async () => {
      await call(`/invoices/${invoiceId}/documents/regenerate`, {
        method: 'POST',
        schema: dataEnvelope(z.strictObject({ generation: z.int() })),
      });
      await invoice.refetch();
      return 'The PDF is being generated again.';
    });
  };

  return (
    <>
      <p className="mb-2">
        <Link
          className="inline-flex items-center gap-1 text-caption text-muted-foreground hover:underline"
          to="/invoices"
        >
          <ArrowLeft aria-hidden="true" className="size-4" /> All invoices
        </Link>
      </p>
      <PageHeader
        title={inv.number ?? (inv.state === 'DRAFT' ? 'Draft invoice' : 'Invoice')}
        meta={
          <span className="flex flex-wrap items-center gap-3">
            <ScreenMeta id="S-10">Revision {inv.revision}</ScreenMeta>
            <StatusChips invoice={inv} />
          </span>
        }
        action={
          <div className="flex flex-wrap gap-2">
            {inv.state === 'DRAFT' && can('invoice.create') && (
              <Button asChild>
                <Link to={`/invoices/${inv.id}/edit`}>Edit draft</Link>
              </Button>
            )}
            {inv.state === 'PENDING_APPROVAL' && can('invoice.approve') && (
              <Button asChild>
                <Link to={`/invoices/${inv.id}/review`}>Review</Link>
              </Button>
            )}
            {inv.state === 'APPROVED' && can('invoice.issue') && (
              <Button
                onClick={() => {
                  action.reset();
                  setIssueKey(crypto.randomUUID());
                  setDialog('issue');
                }}
              >
                Issue invoice
              </Button>
            )}
            {inv.state === 'APPROVED' && can('invoice.approve') && (
              <Button
                variant="secondary"
                onClick={() => {
                  action.reset();
                  setDialog('reopen');
                }}
              >
                Reopen for editing
              </Button>
            )}
            {inv.state === 'ISSUED' && RELEASE_SCOPE === 'v1' && can('credit.manage') && (
              <Button asChild variant="secondary">
                <Link to={`/credit-notes/new?invoiceId=${inv.id}`}>Create credit note</Link>
              </Button>
            )}
            {inv.pdf?.status === 'READY' && (
              <Button variant="secondary" onClick={download}>
                <Download aria-hidden="true" />
                Download PDF
              </Button>
            )}
            {inv.pdf?.status === 'FAILED' && can('invoice.issue') && (
              <Button variant="secondary" onClick={regenerate}>
                Generate PDF again
              </Button>
            )}
            {inv.state === 'ISSUED' && inv.registration === null && can('invoice.cancel') && (
              <Button
                variant="secondary"
                onClick={() => {
                  action.reset();
                  setDialog('cancel');
                }}
              >
                Cancel invoice
              </Button>
            )}
            {(inv.state === 'DRAFT' ||
              inv.state === 'PENDING_APPROVAL' ||
              inv.state === 'APPROVED') &&
              can('invoice.discard') && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    action.reset();
                    setDialog('discard');
                  }}
                >
                  Delete invoice
                </Button>
              )}
          </div>
        }
      />
      {dialog === null && <NoticeBanner notice={action.notice ?? action.errorNotice()} />}
      {inv.state === 'STATUTORY_PENDING' && (
        <InlineAlert
          tone={
            inv.registration?.status === 'REJECTED' || inv.registration?.status === 'UNKNOWN'
              ? 'warning'
              : 'info'
          }
          title={
            inv.registration?.status === 'REJECTED'
              ? 'The IRP rejected this invoice: Finance must review it'
              : inv.registration?.status === 'UNKNOWN'
                ? 'The IRP did not confirm yet: it will be checked before any retry'
                : 'Registering with the IRP'
          }
          className="mb-4"
        >
          The number is reserved. The PDF is created only after registration is confirmed.
        </InlineAlert>
      )}
      {inv.pdf?.status === 'FAILED' && (
        <InlineAlert tone="warning" title="The PDF could not be generated" className="mb-4">
          The invoice itself is issued and unchanged. Generating again uses the same snapshot and
          number.
        </InlineAlert>
      )}
      <InvoiceView invoice={inv} />

      <Dialog
        open={dialog === 'issue'}
        onOpenChange={(o) => {
          if (!o) setDialog(null);
        }}
        title="Issue this invoice?"
        description="It receives the next official number and is frozen. This can't be undone; later corrections need a credit note."
      >
        <NoticeBanner notice={action.errorNotice()} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              setDialog(null);
            }}
          >
            Not yet
          </Button>
          <Button
            pending={action.pending}
            onClick={() => {
              run('Invoice issued.', () =>
                command('issue', { expectedRevision: inv.revision }, issueKey),
              );
            }}
          >
            Issue invoice
          </Button>
        </div>
      </Dialog>

      <ReasonDialog
        open={dialog === 'reopen'}
        title="Reopen for editing?"
        description="The approval is withdrawn. After changes, the invoice must be submitted and approved again."
        button="Reopen"
        pending={action.pending}
        notice={action.errorNotice()}
        onClose={() => {
          setDialog(null);
        }}
        onSubmit={(reason) => {
          run('Reopened for editing.', () =>
            command('reopen', { expectedRevision: inv.revision, reason }),
          );
        }}
      />
      <ReasonDialog
        open={dialog === 'cancel'}
        title={`Cancel ${inv.number ?? 'this invoice'}?`}
        description="Allowed only shortly after issue (currently 24 hours, pending finance approval). The number is kept as void and never reused. After that, use a credit note."
        button="Cancel invoice"
        destructive
        pending={action.pending}
        notice={action.errorNotice()}
        onClose={() => {
          setDialog(null);
        }}
        onSubmit={(reason) => {
          run('Invoice cancelled.', () =>
            command('cancel', { expectedRevision: inv.revision, reason }, crypto.randomUUID()),
          );
        }}
      />
      <ReasonDialog
        open={dialog === 'discard'}
        title="Delete this invoice?"
        description="It was never issued, so no invoice number is used. It disappears from the invoice list; its history is kept for the audit log."
        button="Delete invoice"
        destructive
        pending={action.pending}
        notice={action.errorNotice()}
        onClose={() => {
          setDialog(null);
        }}
        onSubmit={(reason) => {
          run('Invoice deleted.', () =>
            command('discard', { expectedRevision: inv.revision, reason }),
          );
        }}
      />
    </>
  );
}

export function ReasonDialog(props: {
  open: boolean;
  title: string;
  description: string;
  button: string;
  destructive?: boolean;
  pending: boolean;
  notice: ReturnType<ReturnType<typeof useAction>['errorNotice']>;
  onClose: () => void;
  onSubmit: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  return (
    <Dialog
      open={props.open}
      onOpenChange={(o) => {
        if (!o) props.onClose();
      }}
      title={props.title}
      description={props.description}
    >
      <NoticeBanner notice={props.notice} />
      <form
        className="grid gap-4"
        noValidate
        onSubmit={(e: SubmitEvent) => {
          e.preventDefault();
          props.onSubmit(reason.trim());
        }}
      >
        <FormField
          label="Reason"
          hint="Recorded in the history and activity log."
          required
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
          }}
        />
        <Button
          type="submit"
          variant={props.destructive === true ? 'destructive' : 'primary'}
          pending={props.pending}
          disabled={reason.trim().length < 3}
        >
          {props.button}
        </Button>
      </form>
    </Dialog>
  );
}
