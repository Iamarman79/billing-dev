# IMP-07: Handover

- **Real sign-in** is on in dev whenever `.local/supabase.env` exists. Development test
  users remain for screen-only testing.
- **New screens:** use `useApi()` (adds the token) with `dataEnvelope(...)` schemas, and
  wrap mutations in `useReauth()` when the API may demand recent sign-in.
- **Dialogs:** use `components/ui/dialog.tsx` (focus restore built in).
- **Tables:** in a `role="region"` scroll container with `relative overflow-x-auto`.
- **Supabase dashboard settings to keep in sync:**
  - sign-up off;
  - Site URL and redirects for each web origin (`/invite`, `/recover`);
  - TOTP MFA on;
  - minimum password length 12.
