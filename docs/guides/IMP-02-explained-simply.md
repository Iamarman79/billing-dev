# IMP-02: the filing cabinet, explained simply

_A guide for anyone. You don't need to know how to code. Written 2026-12-02. Read the
[IMP-01 guide](IMP-01-explained-simply.md) first if you haven't: it explains the
website, API and worker using a restaurant._

---

## 1. What is this step about?

A billing system has to **remember** things: clients, invoices, payments. It keeps them
in a **database**, which is like a big, very organised **filing cabinet**.

IMP-02 built that filing cabinet and, more importantly, **its locks and keys**. Money
records must never be secretly changed, so who can open which drawer matters a lot.

> ⚠️ **The cabinet is still empty.** There are no folders for clients or invoices yet.
> Those arrive in later tasks (IMP-06 onward). Today we built the cabinet, the locks,
> the keys, the rules for adding drawers, and the safety checks.

---

## 2. Your question: "What about the frontend? What about the UI?"

You're right that the website still looks very plain. **That is expected at this stage.**

Think of building a house: so far we have poured the **foundation** (IMP-01) and
installed the **safe in the basement** (IMP-02). The walls, rooms and paint are later
steps:

| Step           | What you'll see                                                                                                      | Status                                 |
| -------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| IMP-01         | The status page                                                                                                      | Built                                  |
| **IMP-02**     | Status page now also shows **"Database: Connected"**                                                                 | Built (this step)                      |
| **IMP-04**     | The real **look and layout**: colours, fonts, a menu, page skeletons for all 17 screens, works on phone and keyboard | **Next UI step (needs your go-ahead)** |
| IMP-07, IMP-10 | Login, team, clients, settings screens                                                                               | Later                                  |
| IMP-15, IMP-20 | The invoice editor with a live preview                                                                               | Later                                  |
| IMP-22 onward  | Payments, quotes, reports                                                                                            | Later                                  |

Why not build the screens first? Screens that save nothing would be a **fake** front.
The plan builds the safe storage and the rules first, so every screen built later
shows real, correct data.

---

## 3. The four keys (who can do what)

The cabinet has **four different keys**. Each part of the system gets only the key it
needs. This is called **least privilege**: like a hotel, where the cleaner's card opens
rooms but not the safe.

| Key (database "identity")               | Who holds it                                 | What it can do                                                                                           |
| --------------------------------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 🔑 **Builder key** (`billing_migrator`) | Only the setup tool, never a running service | Build and change the cabinet itself: add drawers, change their shape. The **only** key that can do that. |
| 🗝️ **Kitchen key** (`billing_api`)      | The API                                      | Later: read and write only the drawers it is explicitly given. **Can never build or remove drawers.**    |
| 🗝️ **Helper key** (`billing_worker`)    | The worker                                   | Same idea, with its own separate permissions.                                                            |
| 👀 **Viewer key** (`billing_support`)   | Support staff, for looking only              | Read only what it is given. Its sessions start in "look, don't touch" mode.                              |

And the **public** (website visitors, and the "anonymous" roles Supabase creates for
browsers) gets **no key at all**.

### How do we know the locks work?

We don't just trust it; **we try to break in**. The automatic tests use each key and
attempt things it must not do:

- "Kitchen key, build a new drawer." → **Denied** ✅
- "Kitchen key, throw away a drawer." → **Denied** ✅
- "Kitchen key, peek into a drawer you weren't given." → **Denied** ✅
- "Kitchen key, make yourself the builder." → **Denied** ✅
- "Viewer key, switch off look-only mode and then change something." → **Still denied** ✅
- "Browser visitor, open the cabinet." → **Denied** ✅, even when we deliberately
  planted a wrong permission first.

There are also tests that compare the cabinet's permissions with an **official list**
(`grants.manifest.json`). If anyone ever adds a permission without writing it on the
list, the tests fail. Nothing can sneak in.

---

## 4. Other things built

| Thing                        | Simple explanation                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Migrations**               | Step-by-step **building instructions** for the cabinet, numbered and kept forever. A new computer follows them from step 1 and ends up with the identical cabinet. Steps are only ever **added**, never rewritten.                                                                                                                                                               |
| **"Safe reseed"**            | A way to fill a **test** cabinet with **fake practice data** (made-up clients, never real ones). It is safe because it **refuses** to run unless the cabinet carries a "this is a test cabinet" sticker. The sticker is stored inside the database itself, so a wrong address can never point it at the real one. It runs as all-or-nothing: if anything fails, nothing changes. |
| **Throwaway test databases** | Every time the tests run, they create a brand-new private cabinet, test it, and throw it away. Real data is never touched.                                                                                                                                                                                                                                                       |
| **Your local database**      | A cabinet on **your computer only**, at `127.0.0.1:54329`, stored in a hidden `.local` folder. The keys (passwords) are random, private to your computer, and never saved into git.                                                                                                                                                                                              |
| **Database health check**    | The API and worker now also answer: "Can you reach the cabinet?" That is what the website shows as "Database: Connected".                                                                                                                                                                                                                                                        |

---

## 5. How to test it yourself

### Step 0: one-time restart (important)

The copy you started earlier (at 17:02 with `pnpm start`) is running the **old**
version. In that terminal, press **Ctrl + C**. Then:

```sh
pnpm build
pnpm start
```

Or use `pnpm dev` instead of both.

### Test A: is the cabinet running?

```sh
pnpm db:status
```

You should see:

