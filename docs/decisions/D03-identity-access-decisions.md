# D03: Identity, access and maker-checker decisions

- **Decision ID:** D03 (IMP-007 §18: "Product (S1–2): maker-checker, record visibility,
  privileged MFA and recovery")
- **Status:** **Decided** by the product owner (Arman), 2026-12-02, through the project
  chat. Recorded verbatim below, before IMP-06/07 implementation.
- **Impacts:** FR-01, FR-06, FR-10; SR-01, SR-10; TR-12; WF-04/05/17/18;
  S-01/02/15/16; AT-01, AT-21, AT-22; IMP-06, IMP-07 (and IMP-17 for maker-checker)

| #   | Question                                                | Decision                                                                                                   | Implementation note                                                                               |
| --- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 1   | Roles                                                   | **Four roles: ADMIN, FINANCE, STAFF, VIEWER.** One active role per user (BSD-006).                         | Seeded as immutable codes (M01b).                                                                 |
| 2   | Screen access                                           | **Accepted** as proposed in IMP-04 (`apps/web/src/app/screens.ts`).                                        | The API enforces matching permissions; the UI mirrors them.                                       |
| 3   | Client visibility                                       | **All clients are visible to every role** for the pilot. No per-user client assignment yet.                | Scope tables are not created now. Introducing assignment later is a new decision and a migration. |
| 4   | Maker-checker                                           | **The person who prepared an invoice may NOT approve it.** A different FINANCE or ADMIN user must approve. | Enforced in TX-01 approval (IMP-17); the permission model is prepared in IMP-06.                  |
| 5   | MFA                                                     | **Required for ADMIN and FINANCE**; optional for STAFF and VIEWER. Method: authenticator app (TOTP).       | The API refuses privileged users whose session is not MFA-verified (`aal2`).                      |
| 6   | Lost-MFA recovery                                       | **Only an administrator** can reset another user's MFA, and it is audited.                                 | Admin action in IMP-07 Team; the last admin is protected.                                         |
| 7   | Invitations                                             | **Admins only.** Single use, bound to one email address, 72-hour expiry (as recommended).                  | IMP-06 API, IMP-07 UI.                                                                            |
| 8   | Audit log access                                        | **Admins only.**                                                                                           | Permission `audit.read` held by ADMIN only.                                                       |
| 9   | Re-authentication for risky settings (bank, tax, roles) | **Yes, if the last sign-in was more than 60 minutes ago.**                                                 | Checked from the token's authentication time (`auth_time` / AMR).                                 |

## Initial administrators (bootstrap)

| Order | Name               | Email                       |
| ----- | ------------------ | --------------------------- |
| 1     | Arman              | a.mansury2000@gmail.com     |
| 2     | Pagezero solutions | hello@pagezerosolutions.com |

Both are invited as ADMIN through the one-time bootstrap command (IMP-06). Both must set
up MFA (decision 5). Having two administrators satisfies the last-admin protection from
day one.

## Not decided here

- The API error field name, `fields` (SRS/BSD) vs `fieldErrors` (TRD). No answer was
  given; `fields` remains in use pending engineering-lead review.
- The email sender domain and templates (D05). Supabase's built-in mailer is used for
  development only.
