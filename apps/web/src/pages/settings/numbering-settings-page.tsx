import {
  DOCUMENT_TYPES,
  Sequence,
  dataEnvelope,
  documentNumberProblem,
  formatDocumentNumber,
} from '@billing/validation';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { type SubmitEvent, useState } from 'react';
import { z } from 'zod';
import { Button } from '../../components/ui/button.js';
import { Card } from '../../components/ui/card.js';
import { Dialog } from '../../components/ui/dialog.js';
import { EmptyState } from '../../components/ui/empty-state.js';
import { FormField } from '../../components/ui/form-field.js';
import { InlineAlert } from '../../components/ui/inline-alert.js';
import { NoticeBanner } from '../../components/ui/notice-banner.js';
import { PageHeader, ScreenMeta } from '../../components/ui/page-header.js';
import { SelectField } from '../../components/ui/select-field.js';
import { Skeleton } from '../../components/ui/skeleton.js';
import { describeError, fieldErrors } from '../../lib/errors.js';
import { financialYearOf, todayInIndia } from '../../lib/format.js';
import { useAction } from '../../lib/use-action.js';
import { useApi } from '../../lib/use-api.js';
import { ReadinessPanel, SETTINGS_KEYS, SettingsNav, useRegistrations } from './settings-shared.js';

type SequenceDto = z.infer<typeof Sequence>;
type DocType = (typeof DOCUMENT_TYPES)[number];

export const DOC_LABELS: Record<DocType, string> = {
  INVOICE: 'Invoice',
  CREDIT_NOTE: 'Credit note',
  RECEIPT: 'Receipt',
  QUOTATION: 'Quotation',
};

/**
 * The number a sequence would print, and what is wrong with it if anything. The
 * longest number is checked (the padding is filled), so a prefix that is fine today
 * can't overflow 16 characters later in the year.
 */
export function previewNumber(prefix: string, padding: number, nextValue: number) {
  const next = formatDocumentNumber(prefix, nextValue, padding);
  const problem = documentNumberProblem(prefix, Math.max(nextValue, 10 ** (padding - 1)), padding);
  return { next, problem };
}

