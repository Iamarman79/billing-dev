# IMP-19: Implementation plan

| Field      | Value                                                                                                                  |
| ---------- | ---------------------------------------------------------------------------------------------------------------------- |
| Task       | IMP-19. Sprint 4 (E04), 3 days estimated                                                                               |
| Work       | "Puppeteer A4 renderer, template version, bundled fonts, private object/checksum and signed download/retry endpoints." |
| Depends on | IMP-08, IMP-11, IMP-17, IMP-18                                                                                         |
| Acceptance | "200 lines visible; issued PDF exact totals; retries no new invoice; block arbitrary remote assets. SR-07; AT-11/22."  |

## Scope

- New package `packages/invoice-templates`: an A4 template rendered from the frozen
  snapshot; every text escaped; CSP `default-src 'none'`; bundled Noto Sans (OFL, with
  ₹); content-hash manifest per version.
- **Worker `invoice.pdf`:** headless Chromium with all requests blocked and JavaScript
  off; write-once private storage with SHA-256; marks READY with the template version;
  decrypts the bank account only for printing.
- Migration `20261207090000_m04a_templates`: immutable `template_versions`, and the
  documents → template link.
- **API:** list PDFs; regenerate after a failure (new generation, same snapshot); signed
  5-minute download links (audited); a public `/files/{token}` route.
