/// <reference types="vite/client" />

// Only VITE_-prefixed variables are exposed to the browser bundle. Never place
// secrets here: everything declared below is public once built.
interface ImportMetaEnv {
  /** Absolute API origin; empty means same-origin (dev proxy / reverse proxy). */
  readonly VITE_API_BASE_URL?: string;
  /** `mvp` (default) or `v1`: whether P1 screens are shown (IMP-04). */
  readonly VITE_RELEASE_SCOPE?: string;
  /** Deployment environment label shown in the header (IMP-05), e.g. "staging". */
  readonly VITE_APP_ENV?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
