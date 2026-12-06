import { InvoiceDraft, dataEnvelope } from '@billing/validation';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useSession } from '../../app/session.js';
import { Button } from '../../components/ui/button.js';
import { Card, CardTitle } from '../../components/ui/card.js';
import { InlineAlert } from '../../components/ui/inline-alert.js';
import { NoticeBanner } from '../../components/ui/notice-banner.js';
import { PageHeader, ScreenMeta } from '../../components/ui/page-header.js';
import { Skeleton } from '../../components/ui/skeleton.js';
import { describeError } from '../../lib/errors.js';
import { useAction } from '../../lib/use-action.js';
import { useApi } from '../../lib/use-api.js';
import { ReasonDialog } from './invoice-detail-page.js';
import { InvoiceView, StatusChips, useInvoice } from './invoice-shared.js';

/**
 * S-09 Review (IMP-20; SR-06.1): approve the exact revision shown, or return it with a
 * reason. Maker-checker (D03 #4): the person who prepared it cannot approve it (the API
 * enforces this; the screen explains it up front).
 */
export function InvoiceReviewPage() {
  const { invoiceId = '' } = useParams();
  const call = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { session } = useSession();
  const invoice = useInvoice(invoiceId);
  const action = useAction({ invalidate: [['invoices']] });
  const [returning, setReturning] = useState(false);

  if (invoice.isPending)
    return (
      <>
        <PageHeader
          title="Review invoice"
          meta={<ScreenMeta id="S-09">Approve or return.</ScreenMeta>}
        />
        <Skeleton className="h-96 w-full" />
      </>
    );
  if (invoice.isError)
    return (
      <>
        <PageHeader
          title="Review invoice"
          meta={<ScreenMeta id="S-09">Approve or return.</ScreenMeta>}
        />
        <InlineAlert tone="error" title="This invoice could not be loaded">
          {describeError(invoice.error)}
        </InlineAlert>
      </>
    );
  const inv = invoice.data;
  const me = session?.user.id;
  const preparedByMe = me !== undefined && (me === inv.createdBy || me === inv.submittedBy?.id);
  const act = (path: 'approve' | 'return', body: object, message: string) => {
    void action
      .run(async () => {
        const res = await call(`/invoices/${invoiceId}/${path}`, {
          method: 'POST',
          body,
          schema: dataEnvelope(InvoiceDraft),
        });
        queryClient.setQueryData(['invoices', 'detail', invoiceId], res.data);
        return message;
      })
      .then((ok) => {
        if (ok) void navigate(`/invoices/${invoiceId}`);
      });
  };

  return (
    <>
      <PageHeader
        title="Review invoice"
        meta={
          <span className="flex flex-wrap items-center gap-3">
            <ScreenMeta id="S-09">Revision {inv.revision}</ScreenMeta>
            <StatusChips invoice={inv} />
          </span>
        }
      />
      {!returning && <NoticeBanner notice={action.errorNotice()} />}
      {inv.state !== 'PENDING_APPROVAL' ? (
        <InlineAlert tone="info" title="Nothing to review" className="mb-4">
          This invoice is not awaiting approval.{' '}
          <Link className="underline" to={`/invoices/${inv.id}`}>
            Open it
          </Link>
        </InlineAlert>
      ) : (
        <Card className="mb-6">
          <CardTitle>Decision</CardTitle>
          <p className="mt-1 text-muted-foreground">
            Submitted by {inv.submittedBy?.name ?? 'someone'}. Approving binds exactly what is shown
            below (revision {inv.revision}).
          </p>
          {preparedByMe && (
            <InlineAlert tone="warning" title="You prepared this invoice" className="mt-3">
              Another Finance or Administrator user must approve it. You can still return it with a
              reason.
            </InlineAlert>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              pending={action.pending}
              disabled={preparedByMe}
              onClick={() => {
                act('approve', { expectedRevision: inv.revision }, 'Invoice approved.');
              }}
            >
              Approve
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                action.reset();
                setReturning(true);
              }}
            >
              Return with a reason
            </Button>
          </div>
        </Card>
      )}
      <InvoiceView invoice={inv} />
      <ReasonDialog
        open={returning}
        title="Return to the preparer?"
        description="It goes back to draft with your reason, which they see in the history."
        button="Return to draft"
        pending={action.pending}
        notice={action.errorNotice()}
        onClose={() => {
          setReturning(false);
        }}
        onSubmit={(reason) => {
          act('return', { expectedRevision: inv.revision, reason }, 'Returned to draft.');
        }}
      />
    </>
  );
}
