# IMP-12 to IMP-20: making, approving and issuing invoices, explained simply

_A guide for anyone. Written 2026-12-03._

## 1. What changed

You can now go all the way from a draft to an issued invoice with an official number
and a PDF:

| Part                                     | In plain words                                                                                                                                                                                                                               |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The calculator** (IMP-12)              | Works out every total exactly, to the paisa, the same way every time. 10,000 + 18% is always exactly 11,800.00, never 11,799.999.                                                                                                            |
| **The tax rule checker** (IMP-13)        | Checks that the tax makes sense before an invoice can go out: CGST + SGST within Maharashtra, IGST to another state, exports need a LUT and a declaration, foreign currency needs an exchange rate. Each problem points to the field to fix. |
| **Drafts** (IMP-14/15)                   | A new **Invoices** screen. Start a draft, pick the client (their currency, payment terms and state fill in by themselves), add services or your own lines, and watch the totals on the right. It **saves by itself** as you type.            |
| **"Someone else changed this"** (IMP-15) | If two people edit the same draft, nobody's work is silently lost: you choose to load their version or save yours over it.                                                                                                                   |
| **Approval** (IMP-16/17/20)              | **Submit for approval** → someone else **approves** or **returns** it with a reason. **The person who prepared an invoice can never approve it** (your rule, D03).                                                                           |
| **Issuing** (IMP-17)                     | **Issue invoice** gives it the next official number (e.g. `INV/26-27/0001`) and freezes it forever. Two people pressing Issue at the same moment still get exactly one number, and numbers are never reused.                                 |
| **The PDF** (IMP-19)                     | A helper running in the background (the "worker") turns the frozen invoice into an A4 PDF, kept privately. **Download PDF** gives you a link that works for 5 minutes.                                                                       |
| **E-invoicing (IRP)** (IMP-18)           | Prepared, but connected to a **practice portal** only. The real government portal needs a provider and credentials (a later decision).                                                                                                       |
| **Cancel** (IMP-17)                      | Allowed only within **24 hours** of issue, and the number stays "void" forever. This rule is a **placeholder until your accountant decides** (D02).                                                                                          |

---

## 2. Getting ready (once)

In the terminal where the app runs, press **Ctrl + C**, then:

```sh
pnpm db:up          # adds the new tables (three database updates)
pnpm db:seed:test   # adds TEST tax rules (18% split, IGST 18%, export LUT) and a TEST $ rate
pnpm dev            # the app, the API and now also the PDF worker
```

> The TEST tax rules are clearly named `TEST-…`. They are for trying the system out,
> **not** approved tax advice. Real rules need your accountant (decision D01), and
> there's no screen to manage them yet.

You also need what the IMP-08 to IMP-10 checklist set up:

- **published** company details;
- an **approved** GST registration;
- a **numbering sequence** for **2026-27**;
- at least one client with a billing address;
- a service (optional).

**You'll need a second person** to approve, because you can't approve your own invoice.
Invite a **Finance** or **Administrator** user from **Team** (or use your second admin
account), signed in from another browser or a private window.

---

## 3. Test checklist

