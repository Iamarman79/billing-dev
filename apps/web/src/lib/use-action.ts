import { type QueryKey, useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useReauth } from '../app/reauth.js';
import { describeError, isConflict, requestIdOf } from './errors.js';

export interface Notice {
  readonly tone: 'success' | 'error';
  readonly text: string;
  readonly requestId?: string | undefined;
}

/**
 * Runs a change (optionally behind re-authentication), then refreshes the given
 * queries. Returns a success notice for the page and keeps the error for the form
 * that caused it. On a revision conflict the latest data is reloaded at once.
 */
export function useAction(options: { invalidate: readonly QueryKey[]; reauth?: boolean }) {
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<Notice | null>(null);
  const refresh = () => {
    for (const queryKey of options.invalidate) void queryClient.invalidateQueries({ queryKey });
  };
  const mutation = useMutation({
    mutationFn: (fn: () => Promise<string>) => (options.reauth === true ? withReauth(fn) : fn()),
    onSuccess: (text) => {
      setNotice({ tone: 'success', text });
      refresh();
    },
    onError: (error) => {
      if (isConflict(error)) refresh();
    },
  });
  return {
    /** Resolves true on success, false on failure (the error stays in `error`). */
    run: async (fn: () => Promise<string>): Promise<boolean> => {
      setNotice(null);
      try {
        await mutation.mutateAsync(fn);
        return true;
      } catch {
        return false;
      }
    },
    pending: mutation.isPending,
    error: mutation.error,
    reset: () => {
      mutation.reset();
    },
    notice,
    clearNotice: () => {
      setNotice(null);
    },
    errorNotice: (): Notice | null =>
      mutation.error === null
        ? null
        : {
            tone: 'error',
            text: isConflict(mutation.error)
              ? 'Someone else changed this while you were editing. The latest version has been loaded; check it and try again.'
              : describeError(mutation.error),
            requestId: requestIdOf(mutation.error),
          },
  };
}