/** S-17 Numbering (IMP-10/IMP-08): GST-safe number sequences; numbers only move forward. */
export function NumberingSettingsPage() {
  const call = useApi();
  const [editing, setEditing] = useState<{ sequence?: SequenceDto } | null>(null);
  const action = useAction({ invalidate: SETTINGS_KEYS, reauth: true });
  const registrations = useRegistrations();
  const sequences = useQuery({
    queryKey: ['settings', 'sequences'],
    queryFn: async () =>
      (await call('/settings/sequences', { schema: dataEnvelope(z.array(Sequence)) })).data,
  });
  const approved = (registrations.data ?? []).filter((r) => r.status === 'APPROVED');
  const errors = fieldErrors(action.error);
  const dialogError =
    action.error !== null && Object.keys(errors).length === 0 ? action.errorNotice() : null;

  return (
    <>
      <PageHeader
        title="Numbering settings"
        meta={
          <ScreenMeta id="S-17">
            How document numbers look. GST allows at most 16 characters: letters, digits, - and /.
          </ScreenMeta>
        }
        action={
          <Button
            disabled={approved.length === 0}
            onClick={() => {
              action.reset();
              setEditing({});
            }}
          >
            <Plus aria-hidden="true" />
            Add sequence
          </Button>
        }
      />
      <SettingsNav />
      <ReadinessPanel />
      {editing === null && <NoticeBanner notice={action.notice ?? action.errorNotice()} />}
      {registrations.isSuccess && approved.length === 0 && (
        <InlineAlert tone="info" title="Approve a tax registration first" className="mb-4">
          Number sequences belong to an approved registration and a financial year.
        </InlineAlert>
      )}

      {sequences.isPending && <Skeleton className="h-40 w-full" />}
      {sequences.isError && (
        <InlineAlert tone="error" title="Sequences could not be loaded">
          {describeError(sequences.error)}
        </InlineAlert>
      )}
      {sequences.data?.length === 0 && <EmptyState title="No number sequences yet" />}
      {sequences.data !== undefined && sequences.data.length > 0 && (
        <Card>
          <div
            role="region"
            aria-label="Sequences table"
            tabIndex={0}
            className="relative overflow-x-auto"
          >
            <table className="w-full min-w-[560px] text-left">
              <thead className="text-caption text-muted-foreground">
                <tr>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Document
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Registration
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Year
                  </th>
                  <th scope="col" className="py-2 pr-3 font-medium">
                    Next number
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {sequences.data.map((s) => (
                  <tr key={s.id} className="border-t border-border">
                    <td className="py-3 pr-3">{DOC_LABELS[s.documentType]}</td>
                    <td className="py-3 pr-3">{s.registrationLabel}</td>
                    <td className="py-3 pr-3">{s.financialYear}</td>
                    <td className="py-3 pr-3 font-mono">{s.nextNumber}</td>
                    <td className="py-3 text-right">
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-label={`Edit ${DOC_LABELS[s.documentType]} ${s.financialYear} ${s.registrationLabel}`}
                        onClick={() => {
                          action.reset();
                          setEditing({ sequence: s });
                        }}
                      >
                        Edit
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {editing !== null && (
        <Dialog
          open
          onOpenChange={(o) => {
            if (!o) setEditing(null);
          }}
          title={editing.sequence === undefined ? 'Add number sequence' : 'Edit number sequence'}
          description={
            editing.sequence === undefined
              ? 'Each registration needs its own sequence per document type and financial year.'
              : 'The next number can only move forward: numbers are never reused.'
          }
        >
          <NoticeBanner notice={dialogError} />
          <SequenceForm
            sequence={editing.sequence}
            registrations={approved}
            pending={action.pending}
            errors={errors}
            onSubmit={(body) => {
              const s = editing.sequence;
              void action
                .run(async () => {
                  const res = await call(
                    s === undefined ? '/settings/sequences' : `/settings/sequences/${s.id}`,
                    {
                      method: s === undefined ? 'POST' : 'PATCH',
                      body:
                        s === undefined
                          ? body
                          : {
                              prefix: body.prefix,
                              padding: body.padding,
                              nextValue: body.nextValue,
                              expectedRevision: s.revision,
                            },
                      schema: dataEnvelope(Sequence),
                    },
                  );
                  return `Saved. The next number will be ${res.data.nextNumber}.`;
                })
                .then((ok) => {
                  if (ok) setEditing(null);
                });
            }}
          />
        </Dialog>
      )}
    </>
  );
}

interface SequenceBody {
  registrationId: string;
  documentType: DocType;
  financialYear: string;
  prefix: string;
  padding: number;
  nextValue: number;
}

function SequenceForm(props: {
  sequence: SequenceDto | undefined;
  registrations: readonly { id: string; label: string }[];
  pending: boolean;
  errors: Record<string, string>;
  onSubmit: (body: SequenceBody) => void;
}) {
  const s = props.sequence;
  const fy = financialYearOf(todayInIndia());
  const [registrationId, setRegistrationId] = useState(
    s?.registrationId ?? props.registrations[0]?.id ?? '',
  );
  const [documentType, setDocumentType] = useState<DocType>(s?.documentType ?? 'INVOICE');
  const [year, setYear] = useState(s?.financialYear ?? fy);
  const [prefix, setPrefix] = useState(s?.prefix ?? `INV/${fy.slice(2)}/`);
  const [padding, setPadding] = useState(String(s?.padding ?? 4));
  const [next, setNext] = useState(String(s?.nextValue ?? 1));
  const pad = Number(padding);
  const value = Number(next);
  const valid =
    Number.isInteger(pad) && pad >= 1 && pad <= 10 && Number.isInteger(value) && value >= 1;
  const preview = valid ? previewNumber(prefix.trim(), pad, value) : null;
  const backwards = s !== undefined && valid && value < s.nextValue;
  const e = props.errors;

  return (
    <form
      className="grid gap-4"
      noValidate
      onSubmit={(ev: SubmitEvent) => {
        ev.preventDefault();
        props.onSubmit({
          registrationId,
          documentType,
          financialYear: year.trim(),
          prefix: prefix.trim(),
          padding: pad,
          nextValue: value,
        });
      }}
    >
      {s === undefined && (
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label="Registration"
            options={props.registrations.map((r) => ({ value: r.id, label: r.label }))}
            value={registrationId}
            onChange={(ev) => {
              setRegistrationId(ev.target.value);
            }}
          />
          <SelectField
            label="Document type"
            options={DOCUMENT_TYPES.map((d) => ({ value: d, label: DOC_LABELS[d] }))}
            value={documentType}
            onChange={(ev) => {
              setDocumentType(ev.target.value as DocType);
            }}
          />
          <FormField
            label="Financial year"
            hint="April to March, e.g. 2026-27"
            required
            value={year}
            error={e.financialYear}
            onChange={(ev) => {
              setYear(ev.target.value);
            }}
          />
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-3">
        <FormField
          label="Prefix"
          spellCheck={false}
          value={prefix}
          error={e.prefix}
          onChange={(ev) => {
            setPrefix(ev.target.value);
          }}
        />
        <FormField
          label="Digits"
          type="number"
          min={1}
          max={10}
          value={padding}
          error={e.padding}
          onChange={(ev) => {
            setPadding(ev.target.value);
          }}
        />
        <FormField
          label="Next number"
          type="number"
          min={s?.nextValue ?? 1}
          value={next}
          error={
            backwards
              ? `Can’t go below ${String(s.nextValue)}: numbers are never reused.`
              : e.nextValue
          }
          onChange={(ev) => {
            setNext(ev.target.value);
          }}
        />
      </div>
      <div
        role="status"
        aria-live="polite"
        className="rounded-[var(--radius-panel)] bg-neutral-bg p-3"
      >
        {preview === null ? (
          <span className="text-muted-foreground">
            Enter the digits and next number to see a preview.
          </span>
        ) : (
          <>
            <span className="text-muted-foreground">Next number: </span>
            <span className="font-mono font-semibold">{preview.next}</span>
            {preview.problem !== null && (
              <span className="block text-destructive">{preview.problem}</span>
            )}
          </>
        )}
      </div>
      <Button
        type="submit"
        pending={props.pending}
        disabled={
          preview === null || preview.problem !== null || backwards || registrationId === ''
        }
      >
        Save sequence
      </Button>
    </form>
  );
}
