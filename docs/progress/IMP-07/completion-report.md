# IMP-07: Completion report

**Status: Implemented, verified locally (automated), awaiting review and your manual
end-to-end sign-in test.** _Not Done._ Committed in `ca395c9`.

| Acceptance clause                           | Verdict                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------ |
| S-01/02/15/16 permission tests              | Met. Route × role tests; Team and Activity are admin-only in UI and API. |
| Deactivated user denied even with old token | Met at the API (IMP-06 test). The UI treats 401 as signed out.           |
| Logout clears query cache                   | Met.                                                                     |
| AT-01/21                                    | Contributing; the manual end-to-end run is pending.                      |

## Decisions for review

1. Session tokens in **sessionStorage** (ends with the tab), not localStorage. Still
   readable by page scripts; CSP is the main defence.
2. Plain controlled forms instead of React Hook Form: few small forms; adopt RHF in the
   larger forms (IMP-10/15).
3. Minimum password length of 12 in the UI. Also set a matching minimum in Supabase
   (Authentication → Policies).
4. CSP `connect-src https://*.supabase.co`: narrow it to the exact project per
   environment at deployment.
