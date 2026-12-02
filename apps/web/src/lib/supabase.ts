import { GoTrueClient } from '@supabase/auth-js';

/**
 * Supabase Auth client (IMP-07; TR-12). Uses the publishable key only.
 *
 * Session storage: sessionStorage (ends with the tab) instead of the default
 * localStorage, to limit how long tokens live in the browser (BSD-006 "no sensitive
 * browser local storage"). Tokens remain readable by page scripts; the strict CSP is
 * the main XSS defence. Decision recorded for review in the IMP-07 report.
 */
const url = import.meta.env.VITE_SUPABASE_URL?.trim().replace(/\/+$/, '');
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();

function hashParams(): URLSearchParams {
  return typeof window === 'undefined'
    ? new URLSearchParams()
    : new URLSearchParams(window.location.hash.slice(1));
}

/**
 * What kind of email link opened the app (`invite`, `recovery`, …), captured before the
 * client consumes the URL fragment.
 */
export const ARRIVAL_LINK_TYPE: string | null = hashParams().get('type');
/** Error reported by an email link (e.g. `otp_expired`), if any. */
export const ARRIVAL_LINK_ERROR: string | null = hashParams().get('error_code');

export const auth: GoTrueClient | null =
  url !== undefined &&
  url !== '' &&
  key !== undefined &&
  key !== '' &&
  typeof window !== 'undefined'
    ? new GoTrueClient({
        url: `${url}/auth/v1`,
        headers: { apikey: key },
        storageKey: 'billing.auth',
        storage: window.sessionStorage,
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        // Invitation links cannot use PKCE (invite is started by an admin's browser).
        flowType: 'implicit',
      })
    : null;

export const AUTH_CONFIGURED = auth !== null;
