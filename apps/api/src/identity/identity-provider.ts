import { GoTrueAdminApi } from '@supabase/auth-js';
import { supabaseIssuer } from './token-verifier.js';

/**
 * Identity-provider administration used by the Team module (IMP-06). Called only
 * AFTER the related database transaction commits (BSD-006: no external network inside
 * a transaction). Implementations must never log or return secrets.
 */
export interface IdentityProviderAdmin {
  /** Sends an invitation email; returns the provider's user id. */
  inviteUser(
    email: string,
    options: { redirectTo: string; displayName?: string },
  ): Promise<{ providerUserId: string }>;
  /** Blocks or unblocks sign-in and token refresh for a user (deactivation). */
  setBlocked(providerUserId: string, blocked: boolean): Promise<void>;
  /** Removes every MFA factor of a user; returns how many were removed. */
  resetMfa(providerUserId: string): Promise<number>;
}

export class IdentityProviderError extends Error {
  override readonly name = 'IdentityProviderError';
  constructor(
    readonly operation: string,
    readonly code: string,
  ) {
    super(`identity provider ${operation} failed (${code})`);
  }
}

/** ~100 years: Supabase's way to block a user until explicitly unblocked. */
const BLOCK_DURATION = '876000h';

export function createSupabaseIdentityProvider(options: {
  supabaseUrl: string;
  secretKey: string;
}): IdentityProviderAdmin {
  const admin = new GoTrueAdminApi({
    url: supabaseIssuer(options.supabaseUrl),
    headers: { apikey: options.secretKey, Authorization: `Bearer ${options.secretKey}` },
  });
  const fail = (
    operation: string,
    error: { code?: string | undefined; status?: number | undefined } | null,
  ) =>
    new IdentityProviderError(operation, error?.code ?? `HTTP_${String(error?.status ?? 'ERR')}`);

  return {
    async inviteUser(email, opts) {
      const { data, error } = await admin.inviteUserByEmail(email, {
        redirectTo: opts.redirectTo,
        ...(opts.displayName === undefined ? {} : { data: { display_name: opts.displayName } }),
      });
      if (error !== null) throw fail('invite', error);
      return { providerUserId: data.user.id };
    },
    async setBlocked(providerUserId, blocked) {
      const { error } = await admin.updateUserById(providerUserId, {
        ban_duration: blocked ? BLOCK_DURATION : 'none',
      });
      if (error !== null) throw fail(blocked ? 'block' : 'unblock', error);
    },
    async resetMfa(providerUserId) {
      const { data, error } = await admin.mfa.listFactors({ userId: providerUserId });
      if (error !== null) throw fail('mfa-list', error);
      let removed = 0;
      for (const factor of data.factors) {
        const result = await admin.mfa.deleteFactor({ userId: providerUserId, id: factor.id });
        if (result.error !== null) throw fail('mfa-delete', result.error);
        removed += 1;
      }
      return removed;
    },
  };
}
