# IMP-06: Completion report

**Status: Implemented, verified locally (including a live Supabase check), awaiting
review.** _Not Done._ Human review is **mandatory** for auth, grants and migrations
(IMP-007 §17). Committed in `ca395c9`.

| Acceptance clause              | Verdict                                                    |
| ------------------------------ | ---------------------------------------------------------- |
| Invite-only                    | Met                                                        |
| Active-role check on each call | Met (DB lookup per request; deactivation is immediate)     |
| MFA for privileged actions     | Met (ADMIN and FINANCE, D03 #5)                            |
| Protect last admin             | Met (API and DB trigger)                                   |
| SR-01, SR-10; AT-01/21/22      | Met for this scope; contributing evidence for the full ATs |

## Deviations and decisions for review

1. Client scopes are not implemented, per D03 #3.
2. Provider block on deactivation is best-effort and audited if it fails. The real
   control is the per-request DB status check.
3. Invitations carry an optional `display_name` (not in the BSD) so the bootstrap can
   name admins.
4. The bootstrap is a CLI using the API runtime identity, and is audited as SYSTEM.
5. New error codes: `MFA_REQUIRED`, `REAUTHENTICATION_REQUIRED`, `LAST_ADMIN_PROTECTED`
   and `INVITATION_UNAVAILABLE`.

## Pending

- Engineering-lead review (mandatory).
- You: run the admin bootstrap, and make sure Supabase can email both admin addresses
  (see the guide).