```
Local database: running, PostgreSQL 17.12 (Homebrew) on 127.0.0.1:54329
  database: billing_dev, marker: local
  applied migrations (1):
    - 20261202120000_m01a_private_schema
```

If it says "not running", type `pnpm db:up`.

### Test B: the robot check

```sh
pnpm smoke
```

All **11** lines should say PASS, including:

```
  PASS  API is connected to the database
  PASS  Worker is connected to the database
```

### Test C: look at the website

Open **http://127.0.0.1:4173** (after `pnpm start`) or **http://127.0.0.1:5173** (after
`pnpm dev`). You should see:

> **System status**
> 🟢 API reachable version 0.0.0-dev · 🟢 **Ready**
>
> **Database** 🟢 **Connected**
>
> [ Check again ]

### Test D: unplug the cabinet (the smoke-alarm test)

1. In a second terminal: `pnpm db:down`. This switches the cabinet off.
2. On the website, click **Check again**. You should see 🔴 **Not ready** and
   **Database: Cannot connect**.
3. Type `pnpm db:up`. This switches it back on.
4. Click **Check again**. It's back to 🟢 **Connected**, without restarting anything.

**This proves** the system honestly says when it can't reach its data, and recovers
by itself.

### Test E: the break-in tests (automatic)

```sh
pnpm test:integration
```

This takes about 15 seconds. It creates throwaway cabinets and tries all the break-ins
from section 3. You should see `Tests  38 passed (38)`.

### Test F: everything else

```sh
pnpm check
```

You should see 48 small tests passing and no errors.

### Test log you can fill in

| #   | Test                    | Expected                    | ✅/❌ | Notes |
| --- | ----------------------- | --------------------------- | ----- | ----- |
| 0   | Restarted my old copy   | —                           |       |       |
| A   | `pnpm db:status`        | running, 1 migration        |       |       |
| B   | `pnpm smoke`            | 11 × PASS                   |       |       |
| C   | Website                 | Ready + Database: Connected |       |       |
| D   | `db:down` → Check again | Not ready + Cannot connect  |       |       |
| D   | `db:up` → Check again   | Connected again             |       |       |
| E   | `pnpm test:integration` | 38 passed                   |       |       |
| F   | `pnpm check`            | passes, 48 tests            |       |       |

---

## 6. Problems we hit and fixed (in plain words)

| What happened                                                                                                                                      | What we did                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The building tool (Prisma) tried to keep its notebook in the **public lobby**, which we had locked.                                                | Told it to keep the notebook inside the private cabinet room.                                                                                                           |
| Creating the cabinet room needed a **master permission** for the whole building.                                                                   | Didn't hand that out. A separate one-time setup step creates the room, and the building instructions just **check** it exists.                                          |
| The viewer key's "look only" mode made some tests pass for the wrong reason.                                                                       | Switched that mode off during the test, to prove the **real locks** hold on their own.                                                                                  |
| The local cabinet wouldn't start when the project sat inside a very deep folder: the computer has a limit on how long one hidden file path can be. | Stopped using that hidden file at all, and tested again in the same deep folder.                                                                                        |
| Two install programs wanted to run automatically.                                                                                                  | Read what they do. Allowed one (it downloads Prisma's tool and checks its fingerprint). Blocked the other (it only re-checks the Node version, which we already check). |

---

## 7. Where things stand

| Question                       | Answer                                                                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Does IMP-02 work?              | **Yes**, on your computer. All tests pass, including in a fresh copy of the project.                                                             |
| Is it officially "done"?       | **No.** Database permissions **must** be reviewed by a senior engineer (project rule), and CI (IMP-05) plus a tester still need to confirm.      |
| Is anything saved in git?      | **No.** Nothing is committed yet, because you haven't asked.                                                                                     |
| Can it hold real client data?  | **No.** Not until the final release checks. Practice data only.                                                                                  |
| What did it install on my Mac? | PostgreSQL 17 (the database program), through Homebrew. It sits **next to** your old PostgreSQL 14 and doesn't run in the background on its own. |

### Choose what's next

| Option     | In simple words                                                                       |
| ---------- | ------------------------------------------------------------------------------------- |
| **IMP-04** | The **look and layout** of the app: the UI you asked about.                           |
| **IMP-03** | The **rule book for messages** between website and kitchen (error messages, formats). |
| **IMP-05** | The **online robot checker** (CI) and the test/staging environments.                  |

---

## 8. Mini dictionary (new words)

| Word                | Meaning                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------- |
| **Database**        | The organised filing cabinet where the system remembers everything.                                  |
| **PostgreSQL**      | The database program we use (version 17, the same one Supabase uses).                                |
| **Schema**          | A private room inside the database. Ours is called `billing`.                                        |
| **Table**           | A drawer in that room, such as "clients" or "invoices". None exist yet.                              |
| **Role / identity** | A key. Each part of the system logs in with its own.                                                 |
| **Grant**           | Permission given to a key for a specific drawer.                                                     |
| **DDL**             | "Building" commands: create, change or remove drawers. Only the builder key can.                     |
| **Migration**       | One numbered step of the building instructions.                                                      |
| **Seed / fixture**  | Fake practice data for testing.                                                                      |
| **Prisma**          | The tool that applies the building instructions.                                                     |
| **Supabase**        | The online service that will host the real database later.                                           |
| **`.local` folder** | A hidden folder on your computer holding your local cabinet and its keys. Never shared or committed. |
