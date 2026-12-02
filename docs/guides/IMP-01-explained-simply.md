# What we built so far, explained simply

_A guide for anyone. You don't need to know how to code. Written 2026-12-02._

> **Update (IMP-02):** the database step is now built. `pnpm smoke` runs **11** checks
> (not 9), and the status page also shows **Database: Connected**. See the
> [IMP-02 guide](IMP-02-explained-simply.md) for the new tests.

---

## 1. The big picture in one minute

We are building an **Invoice & Billing system**: software a company uses to write
invoices (bills) to its clients, track who has paid, and produce reports.

A building needs a **foundation** before it gets rooms, doors and furniture. Software
is the same. This first piece of work, called **IMP-01**, is the foundation.

> ⚠️ **Important:** you **cannot make an invoice yet.** There are no buttons for
> clients, invoices or payments. That comes in later tasks, out of 40 in total. Today
> the system can only do one thing: **show that all its parts are switched on and
> talking to each other.**

So when you test it today, you are checking that the foundation is solid. You are
not testing billing features.

---

## 2. Meet the four parts (the restaurant story)

Think of the system as a **restaurant**:

| Restaurant                                                                 | Our system      | Real name         | What it does today                                                                                   |
| -------------------------------------------------------------------------- | --------------- | ----------------- | ---------------------------------------------------------------------------------------------------- |
| 🪑 The **dining room**, where guests sit and see the menu                  | The **website** | `web` (front end) | Shows a page titled "System status" that says whether the kitchen is working.                        |
| 🍳 The **kitchen**, where the real work happens and the rules are followed | The **API**     | `api` (back end)  | Answers "Are you OK?" questions. Later it will create invoices, calculate tax and keep records.      |
| 🧹 The **back-room helper** who does slow jobs out of sight                | The **worker**  | `worker`          | Wakes up every 5 seconds and says "I'm here." Later it will make PDF invoices and send emails.       |
| 📖 The **shared recipe book** everyone uses                                | Shared package  | `packages/shared` | Common rules, such as what an "I'm OK" answer looks like and how to write notes in the diary (logs). |

Guests (users) **only talk to the dining room**, and the dining room **only talks to
the kitchen**. Guests never walk into the kitchen and touch the food (the financial
data) themselves. That keeps money data safe, and it is one of the project's main
design rules.

### "Health checks": asking each part "Are you OK?"

Every part has a little door where you can ask two questions:

- **"Are you alive?"** (`/health/live`): like checking that someone is breathing.
- **"Are you ready to work?"** (`/health/ready`): like checking they are awake, dressed
  and at their station. The worker only says "ready" if its 5-second heartbeat is
  recent.

Each answer is a short note, for example:

```
{"status":"ok","service":"api","version":"0.0.0-dev", ...}
```

which means: "Status: OK. I am the API. My version is 0.0.0-dev."

---

## 3. How to start it

You need a **terminal**: the black text window where you type commands. On a Mac, open
the **Terminal** app, or use the terminal inside VS Code.

### Step 1: go to the project folder

```sh
cd ~/Desktop/Billing_system/company-billing
```

### Step 2: install the building materials (first time only)

```sh
pnpm install --frozen-lockfile
```

This downloads the ready-made pieces the project uses (about 277 of them). Think of it
as ordering exactly the bricks on the shopping list. "Frozen" means: buy **exactly**
what's on the list, nothing different.

### Step 3: switch everything on

Pick **one** of these:

| Command      | When to use it                                                                                                          | Website address           |
| ------------ | ----------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| `pnpm dev`   | While building. Changes to the code show up instantly.                                                                  | **http://127.0.0.1:5173** |
| `pnpm start` | To test the "finished" version. Run `pnpm build` first (this packs everything up, like baking the cake before serving). | **http://127.0.0.1:4173** |

Leave this terminal window open. **Closing it, or pressing `Ctrl + C`, switches
everything off.**

> ✅ **Right now** (as of writing), the system is **already running** in your terminal
> with `pnpm start`. Your website is at **http://127.0.0.1:4173**.

The API lives at http://127.0.0.1:3000 and the worker at http://127.0.0.1:3100. You
don't need to visit those directly.

---

## 4. How to test it: your checklist

### Test A: the one-button robot check (easiest)

Open a **second** terminal window (keep the first one running), go to the project
folder, and type:

```sh
pnpm smoke
```

A little robot checks 9 things and prints PASS or FAIL for each:

