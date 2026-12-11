import { Branding, LOGO_MAX_BYTES, TemplatePreview, dataEnvelope } from '@billing/validation';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { z } from 'zod';
import { Button } from '../../components/ui/button.js';
import { Card, CardTitle } from '../../components/ui/card.js';
import { CheckboxField } from '../../components/ui/checkbox-field.js';
import { FormField } from '../../components/ui/form-field.js';
import { InlineAlert } from '../../components/ui/inline-alert.js';
import { NoticeBanner } from '../../components/ui/notice-banner.js';
import { PageHeader, ScreenMeta } from '../../components/ui/page-header.js';
import { Skeleton } from '../../components/ui/skeleton.js';
import { TextareaField } from '../../components/ui/textarea-field.js';
import { describeError, fieldErrors } from '../../lib/errors.js';
import { useAction } from '../../lib/use-action.js';
import { useApi } from '../../lib/use-api.js';
import { SettingsNav } from './settings-shared.js';
import { UploadedTemplatesCard } from './uploaded-templates-card.js';

type Form = Omit<z.infer<typeof Branding>, 'version' | 'updatedAt'>;

/** S-17 Invoice template (customizable branding; versioned, applies to future invoices). */
export function TemplateSettingsPage() {
  const call = useApi();
  const current = useQuery({
    queryKey: ['settings', 'branding'],
    queryFn: async () =>
      (await call('/settings/branding', { schema: dataEnvelope(Branding) })).data,
  });
  return (
    <>
      <PageHeader
        title="Invoice template"
        meta={
          <ScreenMeta id="S-17">
            Your logo, colour and what appears on invoice PDFs. Administrators only.
          </ScreenMeta>
        }
      />
      <SettingsNav />
      {current.isPending && <Skeleton className="h-96 w-full" />}
      {current.isError && (
        <InlineAlert tone="error" title="The template settings could not be loaded">
          {describeError(current.error)}
        </InlineAlert>
      )}
      {current.data !== undefined && (
        <TemplateForm key={current.data.version ?? 0} initial={current.data} />
      )}
      <UploadedTemplatesCard />
    </>
  );
}

