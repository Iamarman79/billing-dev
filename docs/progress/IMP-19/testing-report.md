# IMP-19: Testing report

Full `pnpm ci:local` on 2026-12-03: **ALL CI CHECKS PASSED**: 315 unit, 184 integration (97 database, 77 API, 10 worker), 73 browser passed / 3 skipped, 2 production-build checks, bundle guard, gitleaks and audit clean. Summary: [IMP-20 evidence](../IMP-20/evidence/ci-local-summary.txt).

**Template (6):** hostile text escaped (`<script>`, `<img>`); no remote URLs and CSP
`default-src 'none'`; all 200 lines and exact grouped totals; full account number only
when given; watermark; the fingerprint guard forces a version bump on change.

**Worker with real Chromium (4):**

- A 200-line invoice → a valid PDF of at least 5 pages; checksum and size match; template
  version recorded.
- A failed render retries the same generation (same number, invoice still ISSUED, no
  extra numbers).
- Nothing is produced while statutory registration is pending.
- Remote image and stylesheet requests are blocked.

**API (2):** download only through a signed 5-minute link (no sign-in header needed;
exact bytes; `no-store`; attachment filename); expired, tampered and wrong-secret links
→ 404; link creation audited; a ready PDF can't be regenerated; a failed one becomes
generation 2 with the same number.

**Not verified:** that the PDF's _printed_ text matches (no PDF text extraction; the HTML
fed to Chromium is verified instead). A person should inspect a sample issued PDF
(IMP-007: "Engineering and finance inspect issued sample").
