# IMP-03, IMP-04 and IMP-05, explained simply

_A guide for anyone. You don't need to know how to code. Written 2026-12-02._

The earlier guides used a restaurant: the **website** is the dining room, the **API** is
the kitchen, the **worker** is the back-room helper, and the **database** is the locked
filing cabinet ([IMP-01](IMP-01-explained-simply.md), [IMP-02](IMP-02-explained-simply.md)).
These three steps add the **order slip rules**, the **dining room itself**, and the
**inspector and the separate buildings**.

> ⚠️ **Still no invoices.** These steps finish the _foundation_ (Sprint 1). Real screens
> such as clients, invoices and payments come next, starting with sign-in (IMP-06/07).

---

## 1. IMP-03: the order slip rules (API contracts)

When the dining room sends an order to the kitchen, both sides must agree **exactly**
what a valid order slip looks like. Otherwise mistakes slip through. IMP-03 wrote down
those rules, and the kitchen now checks every slip against them.

| Rule                                                       | In plain words                                                                                                                                                                                                              |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Money is written as text, never as a "computer number"** | Computers store ordinary numbers in a way that can turn ₹0.10 + ₹0.20 into ₹0.30000000000000004. For money, that is unacceptable, so amounts travel as exact text like `"11800.00"`. Anything else is rejected.             |
| **Unknown boxes are refused**                              | If a slip contains a box that isn't on the form (say, "isAdmin: yes"), the kitchen refuses it instead of ignoring it.                                                                                                       |
| **One standard "sorry" note**                              | Every problem gets the same kind of reply: a code (such as `VALIDATION_FAILED`), a polite message, which fields were wrong, and a ticket number. It **never** contains internal details, passwords or computer error dumps. |
| **No key, no entry**                                       | Every kitchen door except the menu board is locked unless you show a valid key. Until real sign-in exists (IMP-06), **every door stays locked**. That's on purpose: "fail closed".                                          |
| **It doesn't even say which doors exist**                  | Without a key, a real door and a made-up one get the identical "please sign in" reply, so nobody can map the kitchen.                                                                                                       |
| **Long lists come in pages**                               | 25 items per page by default, 100 at most. "Next page" bookmarks are sealed, so they can't be forged or edited.                                                                                                             |
| **The rule book is published**                             | The rules are generated automatically into one official document (`docs/contracts/openapi.v1.json`). A test fails if the document and the real rules ever disagree.                                                         |

**How we know it works:** 25 "contract tests" deliberately send bad slips: broken text,
money as a number, unknown boxes, no key, the wrong key, an out-of-date version, an
internal crash. Each one checks that the reply is the correct standard note, and that it
leaks nothing.

---

## 2. IMP-04: the dining room (the UI you asked about)

This is the part you'll **see**. The website now looks like a real application:

- a **header** with the logo, your name, your role and a **Sign out** button;
- a **menu on the left**, grouped like the design (Overview, Sales, Directory,
  Management), which can shrink to icons;
- on a **phone**, the menu hides behind a ☰ button and slides in as a panel;
- **a page for every one of the 17 planned screens**: Dashboard, Invoices, Payments,
  Clients, Services, Team, Activity, Settings and so on.

### "But the pages are empty!"

Yes, and that's deliberate. Each page says what it **will** do and which task builds it
(for example "Planned · IMP-15"). The dashboard says **"Not available"** instead of
showing ₹0. A billing system must never show a made-up number: someone might believe it.
There's a test that fails if any page ever shows an invented amount.

### Who sees what (roles)

| Role              | Can open (today, placeholders)                                   |
| ----------------- | ---------------------------------------------------------------- |
| **Administrator** | Everything, including Team, Activity and Settings                |
| **Finance**       | Dashboard, Invoices, invoice review, Payments, Clients, Services |
| **Staff**         | Dashboard, Invoices (create and edit), Clients, Services         |
| **Viewer**        | Dashboard, Invoices, Clients, Services: look only                |

If someone opens a page their role can't use, they see **"Access denied"**, and nothing
about what's on the page. (This list is a proposal; the product owner confirms it in
decision D03. The kitchen, the API, will enforce the real rules.)

### "How do I sign in?"

Real sign-in, with passwords and two-step codes, is IMP-07. Until then, the **development
version** offers four **test users**: Administrator, Finance, Staff and Viewer. Click one
and you're in, so you can try each role. These test users:

- exist **only** in the development version. They are **physically removed** from the
  real (production) version, and a check (`pnpm check:bundle`) proves it on every build;
- are not accepted by the kitchen (API) at all.

### Built for everyone (accessibility)