```
  PASS  API is alive
  PASS  API is ready to work
  PASS  API gives every request a tracking ID
  PASS  API answers unknown pages with a safe "not found" message
  PASS  Worker is alive
  PASS  Worker is ready (its heartbeat is fresh)
  PASS  Worker refuses actions it does not support
  PASS  Website is up
  PASS  Website can reach the API

All 9 checks passed.
```

**What "good" looks like:** all 9 say PASS. If anything says FAIL, the robot tells you
the most likely reason: usually that the system isn't switched on.

### Test B: look at the website yourself

1. Open your web browser (Chrome, Safari…).
2. Go to **http://127.0.0.1:4173** (or **:5173** if you used `pnpm dev`).
3. You should see:

   > **Invoice & Billing Management System**
   > Foundation build (IMP-01). Application screens are not yet available.
   >
   > **System status**
   > 🟢 **API reachable** version 0.0.0-dev
   >
   > [ Check again ]

4. Click **Check again**. It briefly says "Checking API status…" and then shows
   "API reachable" again.

You already did this, and it worked. 👍

### Test C: break it on purpose (to prove the warning light works)

A smoke alarm is only useful if it actually beeps. Let's check:

1. In the terminal running the system, press **Ctrl + C**. Everything switches off.
2. Start **only the website**. Type: `pnpm --filter @billing/web dev`
3. Open **http://127.0.0.1:5173** and you should now see 🔴 **API unreachable**,
   followed by a short reason ("HTTP 502", which means "the kitchen didn't answer").
4. Press **Ctrl + C** again, then start everything with `pnpm dev`.
5. Click **Check again** on the page. It should go back to 🟢 **API reachable**.

**What this proves:** the website honestly tells you when the kitchen is closed,
instead of pretending everything is fine.

### Test D: the full automatic exam (for the curious)

```sh
pnpm check
```

This runs the project's built-in quality exam. You should see 28 tests passing
(8 + 10 + 7 + 3) and no errors. More about this in section 6.

### Test E: peek at each part's "Are you OK?" answer

Paste these into your browser's address bar one at a time:

| Address                             | What you should see                                           |
| ----------------------------------- | ------------------------------------------------------------- |
| http://127.0.0.1:3000/health/live   | `"status":"ok","service":"api"`                               |
| http://127.0.0.1:3000/health/ready  | `"status":"ok","service":"api"`                               |
| http://127.0.0.1:3100/health/ready  | `"status":"ok","service":"worker"` … `"name":"runner"`        |
| http://127.0.0.1:3000/anything-else | `"code":"NOT_FOUND"`: a polite "this page doesn't exist" note |

### A test log you can fill in

| #   | Test                             | Expected                 | Result (✅/❌) | Notes |
| --- | -------------------------------- | ------------------------ | -------------- | ----- |
| A   | `pnpm smoke`                     | 9 × PASS                 |                |       |
| B   | Website shows status             | 🟢 API reachable         |                |       |
| B   | "Check again" button             | Re-checks, stays green   |                |       |
| C   | Website alone (API off)          | 🔴 API unreachable       |                |       |
| C   | Everything back on + Check again | 🟢 again                 |                |       |
| D   | `pnpm check`                     | 28 tests pass, no errors |                |       |
| E   | Addresses in the table above     | Matching answers         |                |       |

---

## 5. Everything that was done, step by step

### Step 1: Reading the instructions

The project came with **7 planning documents** (PDFs) in `docs/baseline/`. They
describe what to build, how it should look, the security rules, the database and the
work plan. We read them and confirmed that task IMP-01 means: _"Set up the project so
that a fresh copy installs, builds and starts using written-down commands."_

### Step 2: Choosing exact tool versions ("same oven, same temperature")

Software is built with tools, and tools have versions, like phone updates. If two
people use different versions, the same recipe can turn out differently. So we
**locked** exact versions:

- **Node.js 26.14.0**: the engine that runs the code. We picked the "long-term
  support" edition, the stable one meant for serious use, like a car model that gets
  safety fixes for years. Your computer had version 25, a short-lived edition, so the
  project now **refuses to install** on it until you upgrade. (You already upgraded. ✅)
- **pnpm 12.24.0**: the tool that downloads and organises the building pieces.
- Every other piece is pinned to one exact version and written into a list called the
  **lockfile** (`pnpm-lock.yaml`). That is the exact shopping receipt.

### Step 3: Safety rules for downloaded pieces

The project uses pieces written by other people on the internet. Bad actors sometimes
publish a poisoned new version of a popular piece, and it usually gets caught within a
day or two. So we added two rules:

1. **The "3-day rule":** don't use any piece that is less than 3 days old. Like not
   eating food from a brand-new stall until others have tried it.