function TemplateForm(props: { initial: z.infer<typeof Branding> }) {
  const call = useApi();
  const action = useAction({ invalidate: [['settings', 'branding']], reauth: true });
  const { version: _v, updatedAt: _u, ...rest } = props.initial;
  const [form, setForm] = useState<Form>(rest);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<unknown>(null);
  const body = { ...form, footerText: form.footerText ?? '' };

  // Live preview, rendered by the same template the PDFs use (debounced).
  useEffect(() => {
    const t = setTimeout(() => {
      call('/settings/branding/preview', {
        method: 'POST',
        body,
        schema: dataEnvelope(TemplatePreview),
      }).then(
        (r) => {
          setPreview(r.data.html);
          setPreviewError(null);
        },
        (e: unknown) => {
          setPreviewError(e);
        },
      );
    }, 400);
    return () => {
      clearTimeout(t);
    };
    // body is derived from form
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, call]);

  const onLogo = (file: File | undefined) => {
    setLogoError(null);
    if (file === undefined) return;
    if (file.type !== 'image/svg+xml') {
      setLogoError('Choose an SVG file. PNG and JPEG are not accepted.');
      return;
    }
    if (file.size > LOGO_MAX_BYTES) {
      setLogoError('The logo must be 256 KB or smaller.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string')
        setForm((f) => ({ ...f, logoDataUrl: reader.result as string }));
    };
    reader.readAsDataURL(file);
  };
  const errors = fieldErrors(action.error);
  const logoMessage = logoError ?? errors.logoDataUrl;

  return (
    <div className="grid gap-6 lg:grid-cols-[2fr_3fr]">
      <Card className="min-w-0">
        <CardTitle>Design</CardTitle>
        <p className="mt-1 text-caption text-muted-foreground">
          {props.initial.version === null
            ? 'Using the default design.'
            : `Version ${String(props.initial.version)}. Saving creates a new version for invoices issued from now on; issued invoices keep their design.`}
        </p>
        <NoticeBanner notice={action.notice ?? action.errorNotice()} className="mt-3" />
        <form
          className="mt-4 grid min-w-0 gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void action.run(async () => {
              await call('/settings/branding', {
                method: 'PUT',
                body,
                schema: dataEnvelope(Branding),
              });
              return 'Template saved. New invoices will use it.';
            });
          }}
        >
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="accent" className="text-label font-medium">
                Accent colour
              </label>
              <input
                id="accent"
                type="color"
                className="h-10 w-16 rounded-[var(--radius-control)] border border-input-border bg-surface"
                value={form.accentColor}
                onChange={(e) => {
                  setForm((f) => ({ ...f, accentColor: e.target.value }));
                }}
              />
            </div>
            <FormField
              className="min-w-0 flex-1"
              label="Colour code"
              value={form.accentColor}
              error={errors.accentColor}
              onChange={(e) => {
                setForm((f) => ({ ...f, accentColor: e.target.value }));
              }}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="logo" className="text-label font-medium">
              Logo (static SVG, up to 256 KB)
            </label>
            <input
              id="logo"
              type="file"
              accept="image/svg+xml,.svg"
              aria-describedby={logoMessage === undefined ? undefined : 'logo-error'}
              className="w-full min-w-0 max-w-full text-body"
              onChange={(e) => {
                onLogo(e.target.files?.[0]);
              }}
            />
            {logoMessage !== undefined && (
              <p id="logo-error" className="text-caption text-destructive">
                {logoMessage}
              </p>
            )}
            {form.logoDataUrl !== null && (
              <div className="mt-2 flex items-center gap-3">
                <img
                  src={form.logoDataUrl}
                  alt="Current logo"
                  className="max-h-12 max-w-40 rounded border border-border bg-white object-contain p-1"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setForm((f) => ({ ...f, logoDataUrl: null }));
                  }}
                >
                  Remove logo
                </Button>
              </div>
            )}
          </div>
          <TextareaField
            label="Footer text (optional)"
            hint="E.g. payment terms or a thank-you line. Printed at the end of every invoice."
            value={form.footerText ?? ''}
            error={errors.footerText}
            onChange={(e) => {
              setForm((f) => ({ ...f, footerText: e.target.value }));
            }}
          />
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-label font-semibold">Show on invoices</legend>
            <CheckboxField
              label="SAC/HSN codes under each line"
              checked={form.showSacHsn}
              onChange={(e) => {
                setForm((f) => ({ ...f, showSacHsn: e.target.checked }));
              }}
            />
            <CheckboxField
              label="Tax summary"
              checked={form.showTaxSummary}
              onChange={(e) => {
                setForm((f) => ({ ...f, showTaxSummary: e.target.checked }));
              }}
            />
            <CheckboxField
              label="Bank / payment details"
              checked={form.showBank}
              onChange={(e) => {
                setForm((f) => ({ ...f, showBank: e.target.checked }));
              }}
            />
          </fieldset>
          <p className="text-caption text-muted-foreground">
            Legal fields (numbers, GSTIN, taxes, totals) always appear and can't be hidden.
          </p>
          <div>
            <Button type="submit" pending={action.pending}>
              Save template
            </Button>
          </div>
        </form>
      </Card>
      <Card className="min-w-0">
        <CardTitle>Preview</CardTitle>
        <p className="mt-1 text-caption text-muted-foreground">
          A sample invoice with made-up data, rendered by the same template as your PDFs.
        </p>
        {previewError !== null && (
          <InlineAlert tone="error" title="Preview unavailable" className="mt-3">
            {describeError(previewError)}
          </InlineAlert>
        )}
        {preview === null ? (
          <Skeleton className="mt-3 h-[60vh] w-full" />
        ) : (
          // sandbox="": no scripts, no forms, no navigation; srcdoc: no network.
          <iframe
            title="Invoice template preview"
            sandbox=""
            srcDoc={preview}
            className="mt-3 h-[70vh] w-full rounded-[var(--radius-panel)] border border-border bg-white"
          />
        )}
      </Card>
    </div>
  );
}