| #   | Do this                                                                                          | You should see                                                                                    | ✅/❌ |
| --- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ----- |
| 1   | **Invoices** → **New invoice**                                                                   | A draft opens; "All changes saved"                                                                |       |
| 2   | Pick your client                                                                                 | Currency, due date and place of supply fill in by themselves                                      |       |
| 3   | **Add service** (or **Add line**: description, qty 1, price 10000, tax rule `TEST-GST-18-INTRA`) | Right panel: CGST 900 + SGST 900, **Total ₹11,800.00**                                            |       |
| 4   | Change the quantity to 2                                                                         | "Unsaved changes" → "Saving…" → "All changes saved", total ₹23,600.00                             |       |
| 5   | Open the same draft in a second window, change something there, then change something here       | "Someone else saved this draft…" with two choices, and your text still there                      |       |
| 6   | Remove the tax rule from a line                                                                  | "Before you can submit" lists it; **Submit** is disabled                                          |       |
| 7   | Fix it → **Submit for approval**                                                                 | Invoice shows "Awaiting approval"                                                                 |       |
| 8   | Open **Review** yourself                                                                         | "You prepared this invoice": **Approve** is disabled                                              |       |
| 9   | As the second person: **Review** → **Return with a reason**                                      | Back to draft; the reason is in the history                                                       |       |
| 10  | Submit again → second person **Approves**                                                        | "Approved"                                                                                        |       |
| 11  | **Issue invoice** → confirm                                                                      | The title becomes `INV/26-27/0001`; "Issued"; "PDF queued", then "PDF ready" within a few seconds |       |
| 12  | **Download PDF**                                                                                 | A tidy A4 PDF with your details, the client, the line, the taxes and ₹11,800.00                   |       |
| 13  | Issue a second invoice                                                                           | It gets `…/0002`                                                                                  |       |
| 14  | **Cancel invoice** on the second one (with a reason)                                             | "Cancelled"; the number is still shown and is never reused                                        |       |
| 15  | **Activity** (admin)                                                                             | Created, submitted, returned, approved, issued, cancelled, download link…                         |       |
| 16  | (Optional) Viewer account                                                                        | Can see invoices and download PDFs; no edit/approve/issue buttons                                 |       |

Please **look closely at the PDF** (step 12) with your accountant. The layout is a first
version, and the spec asks finance to inspect a sample before go-live.

---

## 4. What we found and fixed while building it

| Found                                                                                                     | Fixed                                        |
| --------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| The database owner could still delete an official number that nothing used yet.                           | Numbers can now never be deleted, by anyone. |
| A database query in the "issue" step mixed up types and would have crashed. Caught by the first test run. | Fixed.                                       |
| On a phone, the invoice editor scrolled sideways because long drop-down options were too wide.            | Fixed once for every drop-down in the app.   |
| The totals box used markup that screen readers can misread.                                               | Fixed (found by the accessibility checker).  |
| The PDF template's "fingerprint" would have differed between your computer and a server.                  | Now identical everywhere.                    |
| The browser tests couldn't run while your app was open.                                                   | They now run side by side.                   |

---

## 5. Where things stand

| Task             | State                                                                                                                                                                                                                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IMP-12 to IMP-20 | ✅ Built. The full check passed: 315 quick tests, 184 database/API/worker tests (including real PDFs), 73 browser tests, secret scan and dependency audit clean. **Awaiting your checklist run, reviews and the decisions below.** |
| Saved in git?    | IMP-11 is committed. **IMP-12 to IMP-20 are not committed yet.** Say "commit IMP-12 to IMP-20" when you're happy.                                                                                                                  |

**Decisions waiting for you and your accountant:**

1. **Tax rules and rounding** (D01): approve the calculation examples, rounding and the
   tax treatment list.
2. **Cancellation and back-dating** (D02): the 24-hour cancellation window is a
   placeholder; can an invoice date be in the past?
3. **E-invoicing**: does your turnover require IRP registration? If yes, which
   provider?
4. **Screens not built yet:** managing tax rules, LUTs and exchange rates; reviewing
   background jobs; a watermarked draft PDF preview; your logo on the PDF.
5. **PDF engine:** I used Playwright's Chromium instead of Puppeteer (same engine, no new
   download script). Engineering review.

**Next in the plan:** Sprint 5, payments (IMP-21 onwards).

---

## 6. Added afterwards: dark mode and your own invoice design

- **Dark mode:** the sun/moon/screen switch at the top right (on a phone it's in the ☰
  menu). "Screen" follows your computer's setting.
- **Settings → Invoice template:** your logo, accent colour, a footer line, and whether to
  show SAC/HSN codes, the tax summary and bank details. The preview on the right shows a
  made-up invoice exactly as the PDF will look. Saving affects invoices **issued from
  then on**; already issued invoices keep their original look.
- If the app ever says the database is behind, stop it and run `pnpm db:up`.
