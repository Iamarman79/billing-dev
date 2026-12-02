# IMP-10: Implementation plan

| Field      | Value                                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------ |
| Task       | IMP-10. Sprint 2 (E02), 3 days estimated                                                               |
| Work       | "Build S-04/05 directory and S-17 settings forms, contextual pickers, validation/error states."        |
| Depends on | IMP-04, IMP-08, IMP-09                                                                                 |
| Acceptance | "Create/edit/archive and return to draft context; no sensitive values in logs. SR-02/03; AT-02/03/26." |

## Scope

- **S-04 Clients:** list (search, active/archived/all, "Load more"), create, detail with
  contacts and addresses, edit, archive with reason, restore, duplicate warning.
- **Return to draft:** `?returnTo=` (internal paths only). "Back to your draft with
  <client>" adds `clientId`; never for an archived client.
- **S-05 Services:** list (search, category, status), create/edit, archive/restore,
  categories.
- **S-17 Settings:** company (draft, publish, readiness, bank accounts), tax and
  currencies (registrations, approve, retire, currencies, base currency), numbering
  (sequences with a live preview).
- **Pickers:** `ClientPicker` and `ServicePicker` for the invoice editor (IMP-15).
- **States:** loading, empty, field errors next to fields, conflict explanation with
  reload, re-authentication for settings changes.
