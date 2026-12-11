import { CustomTemplates, TemplatePreview, dataEnvelope } from '@billing/validation';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '../../components/ui/button.js';
import { Card, CardTitle } from '../../components/ui/card.js';
import { FormField } from '../../components/ui/form-field.js';
import { InlineAlert } from '../../components/ui/inline-alert.js';
import { NoticeBanner } from '../../components/ui/notice-banner.js';
import { StatusChip } from '../../components/ui/status-chip.js';
import { ApiRequestError } from '../../lib/api.js';
import { describeError } from '../../lib/errors.js';
import { useAction } from '../../lib/use-action.js';
import { useApi } from '../../lib/use-api.js';
import { FIELD_HELP, STARTER_HTML, STARTER_SVG } from './template-starters.js';

type Format = 'HTML' | 'SVG';
const MAX_BYTES = 512 * 1024;

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Settings → Invoice template → Your own template: administrators upload an HTML or
 * static SVG template, preview it with sample data, and use it for new invoices.
 * Issued invoices keep the template they were issued with.
 */
export function UploadedTemplatesCard() {
  const call = useApi();
  const action = useAction({ invalidate: [['settings', 'templates']], reauth: true });
  const list = useQuery({
    queryKey: ['settings', 'templates'],
    queryFn: async () =>
      (await call('/settings/templates', { schema: dataEnvelope(CustomTemplates) })).data,
  });
  const [file, setFile] = useState<{ name: string; format: Format; source: string } | null>(null);
  const [name, setName] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<unknown>(null);

  const onFile = async (f: File | undefined) => {
    setFileError(null);
    setPreview(null);
    setPreviewError(null);
    setFile(null);
    if (f === undefined) return;
    const ext = f.name.toLowerCase().split('.').pop() ?? '';
    if (ext === 'tex') {
      setFileError('LaTeX templates are not available yet. Upload an HTML or SVG file.');
      return;
    }
    const format: Format | null =
      ext === 'html' || ext === 'htm' ? 'HTML' : ext === 'svg' ? 'SVG' : null;
    if (format === null) {
      setFileError('Choose an .html or .svg file.');
      return;
    }
    if (f.size > MAX_BYTES) {
      setFileError('The template must be 512 KB or smaller.');
      return;
    }
    const source = await f.text();
    setFile({ name: f.name, format, source });
    if (name.trim() === '') setName(f.name.replace(/\.[^.]+$/, '').slice(0, 80));
    try {
      const r = await call('/settings/templates/preview', {
        method: 'POST',
        body: { format, source },
        schema: dataEnvelope(TemplatePreview),
      });
      setPreview(r.data.html);
    } catch (e) {
      setPreviewError(e);
    }
  };

  const save = (use: boolean) => {
    if (file === null) return;
    void action.run(async () => {
      const r = await call('/settings/templates', {
        method: 'POST',
        body: { name: name.trim(), format: file.format, source: file.source },
        schema: dataEnvelope(CustomTemplates),
      });
      const added = r.data.templates[0];
      if (use && added !== undefined)
        await call('/settings/templates/activate', {
          method: 'POST',
          body: { templateId: added.id },
          schema: dataEnvelope(CustomTemplates),
        });
      setFile(null);
      setPreview(null);
      setName('');
      return use
        ? 'Template uploaded. New invoices will use it; issued invoices keep their template.'
        : 'Template uploaded. Choose "Use for new invoices" when you are ready.';
    });
  };
  const activate = (templateId: string | null) => {
    void action.run(async () => {
      await call('/settings/templates/activate', {
        method: 'POST',
        body: { templateId },
        schema: dataEnvelope(CustomTemplates),
      });
      return templateId === null
        ? 'New invoices will use the built-in template.'
        : 'New invoices will use this template.';
    });
  };
  const problems =
    previewError instanceof ApiRequestError
      ? previewError.fields.filter((f) => f.path === 'body.source').map((f) => f.message)
      : [];
  const activeId = list.data?.activeId ?? null;

  return (
    <Card className="mt-6">
      <CardTitle>Your own invoice template</CardTitle>
      <p className="mt-1 text-caption text-muted-foreground">
        Upload a whole invoice design as an HTML or SVG file. It uses placeholders such as{' '}
        <code>{'{{invoice.number}}'}</code>; the system fills in every amount and tax, so a template
        can change the look but never the figures. Scripts and links to outside files are not
        allowed. SVG templates are one page with a fixed number of line slots.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            download('invoice-template.html', STARTER_HTML, 'text/html');
          }}
        >
          Download starter HTML
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            download('invoice-template.svg', STARTER_SVG, 'image/svg+xml');
          }}
        >
          Download starter SVG
        </Button>
      </div>
      <details className="mt-3">
        <summary className="cursor-pointer text-label font-medium">
          Placeholders you can use
        </summary>
        <dl className="mt-2 grid gap-1 text-caption">
          {FIELD_HELP.map(([code, what]) => (
            <div key={code} className="grid gap-x-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <dt className="break-words font-mono">{code}</dt>
              <dd className="text-muted-foreground">{what}</dd>
            </div>
          ))}
        </dl>
      </details>

      <NoticeBanner notice={action.notice ?? action.errorNotice()} />
      {list.isError && (
        <InlineAlert tone="error" title="Uploaded templates could not be loaded" className="mt-3">
          {describeError(list.error)}
        </InlineAlert>
      )}
      <ul className="mt-3 divide-y divide-border" aria-label="Invoice templates">
        <li className="flex flex-wrap items-center justify-between gap-2 py-2">
          <span className="font-medium">Built-in template</span>
          {activeId === null ? (
            <StatusChip tone="success">In use</StatusChip>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              pending={action.pending}
              onClick={() => {
                activate(null);
              }}
            >
              Use for new invoices
            </Button>
          )}
        </li>
        {(list.data?.templates ?? []).map((t) => (
          <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span>
              <span className="font-medium">{t.name}</span>{' '}
              <span className="text-caption text-muted-foreground">
                · v{t.version} · {t.format}
                {t.lineSlots === null ? '' : ` · up to ${String(t.lineSlots)} lines`}
              </span>
            </span>
            {t.active ? (
              <StatusChip tone="success">In use</StatusChip>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                pending={action.pending}
                onClick={() => {
                  activate(t.id);
                }}
              >
                Use for new invoices
              </Button>
            )}
          </li>
        ))}
      </ul>

      <div className="mt-4 grid gap-3">
        <div className="flex flex-col gap-1">
          <label htmlFor="template-file" className="text-label font-medium">
            Template file (.html or .svg, up to 512 KB)
          </label>
          <input
            id="template-file"
            type="file"
            accept=".html,.htm,.svg,text/html,image/svg+xml"
            aria-describedby={fileError === null ? undefined : 'template-file-error'}
            className="w-full min-w-0 max-w-full text-body"
            onChange={(e) => {
              void onFile(e.target.files?.[0]);
            }}
          />
          {fileError !== null && (
            <p id="template-file-error" className="text-caption text-destructive">
              {fileError}
            </p>
          )}
        </div>
        {file !== null && (
          <FormField
            label="Template name"
            required
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        )}
        {previewError !== null && (
          <InlineAlert tone="error" title="This template can't be used yet">
            {problems.length === 0 ? (
              describeError(previewError)
            ) : (
              <ul className="list-disc pl-5">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
          </InlineAlert>
        )}
        {preview !== null && file !== null && (
          <>
            <p className="text-caption text-muted-foreground">
              Preview with made-up data. Check it carefully before using it on invoices.
            </p>
            {/* sandbox="": no scripts, no forms, no navigation; srcdoc: no network. */}
            <iframe
              title="Uploaded template preview"
              sandbox=""
              srcDoc={preview}
              className="h-[70vh] w-full rounded-[var(--radius-panel)] border border-border bg-white"
            />
            <div className="flex flex-wrap gap-2">
              <Button
                pending={action.pending}
                disabled={name.trim().length < 2}
                onClick={() => {
                  save(true);
                }}
              >
                Save and use for new invoices
              </Button>
              <Button
                variant="secondary"
                pending={action.pending}
                disabled={name.trim().length < 2}
                onClick={() => {
                  save(false);
                }}
              >
                Save only
              </Button>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}