- **Keyboard only:**
  - the first Tab press shows **"Skip to main content"**;
  - the phone menu can be opened, used and closed with the keyboard;
  - focus never escapes the menu while it's open (a "focus trap");
  - after each page change, focus jumps to the new page title, so screen readers
    announce it.
- **Phone-friendly:** tested at **320 pixels wide** (a small phone). Nothing needs
  sideways scrolling, and every button is big enough to tap.
- **Automatic accessibility check (axe):** every page passes the WCAG 2.2 AA rules that
  a machine can check.
- Status is always shown **with words**, not only colours (for colour-blind users).

**How we know it works:** 103 quick tests (every page × every role = 88 of them) and 45
real-browser tests at phone and desktop sizes.

---

## 3. IMP-05: the inspector and the separate buildings (CI and environments)

### The inspector (CI)

From now on, every proposed change will be checked automatically by an **inspector
robot** (CI, on GitHub) before it can be accepted. It runs five inspections:

1. **Quality:** grammar (lint), neatness (format), labels (typecheck), 204 small exams,
   and packing up the final product.
2. **Database:** 42 tests against a real PostgreSQL, including the break-in tests.
3. **Browser:** 45 tests in a real browser, including the phone and keyboard checks.
4. **Secret sniffer:** searches every file **and all history** for passwords or keys
   that were accidentally saved.
5. **Known-weakness check:** compares our building pieces against a public list of
   known security holes. Result: **none found**.

The inspector itself holds **no secrets**, and its tools are pinned to exact,
fingerprinted versions, so a tampered tool can't sneak in.

### The separate buildings (environments)

There will be separate copies of the whole system:

| Building                        | Purpose                                               | Data      |
| ------------------------------- | ----------------------------------------------------- | --------- |
| **Your computer** (development) | Building and trying things                            | Fake      |
| **Test**                        | Automatic tests; thrown away afterwards               | Fake      |
| **Preview**                     | A temporary copy for each proposed change, to look at | None      |
| **Staging**                     | A full dress rehearsal                                | Fake only |
| **Production**                  | The real thing, only after every approval             | Real      |

**The new safety lock:** every building has a **name plate** (`APP_ENV`), and every
filing cabinet has a **matching label** (`billing.environment`). If a staging kitchen is
ever connected to the production cabinet by mistake:

- the kitchen **refuses to open**: it reports "not ready", so no customers are sent to
  it;
- the building-instructions tool (migrations) **refuses to change** the cabinet.

We tested this for real: an API told it was "test" was connected to a cabinet labelled
"local", and it refused, logging only `ENVIRONMENT_MISMATCH`.

### Why aren't staging and the robot live yet?

They need **accounts that only you or your organisation can create**:

- **GitHub:** where the code lives and the inspector runs;
- **Supabase:** the real online database;
- **Render:** where the kitchen and helper run;
- **Vercel:** where the website runs.

All the settings files are written and checked (`render.yaml`, `vercel.json`, the
workflow files). Once the accounts exist, it's a matter of connecting them. Until then,
`pnpm ci:local` runs **exactly the same inspections on your computer**, and they all
pass.

### The research note (spike)

We checked whether the chosen services work with our tools
([SPIKE-01](../decisions/SPIKE-01-provider-compatibility.md)):

- **Vercel** supports Node 26, our engine version.
- **Render** needs Node 26 set explicitly, and we did that.
- **Supabase** runs PostgreSQL 17, our version. Its direct database line needs a paid
  add-on for older internet addresses (IPv4), so we use its "pooler" lines instead.

---

## 4. How to see and test it yourself

**First, restart** whatever you have running: press Ctrl+C in its terminal. Then:

```sh
pnpm db:up      # the cabinet (if not running)
pnpm dev        # web + API + worker
```

| #   | Do this                                                    | You should see                                                                                                   |
| --- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 1   | Open **http://127.0.0.1:5173**                             | The **Sign in** page: "Sign-in is not available yet" plus four test-user buttons                                 |
| 2   | Click **Administrator**                                    | The dashboard: header, left menu, four "Not available" tiles, System status **Ready** and **Database Connected** |
| 3   | Click through the left menu                                | Each page shows its title, its screen ID (like S-07) and "Planned · IMP-xx"                                      |
| 4   | Click **Sign out**, then sign in as **Viewer**             | A shorter menu: Dashboard, Invoices, Clients, Services                                                           |
| 5   | As Viewer, type **http://127.0.0.1:5173/settings/company** | **Access denied**                                                                                                |
| 6   | Make the browser window narrow (phone size)                | The menu turns into a ☰ button with a slide-in panel                                                            |
| 7   | Press **Tab** right after the page loads                   | "Skip to main content" appears                                                                                   |
| 8   | Open **http://127.0.0.1:5173/dev/components**              | The component catalogue (buttons, labels, alerts, form fields)                                                   |
| 9   | Open **http://127.0.0.1:3000/api/v1/invoices**             | A standard "Authentication is required" note (locked door)                                                       |
| 10  | Open **http://127.0.0.1:3000/api/v1/openapi.json**         | The published rule book                                                                                          |
| 11  | In a second terminal: `pnpm smoke`                         | 11 × PASS                                                                                                        |
| 12  | `pnpm ci:local` (about 3 minutes)                          | **ALL CI CHECKS PASSED**                                                                                         |

