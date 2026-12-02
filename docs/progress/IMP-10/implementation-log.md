# IMP-10: Implementation log

2026-12-02, branch `feature/imp-06-07-identity`. Committed in `ca395c9`.

- **New:**
  - pages `clients/{clients-page,client-detail-page,client-form}`,
    `services/services-page`, `settings/{company,tax,numbering}-settings-page` and
    `settings-shared`;
  - pickers `components/pickers/record-pickers.tsx`;
  - UI `notice-banner`, `textarea-field`, `checkbox-field`, `ScreenMeta`;
  - `lib/{format,use-action}.ts`, `app/permissions.ts`.
- **Changed:**
  - `lib/api.ts` allows PUT;
  - `lib/errors.ts` gains `fieldErrors` and `isConflict`;
  - the router renders the new screens; `screens.ts` adds `/clients/:clientId` and
    renames the tax screen to "Tax and currencies" (FX sources come with IMP-13);
  - optional props on form fields and the dialog accept `undefined`.
- **Money** is formatted from the decimal string with `Intl` (no float conversion).
- **Found and fixed:**
  - Services scrolled sideways at 320px (a grid item grew to the table's width).
  - The client detail page showed no heading while loading or on error.
