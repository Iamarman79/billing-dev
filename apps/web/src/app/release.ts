import type { ReleaseScope } from './screens.js';

/**
 * Release scope (UXD §10: "hide unshipped routes behind release configuration").
 * `mvp` (default) ships P0 screens only; `v1` also shows P1 screens.
 */
export function releaseScope(raw: string | undefined): ReleaseScope {
  return raw === 'v1' ? 'v1' : 'mvp';
}

export const RELEASE_SCOPE: ReleaseScope = releaseScope(import.meta.env.VITE_RELEASE_SCOPE);
