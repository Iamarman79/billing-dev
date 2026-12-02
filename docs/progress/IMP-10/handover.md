# IMP-10: Handover

- **Invoice editor (IMP-15):** use `ClientPicker` and `ServicePicker`. Pass
  `returnTo={location.pathname + location.search}` to `ClientPicker`. The client page
  returns with `?clientId=`: read it and confirm the client server-side.
- **Screen pattern:** `useAction({ invalidate, reauth })` for changes, `fieldErrors()`
  for inline errors, `NoticeBanner` for results, `ScreenMeta` for the screen id.
- **Permissions in the UI:** `hasPermission(session, code)`. The API remains the real
  check.
- **Wide tables:** put them in a `min-w-0` container inside grids, or they overflow at
  320px.
