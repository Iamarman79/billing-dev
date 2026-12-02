# IMP-08, IMP-09 and IMP-10: your company, clients and services, explained simply

_A guide for anyone. Written 2026-12-02._

## 1. What changed

Before you can send an invoice, the system needs to know **who you are** (your company),
**who you bill** (clients) and **what you sell** (services). That is what these three
tasks add:

| Part                           | In plain words                                                                                                                                                                                                                            |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Company settings** (IMP-08)  | Your legal name and address, like a letterhead. You edit a **draft**, then **publish** it. A published version is frozen forever, so an old invoice always shows the details it was issued with.                                          |
| **Tax registrations** (IMP-08) | Your GSTIN(s). The system checks the last character of a GSTIN (a built-in check digit), so most typos are caught at once. A registration is used only after an administrator **approves** it. Later it can be **retired**, never edited. |
| **Bank accounts** (IMP-08)     | Printed on invoices so clients can pay you. The account number is **scrambled (encrypted)** before it is saved. The app only ever shows the last four digits, like `XXXX9012`.                                                            |
| **Numbering** (IMP-08)         | How invoice numbers look, e.g. `INV/26-27/0001`. GST law allows at most **16 characters**, and the screen previews the number and warns you. Numbers only move **forward**; a number is never used twice.                                 |
| **Currencies** (IMP-08)        | Which currencies you invoice in (INR, USD, EUR, GBP, AED, JPY to start).                                                                                                                                                                  |
| **Ready to invoice?** (IMP-08) | A checklist at the top of the settings pages: "Invoices can't be issued yet", what's missing, and a "Fix this" link.                                                                                                                      |
| **Clients** (IMP-09/10)        | Your client list: search, add, edit, contacts (one "primary"), billing and shipping addresses. If you add a client whose name already exists, you're **warned**, not stopped.                                                             |
| **Services** (IMP-09/10)       | What you sell, with a default price, unit (hour, day…), SAC/HSN code and optional categories. Prices are kept exactly, never rounded.                                                                                                     |
| **Archive, never delete**      | Clients and services are **archived** (with a reason, for clients), not deleted. Archived ones disappear from lists and can't go on new invoices, but old invoices keep them. You can restore them.                                       |

### Who can do what

|                                           | Administrator | Finance | Staff | Viewer |
| ----------------------------------------- | :-----------: | :-----: | :---: | :----: |
| See clients and services                  |      ✅       |   ✅    |  ✅   |   ✅   |
| Add, edit, archive clients and services   |      ✅       |   ✅    |  ✅   |   ❌   |
| Company, tax, bank and numbering settings |      ✅       |   ❌    |  ❌   |   ❌   |

Settings changes also ask you to **confirm your password and code** if your last sign-in
was over 60 minutes ago (your D03 rule).

---

## 2. How to try it

1. In the terminal where the app runs, press **Ctrl + C**, then:

   ```sh
   pnpm db:up    # makes sure the new tables and the encryption key are in place
   pnpm dev
   ```

2. Open `http://127.0.0.1:5173` and sign in as your administrator account.
3. Work through the checklist below, ideally in this order (each step unlocks the next).

> Please use **made-up details** for clients and bank accounts while testing (e.g.
> "Test Client", account `123456789012`). This is still a development copy.

---

## 3. Test checklist

