# IMP-09: Implementation plan

| Field      | Value                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------ |
| Task       | IMP-09. Sprint 2 (E02), 3 days estimated                                                         |
| Work       | "Build client/contact/address/service/category CRUD, search, archive and selection APIs."        |
| Depends on | IMP-06, IMP-08                                                                                   |
| Acceptance | "Scopes enforced, archived excluded from new selection; no destructive delete. SR-03; AT-03/22." |

## Scope

- **Tables** (same migration as IMP-08): clients (tax ID required exactly when
  registered), contacts (one active primary), addresses (one default per kind),
  service categories (unique names, case-insensitive), services (`numeric(20,6)` prices,
  SAC/HSN 4–8 digits).
- **API:** `/clients` (search, filter, keyset pages, create with duplicate warning,
  update, archive with reason, restore, contacts and addresses), `/services`,
  `/service-categories`.
- **Permissions:** read for everyone signed in; manage for Admin, Finance and Staff
  (seeded role matrix, D03).
- **Safety:** optimistic revisions (409 on stale edits); archived records can't be
  selected or edited; no delete endpoint or DELETE grant.