2. **"No surprise scripts":** some pieces want to run their own little programs when
   they are installed. These are blocked unless a person has reviewed them.

When the tools tried to make exceptions to the 3-day rule automatically, we **said no**
and picked slightly older, safe versions instead.

### Step 4: Building the four parts

- **Website:** a single simple page that says whether the API is reachable, with a
  "Check again" button. It is built so screen readers (for blind users) announce
  changes.
- **API (kitchen):** answers health questions. It gives every visitor a **tracking
  number** (a "request ID"), like a ticket at a deli counter, so problems can be traced
  later. It never reveals internal error details to visitors, because those can help
  hackers.
- **Worker (helper):** has a heartbeat every 5 seconds. If the heartbeat stops, it
  reports "not ready."
- **Shared recipe book:** the common "I'm OK" format and a **diary writer** (logger).
  Every event is written as one neat line, such as "request received, took 2 ms".
  Secrets and private details are never written in the diary.

All parts **shut down politely** when you press Ctrl + C. They finish what they are
doing first, like a shop that lets the last customers pay before locking up.

### Step 5: The automatic quality inspectors

We set up four inspectors that run with `pnpm check`:

| Inspector                  | Like…                      | What it checks                                                   |
| -------------------------- | -------------------------- | ---------------------------------------------------------------- |
| **Lint** (ESLint)          | A strict grammar teacher   | Code mistakes and risky habits. Zero warnings allowed.           |
| **Format** (Prettier)      | A neat-handwriting teacher | Every file is laid out the same tidy way.                        |
| **Typecheck** (TypeScript) | A label checker            | You never put "a name" where "a number" belongs.                 |
| **Tests** (Vitest)         | Practice exams             | 28 small automatic exams that check each part behaves correctly. |

### Step 6: Testing it like a brand-new computer would

We copied the project into an empty folder, as a new teammate would get it, and
checked that it installs, passes all inspectors, builds, starts, and that every "Are
you OK?" check answers yes. It also correctly **refused** to install on the old Node 25.

### Step 7: Problems we found and fixed along the way

Finding problems is normal. That is what testing is for. Here is what came up:

| Problem (simple version)                                                                                                      | What we did                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| One piece (esbuild) wanted to run its own install program.                                                                    | Reviewed it. It isn't needed, so we blocked it.                                    |
| The tool quietly added exceptions to our 3-day rule for 3 brand-new pieces.                                                   | Removed the exceptions and used slightly older, safe versions.                     |
| The grammar teacher found 9 small mistakes.                                                                                   | Fixed all 9.                                                                       |
| 9 files weren't neatly formatted.                                                                                             | Tidied them automatically. Only spacing changed.                                   |
| One practice exam was itself wrong: it tested something the computer would never even send.                                   | Rewrote the exam so it tests something real.                                       |
| The "packing up" step (build) failed: the recipe book used a kitchen-only tool, but the dining room reads the book too.       | Changed it to something that works in both places.                                 |
| The website sent its own "I'm OK" note to the kitchen by mistake (two addresses looked too similar).                          | Made the address rule more precise.                                                |
| The finished website exposed a "map" of its original code, which is a small security leak.                                    | Kept the map for us but hid it from the public.                                    |
| **Big one:** the version of pnpm we first chose was itself under 3 days old, so a brand-new computer would fail our own rule. | Switched to pnpm 12.24.0, which is old enough. Tested again from scratch.          |
| A hidden helper sometimes kept running after a shutdown.                                                                      | Confirmed that Ctrl + C shuts everything down, and wrote this in the instructions. |

### Step 8: Writing everything down

| Document                                                             | What it is                                                                  |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| [`README.md`](../../README.md)                                       | The instruction manual: how to install, start and test.                     |
| [`AGENTS.md`](../../AGENTS.md)                                       | House rules for anyone (people or AI) who works on the code.                |
| [`TASKS.md`](../../TASKS.md)                                         | The list of all 40 tasks and where each one stands.                         |
| [`PROJECT_STATUS.md`](../../PROJECT_STATUS.md)                       | A one-page "how is the project doing" report.                               |
| [`CHANGELOG.md`](../../CHANGELOG.md)                                 | A diary of what changed.                                                    |
| [`ADR-0001`](../decisions/ADR-0001-runtime-and-toolchain-pinning.md) | Why we chose these exact tool versions.                                     |
| [`docs/progress/IMP-01/`](../progress/IMP-01/)                       | The task's plan, work diary, test results, final report and handover notes. |
| [`traceability-matrix.md`](../traceability/traceability-matrix.md)   | Links each requirement in the plan to the work and proof that covers it.    |
| This guide                                                           | The simple explanation you are reading.                                     |