### Test log

| #   | Expected                             | ✅/❌ | Notes |
| --- | ------------------------------------ | ----- | ----- |
| 1   | Sign-in page with test users         |       |       |
| 2   | Dashboard, Ready, Database Connected |       |       |
| 3   | Every menu page opens                |       |       |
| 4   | Viewer menu is shorter               |       |       |
| 5   | Access denied                        |       |       |
| 6   | Phone menu works                     |       |       |
| 7   | Skip link appears                    |       |       |
| 8   | Component catalogue                  |       |       |
| 9   | Locked door (401)                    |       |       |
| 10  | Rule book (OpenAPI)                  |       |       |
| 11  | Smoke 11 × PASS                      |       |       |
| 12  | ci:local passes                      |       |       |

---

## 5. Problems we hit and fixed (plain words)

| What happened                                                                                                                   | What we did                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| The published rule book came out in a different order depending on how it was produced, so the "is it up to date?" test failed. | Sorted it alphabetically, so it's always identical.                                                            |
| The design-system tool would have thrown away our custom text sizes.                                                            | Taught it our size names.                                                                                      |
| The real website still contained bits of the test-user code.                                                                    | Moved them behind a "development only" switch, and added an automatic check that fails if they ever come back. |
| After signing in, you landed on the dashboard instead of the page you wanted, and keyboard focus was lost.                      | Fixed both. Tests now check them.                                                                              |
| Signing out remembered your last page for the **next** person.                                                                  | Signing out now forgets it.                                                                                    |
| The secret sniffer flagged our own test passwords.                                                                              | Marked each deliberately fake one with a note explaining why it's fake. We never switched the sniffer off.     |
| Running migrations from the hosting service would have handed the "builder key" to the kitchen.                                 | Migrations run from a separate, approval-protected job instead.                                                |
| The final fresh-copy check found the sniffer flagging the fake key our own test plants on purpose.                              | Marked it as deliberate, and re-ran everything: **all checks pass**.                                           |

---

## 6. Where Sprint 1 stands

| Task   | What                    | State                                                                       |
| ------ | ----------------------- | --------------------------------------------------------------------------- |
| IMP-01 | Foundation              | ✅ works, awaiting review                                                   |
| IMP-02 | Database and locks      | ✅ works, awaiting review                                                   |
| IMP-03 | Order slip rules        | ✅ works, awaiting review                                                   |
| IMP-04 | Dining room (UI shell)  | ✅ works, awaiting review and design sign-off                               |
| IMP-05 | Inspector and buildings | ✅ works locally; ⏸ waiting for accounts (GitHub, Supabase, Render, Vercel) |

**Nothing is "officially done"** until a senior engineer reviews it, the inspector runs
on GitHub, and a tester confirms it. **Nothing is saved in git yet**, because you
haven't asked.

---

## 7. New words

| Word                | Meaning                                                                                 |
| ------------------- | --------------------------------------------------------------------------------------- |
| **API contract**    | The exact rules for messages between website and kitchen.                               |
| **OpenAPI**         | The standard format for publishing those rules.                                         |
| **401 / 403**       | "Please sign in" / "You're signed in, but not allowed".                                 |
| **Fail closed**     | When unsure, deny. The safe default.                                                    |
| **UI / front end**  | What you see and click.                                                                 |
| **Design tokens**   | The official list of colours, text sizes and spacing.                                   |
| **Placeholder**     | A page that exists and explains itself, but has no features yet.                        |
| **Accessibility**   | Making the app usable for everyone: keyboard users, screen-reader users, small screens. |
| **axe**             | A robot that checks pages for accessibility problems.                                   |
| **CI**              | The inspector robot that checks every change.                                           |
| **Environment**     | One separate copy of the whole system (development, staging, production…).              |
| **Secret scanning** | Searching for passwords or keys accidentally saved in files.                            |
| **Spike**           | A short research task to answer "will this work?" before committing.                    |
