import type { Notice } from '../../lib/use-action.js';
import { InlineAlert } from './inline-alert.js';

/** Success is announced politely; errors are alerts with a support reference. */
export function NoticeBanner(props: { notice: Notice | null; className?: string }) {
  const { notice } = props;
  return (
    <>
      <div role="status" aria-live="polite">
        {notice?.tone === 'success' && (
          <InlineAlert tone="success" title={notice.text} className={props.className ?? 'mb-4'} />
        )}
      </div>
      {notice?.tone === 'error' && (
        <InlineAlert tone="error" title={notice.text} className={props.className ?? 'mb-4'}>
          {notice.requestId !== undefined && (
            <span className="text-caption">Reference: {notice.requestId}</span>
          )}
        </InlineAlert>
      )}
    </>
  );
}