### Step 9 (today): making it easy to test

- Checked that the system you started is running the newest version and healthy.
- Added the **`pnpm smoke`** robot check (`scripts/smoke.js`): 9 plain PASS/FAIL checks.
  It only _looks_; it changes nothing. We also tested that it really says FAIL when
  the kitchen is off.
- Wrote this guide.

---

## 6. Where the project stands

| Question                               | Answer                                                                                                                                                                  |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Does the foundation work?              | **Yes.** All checks pass on your computer.                                                                                                                              |
| Is IMP-01 officially "done"?           | **Not yet.** The project's rules say a senior engineer must review it, an automatic online checker (CI, coming in task IMP-05) must pass, and a tester must confirm it. |
| Is it saved in version history (git)?  | **No.** Nothing has been "committed" (saved as an official snapshot) yet, because you haven't asked for that.                                                           |
| Can I make invoices?                   | **No.** That starts around task IMP-11 to IMP-17.                                                                                                                       |
| Is it safe to put real client data in? | **No, never at this stage.** Only fake test data is allowed until the release checks at the very end.                                                                   |

### What comes next (when you give the go-ahead)

| Task       | In simple words                                                                      |
| ---------- | ------------------------------------------------------------------------------------ |
| **IMP-02** | Build the **filing cabinet** (the database) where all records will be stored safely. |
| **IMP-03** | Write the **rule book for messages** between the website and the kitchen.            |
| **IMP-04** | Design the **look and layout**: colours, menus, page skeletons.                      |
| **IMP-05** | Set up the **automatic online checker** (CI) and the test environments.              |

---

## 7. If something goes wrong

| You see                                  | It means                                           | Do this                                                                                |
| ---------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `ERR_PNPM_UNSUPPORTED_ENGINE`            | Your computer has the wrong Node version.          | Install Node 26.14.0 (see README), then try again. Check with `node -v`.               |
| `Port 5173 is in use` / `EADDRINUSE`     | The system (or part of it) is already running.     | Use the one that's running, or press Ctrl + C in its terminal first.                   |
| 🔴 **API unreachable** on the website    | The kitchen is off, or still starting.             | Wait 5 seconds and click **Check again**. If it is still red, restart with `pnpm dev`. |
| `pnpm smoke` shows FAIL                  | Something isn't running.                           | Start the system in another terminal and run it again.                                 |
| Website says **version 0.0.0-dev**       | Normal. No version name was given.                 | Optional: start with `APP_VERSION=0.1.0-dev pnpm dev`.                                 |
| `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` | Someone tried to add a piece less than 3 days old. | Pick an older version. **Don't** switch the safety rule off.                           |

---

## 8. Mini dictionary

| Word                     | Meaning                                                                       |
| ------------------------ | ----------------------------------------------------------------------------- |
| **Front end / web**      | The part you see in the browser.                                              |
| **Back end / API**       | The behind-the-scenes part that does the real work and keeps the rules.       |
| **Worker**               | A helper program for slow jobs (PDFs, emails), so the website stays fast.     |
| **Terminal**             | A text window where you type commands.                                        |
| **Command**              | An instruction you type, like `pnpm dev`.                                     |
| **pnpm**                 | The tool that downloads building pieces and runs project commands.            |
| **Node.js**              | The engine that runs our JavaScript/TypeScript code on a computer.            |
| **Dependency / package** | A ready-made building piece written by someone else.                          |
| **Lockfile**             | The exact shopping receipt of every piece and version.                        |
| **Build**                | Packing the code into its final, efficient form.                              |
| **Port** (3000, 5173…)   | A numbered door on your computer. Each part listens at its own door.          |
| **127.0.0.1**            | "This computer." Only you can reach it; it's not on the internet.             |
| **Health check**         | Asking a part "Are you OK?"                                                   |
| **Request ID**           | A ticket number given to every visit, so problems can be traced.              |
| **Log**                  | The diary each part writes about what it did.                                 |
| **Test**                 | An automatic mini-exam that checks the code does what it should.              |
| **Smoke test**           | A quick "switch it on and see if smoke comes out" check that the basics work. |
| **CI**                   | An online robot that runs all the checks every time someone changes the code. |
| **Commit**               | Saving an official snapshot of the code in its history (git).                 |
| **TypeScript**           | The programming language we use: JavaScript with extra safety labels.         |
| **React / Vite**         | Tools for building and serving the website.                                   |
| **Express**              | The tool the API (kitchen) is built with.                                     |
