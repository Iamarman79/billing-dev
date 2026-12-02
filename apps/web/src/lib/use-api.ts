import { useCallback } from 'react';
import type { z } from 'zod';
import { useSession } from '../app/session.js';
import { ApiRequestError, type ApiRequestOptions, apiRequest } from './api.js';

/**
 * apiRequest with the current session's access token attached. A 401 from the API
 * (session expired, or the account was deactivated) signs the user out at once
 * (SR-01.3; AT-01), except for development test users, who never have API access.
 */
export function useApi() {
  const { getAccessToken, signOut, session } = useSession();
  const real = session?.kind === 'authenticated';
  return useCallback(
    async <S extends z.ZodType>(path: string, options: Omit<ApiRequestOptions<S>, 'token'>) => {
      try {
        return await apiRequest(path, { ...options, token: await getAccessToken() });
      } catch (error) {
        if (real && error instanceof ApiRequestError && error.status === 401) await signOut();
        throw error;
      }
    },
    [getAccessToken, signOut, real],
  );
}

export const formatDateTime = (iso: string | null): string =>
  iso === null
    ? '—'
    : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
        new Date(iso),
      );