| #   | Do this                                                                                         | You should see                                                                                                           | ✅/❌ |
| --- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----- |
| 1   | **Settings** (left menu)                                                                        | "Invoices can't be issued yet" with three reasons and "Fix this" links                                                   |       |
| 2   | Fill in **Company details**, then **Save draft**                                                | "Draft saved…" and an "Unpublished changes" label                                                                        |       |
| 3   | **Publish version 1** → **Publish**                                                             | "Company details published." One reason disappears from the checklist                                                    |       |
| 4   | Change the legal name, **Save draft**, then reload                                              | The page still says version 1 is published; the draft is version 2                                                       |       |
| 5   | **Tax and currencies** → **Add registration**; type a GSTIN with the **last character changed** | A message that it looks like a typo; Save stays disabled                                                                 |       |
| 6   | Type your real GSTIN correctly → **Save as draft**                                              | "State code 27 is taken from the GSTIN" (or your state), then a Draft registration                                       |       |
| 7   | **Approve** it                                                                                  | It shows "Approved"; there is no Edit button, only "Retire"                                                              |       |
| 8   | **Numbering** → **Add sequence**; make the prefix `INVOICE/2026-27/`                            | "Numbers must be at most 16 characters"; Save disabled                                                                   |       |
| 9   | Use prefix `INV/26-27/` → **Save sequence**                                                     | "Saved. The next number will be INV/26-27/0001." The checklist turns green: **Ready to issue invoices**                  |       |
| 10  | **Edit** the sequence and type a lower next number                                              | "Can't go below …: numbers are never reused."                                                                            |       |
| 11  | **Company** → **Add bank account** (made-up number)                                             | It appears as `XXXX` + the last four digits only                                                                         |       |
| 12  | **Tax and currencies** → try to disable **INR**                                                 | No button: the base currency can't be disabled                                                                           |       |
| 13  | **Clients** → **New client**, registered, with a **mistyped** GSTIN                             | The GSTIN box turns red with a typo message                                                                              |       |
| 14  | Create "Test Client" correctly                                                                  | The client's page opens: "Client Test Client created."                                                                   |       |
| 15  | Create another client called "test client"                                                      | A yellow warning with a link to the first one                                                                            |       |
| 16  | On a client: **Add contact** (tick Primary), then **Add address**                               | Both appear; only one contact is "Primary"                                                                               |       |
| 17  | **Archive** the duplicate client (reason required)                                              | It disappears from **Clients**; choose **Show: Archived** to find it; **Restore** brings it back                         |       |
| 18  | **Services** → **New service**, price `1,500`                                                   | "no commas" message; then `1500.50` works and shows ₹1,500.50                                                            |       |
| 19  | Open **Activity**                                                                               | Entries for the publish, approval, sequence, bank account, clients and services. No full account number or GSTIN appears |       |
| 20  | (Optional) Sign in as a Staff or Viewer person                                                  | Staff can edit clients/services; Viewer only reads; neither sees Settings                                                |       |

---

## 4. What we found and fixed while building it

| Found                                                                                                                                                           | Fixed                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Retiring a tax registration crashed with a server error. Found by the automated tests before you ever saw it.                                                   | Corrected the database query; now tested.                                           |
| The "ready to invoice" check used London time (UTC). Just after midnight in India it would look at **yesterday**, and on 1 April at the **old** financial year. | It now uses your company's timezone (India by default); tested at 00:30 on 1 April. |
| On a phone, the Services page scrolled sideways.                                                                                                                | Fixed and tested at 320 pixels wide.                                                |

---

## 5. Where things stand

| Task                                                          | State                                                                                                                                                              |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| IMP-08 (company, registrations, banks, currencies, numbering) | ✅ Built and tested, **except "templates"** (choosing an invoice design and a logo). Recommendation: build those with the invoice PDF work (IMP-18/19). Your call. |
| IMP-09 (clients and services behind the scenes)               | ✅ Built and tested.                                                                                                                                               |
| IMP-10 (the screens)                                          | ✅ Built; 17 screen tests and 16 browser tests (accessibility, phone size). Awaiting **your checklist run** (section 3).                                           |
| All checks                                                    | The full local pipeline passes: 259 quick tests, 107 database tests, 63 browser tests, secret scan and dependency audit clean.                                     |
| Saved in git?                                                 | Yes: IMP-06 to IMP-10 are committed (`ca395c9`).                                                                                                                   |

**Questions for you (no rush):**

1. Templates: build now, or with the invoice PDFs (recommended)?
2. Is `INV/26-27/0001` the numbering style you want, and should numbers restart every
   April? (Your accountant may have a view; this is decision D02.)
3. Should a bank account be **required** before invoices can be issued?

**Next in the plan:** Sprint 3, invoice drafts (IMP-11 onwards).
