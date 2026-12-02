# IMP-04: Implementation plan

| Field      | Value                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------- |
| Task       | IMP-04. Sprint 1 (E01), 3 days estimated                                                                      |
| Work       | "Build UX tokens, layout shell, route guard, component catalogue, test fixtures and responsive skeleton."     |
| Depends on | IMP-01 (implemented, awaiting review). The user authorized proceeding on 2026-12-02.                          |
| Acceptance | "S-01–17 route placeholders gated; keyboard navigation at 320px; no fake live totals. UX-01–04/11–14; AT-26." |
| Sources    | UXD-004 §02–06, §10, §12–14; WFD-003 routes; TRD-002 TR-01 (stack), TR-12 (roles)                             |

## Scope

- **In scope:**
  - Tailwind 4 semantic tokens (UXD §03–04).
  - shadcn/ui-style primitives: Button, StatusChip, InlineAlert, Card, EmptyState,
    Skeleton, FormField, PageHeader.
  - The app shell: skip link, header, 240px sidebar collapsible to 64px, and a drawer
    below 1024px.
  - React Router routes for every S-01–S-17 path.
  - A session guard and a role guard.
  - A release scope that hides P1 screens.
  - Synthetic test users (development builds only).
  - A dev-only component catalogue.
  - TanStack Query for the status card, Zustand for UI state.
  - Vitest with Testing Library, and Playwright with axe at 320px and 1440px.
- **Out of scope:**

  | Item                                                | Owner                                         |
  | --------------------------------------------------- | --------------------------------------------- |
  | Real sign-in, MFA and invitations                   | IMP-07                                        |
  | Real screens (directory, editor, payments, reports) | IMP-10, IMP-15, IMP-20, IMP-22, IMP-35        |
  | Inter font asset                                    | Licence pending                               |
  | Dark theme                                          | Post-MVP (UXD §03)                            |
  | Breadcrumbs                                         | Arrive with nested detail screens (IMP-15/20) |

## Decisions to review

1. The role-to-screen mapping is **provisional**: TRD TR-12 plus UXD §10, pending product
   decision D03. The API remains the only real enforcement.
2. Test users exist only when `import.meta.env.DEV` is true. They are removed from
   production bundles (checked by a test) and are never accepted by the API.
3. Audit (S-16) is admin-only until "authorized audit access" is defined.
