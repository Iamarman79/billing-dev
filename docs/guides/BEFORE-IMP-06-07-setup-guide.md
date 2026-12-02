# Before IMP-06 and IMP-07: what I need from you, and how to get it

_Plain-language, step-by-step guide. Written 2026-12-02._

## What IMP-06 and IMP-07 are

| Task       | In simple words                                                                                                                                                                               |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **IMP-06** | The **ID-card office**. People, roles (Admin, Finance, Staff, Viewer), invitations, the audit diary, and the API checking every person's ID card on every request.                            |
| **IMP-07** | The **front door**. Real sign-in, accepting an invitation, password recovery, two-step login codes, and the Team and Activity screens. The test-user buttons stay in development builds only. |

The "ID card" itself is issued by **Supabase Auth**, the sign-in service the project
specs chose. We never store passwords ourselves.

## Checklist (the short version)

| #   | What                                                       | Why                                                                   | Who                 | Time      | Blocking?                                         |
| --- | ---------------------------------------------------------- | --------------------------------------------------------------------- | ------------------- | --------- | ------------------------------------------------- |
| 1   | **A Supabase account and a development project**           | Real sign-in, invites and recovery emails                             | You                 | 15 min    | **Yes, for IMP-07.** IMP-06 can start without it. |
| 2   | **Answers to 9 product questions** (decision D03)          | Who can do what; two-step login rules                                 | You / product owner | 15 min    | **Yes, for IMP-06**                               |
| 3   | **The first administrator's name and email**               | Someone has to be able to invite everyone else                        | You                 | 1 min     | Yes                                               |
| 4   | **Permission to commit** (and ideally a GitHub repository) | IMP-01 to IMP-05 aren't saved anywhere yet; sign-in code needs review | You                 | 10–20 min | Strongly recommended                              |
| 5   | **Say "go ahead with IMP-06 and IMP-07"**                  | I only start tasks you authorize                                      | You                 | —         | Yes                                               |

Not needed yet: Render, Vercel, or a staging or production Supabase project.

---

## Step 1: Create a Supabase development project

There are two options. **Option A is recommended for you.**

### Option A (recommended): a free online "dev" project

It doesn't use your disk (you have about 17 GB free), it's closest to the real thing,
and there's nothing to install.

1. Go to **https://supabase.com** and click **Start your project**. Sign up with GitHub
   or your email. Use a work address if this is for the company.
2. Create an **organization** when asked. Use the company name; the **Free** plan is fine
   for development.
3. Click **New project**:
   - **Name:** `billing-dev` (it must say **dev**; never put real data in it).
   - **Database password:** click **Generate a password**, and save it in your password
     manager. I don't need it.
   - **Region:** the one closest to you (for India: **Mumbai, ap-south-1**).
   - Click **Create new project** and wait about 2 minutes.
4. **Turn off public sign-up.** The system is invite-only.
   - Left menu → **Authentication** → **Sign In / Providers** (on some screens it's
     under **Settings**).
   - Switch **Allow new users to sign up** **off**.
   - Make sure **Email** is **enabled**, and **Confirm email** is **on**.
5. **Tell Supabase where the website lives:**
   - **Authentication** → **URL Configuration**.
   - **Site URL:** `http://127.0.0.1:5173`
   - **Redirect URLs:** add `http://127.0.0.1:5173/**` and `http://localhost:5173/**`.
6. **Turn on two-step codes:**
   - **Authentication** → **Multi-Factor** (or **MFA**).
   - Make sure **TOTP (authenticator app)** is **enabled**. Codes come from apps such as
     Google Authenticator, Microsoft Authenticator or 1Password.
7. **Use the modern signing keys:**
   - **Project Settings** → **JWT Keys** (sometimes called **JWT Signing Keys**).
   - If it offers to **migrate to / start using asymmetric (ECC) signing keys**, do it.
     If it already shows an ECC (P-256) key as current, you're done.
   - This lets our API check ID cards without holding any shared secret.
8. **Copy three values into your private settings file.** I've already created it for
   you, empty, private and never saved to git:
   `company-billing/.local/supabase.env`
   - Open it in VS Code (it's in the hidden `.local` folder; in Finder, press
     **Cmd+Shift+.** to show hidden folders).
   - **Project Settings** → **API Keys**. Copy:
     - **Project URL** → `SUPABASE_URL=` (looks like `https://abcdefgh.supabase.co`)
     - **Publishable key** (starts `sb_publishable_`) → `SUPABASE_PUBLISHABLE_KEY=`
     - **Secret key** (starts `sb_secret_`; click **Reveal**, or **Create secret key**
       if none exists) → `SUPABASE_SECRET_KEY=`
   - Save the file.

> 🔒 **Important:** never paste the **secret key** into this chat, an email, a ticket or
> a screenshot. Just tell me "the Supabase file is filled in". I'll read it only from
> that private file, and only to configure the local API. The publishable key and URL
> are not secret (they end up in the browser anyway), but keeping all three in the file
> is simplest.

**About emails:** in a free project, Supabase sends invitation and recovery emails
itself, limited to a few per hour. That's fine for development. A real sender
(company domain) is decided later with operations (D05). Use **your own** email
addresses for testing, such as `you+admin@company.com` and `you+finance@company.com` if
your mail supports "+" addresses. **Never use client email addresses.**

### Option B: run Supabase on your Mac (no account)

Choose this only if you'd rather not create an account yet. It needs **Docker Desktop**
running and about **3–5 GB** of disk, which is tight on your Mac.

1. Free up some disk space (aim for 25 GB or more free).
2. Open **Docker Desktop** from Applications, accept its prompts, and wait for "Engine
   running".
3. Tell me "use local Supabase". I'll install the Supabase command-line tool and start
   it. Emails are then caught locally in a test inbox at `http://127.0.0.1:54324`, and
   nothing is sent for real.

---

## Step 2: Answer 9 product questions (decision D03)

The specs left these decisions to the product owner. For each one, reply **"accept"**
for the recommendation, or give your choice.

| #   | Question                                                                                            | Recommended answer                                                                                | Why it matters                                      |
| --- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| 1   | **Roles:** confirm 4 roles: Administrator, Finance, Staff, Viewer                                   | Accept                                                                                            | Built into permissions everywhere                   |
| 2   | **Who can see which screens?** (table below)                                                        | Accept the table                                                                                  | The UI and the API both enforce it                  |
| 3   | **Client visibility:** may Staff and Viewers see **all** clients, or only clients assigned to them? | **All clients** for the pilot (small team); assignment can be switched on later                   | "Assigned only" needs someone to manage assignments |
| 4   | **Four-eyes rule (maker-checker):** may the person who prepared an invoice also approve it?         | **No.** A different Finance or Admin person must approve                                          | Classic fraud and error control                     |
| 5   | **Two-step login (MFA):** who must use an authenticator app?                                        | **Required for Administrators and Finance**, optional for Staff and Viewers                       | Protects money and settings                         |
| 6   | **Lost phone / lost MFA:** who can reset it?                                                        | **Another Administrator**, after confirming identity; always recorded in the audit diary          | There's no "email me a new code" for MFA            |
| 7   | **Invitations:** who can invite, and when do invites expire?                                        | **Admins only**, single use, tied to one email address, **expire after 72 hours**                 | Invite-only system                                  |
| 8   | **Who can read the Activity (audit) log?**                                                          | **Administrators only** for now                                                                   | It contains who-did-what across the company         |
| 9   | **Re-confirm identity for risky settings?** (bank details, tax, roles)                              | **Yes:** ask for the password and MFA code again if the last sign-in was more than 15 minutes ago | Stops someone using an unlocked laptop              |

**Proposed screen access** (already built into the UI, pending your OK):

| Screen                                                       |      Admin      | Finance | Staff |     Viewer     |
| ------------------------------------------------------------ | :-------------: | :-----: | :---: | :------------: |
| Dashboard, Invoices list, Invoice details, Clients, Services |       ✅        |   ✅    |  ✅   | ✅ (look only) |
| Create or edit invoice drafts                                |       ✅        |   ✅    |  ✅   |       —        |
| Review and approve invoices, Payments                        |       ✅        |   ✅    |   —   |       —        |
| Team, Activity, Settings                                     |       ✅        |    —    |   —   |       —        |
| Later (P1): Quotes, Recurring, Credit notes, Reports         | as in the specs |         |       |                |

**One small technical choice from IMP-03:** error details are called `fields` (as the
SRS and BSD say), not `fieldErrors` (as the TRD says). Reply **"accept fields"** or
tell me otherwise.

---

## Step 3: The first administrator

Someone must exist before anyone can be invited. Tell me:

- **Full name:**
- **Email address:** one you can receive mail at; it gets the first invitation.

I'll add a one-time, documented "create the first admin" command. It refuses to run if
an admin already exists, so it can't be misused later.

---

## Step 4 (strongly recommended): commit, and a GitHub repository

Today **none of the work from IMP-01 to IMP-05 is saved in git**. Sign-in code is
security-critical, and the project rules require a human review for it, so it's time to
save the work properly.

**4a. Allow commits.** Just say **"commit IMP-01 to IMP-05"**. I'll create a branch and
make one commit per task, with clear messages. Nothing leaves your computer.

**4b. Optional now, needed for the CI robot: GitHub.**

1. Sign up or sign in at **https://github.com**. Use a company organization if you have
   one.
2. Click **New repository**:
   - **Name:** `company-billing`
   - **Private** ✅
   - **Do not** add a README, .gitignore or licence (the project already has them).
   - Click **Create repository** and copy its address (like
     `https://github.com/your-org/company-billing.git`).
3. In the VS Code terminal, run `brew install gh`, then `gh auth login`. Choose
   **GitHub.com → HTTPS → Login with a web browser** and follow the prompts. **You** do
   this login, not me.
4. Tell me the repository address and **"push to GitHub"**. I'll push, and then guide
   you through turning on branch protection and the CI checks (about 5 clicks).

---

## Step 5: Tell me to start

When you're ready, send something like:

> Supabase file is filled in (Option A). Accept all 9 recommendations and `fields`.
> First admin: Jane Doe, jane@company.com. Commit IMP-01 to IMP-05. Go ahead with IMP-06
> and IMP-07.

Change anything you like. Partial answers are fine too, and I'll ask only about what's
missing.

---

## What I will NOT need

- Your Supabase account password, the database password, or any login of yours.
- The secret key in chat. It stays in `.local/supabase.env`.
- Real client data, or real customer email addresses.
- Render, Vercel, or staging or production projects (later, with IMP-05 follow-ups and
  release tasks).

## What happens next (so you know what to expect)

1. **IMP-06 (about 3 days of work):**
   - database tables for people, roles, permissions, invitations and the audit diary;
   - the API checks the Supabase ID card on every request, then checks the person is
     still active and allowed;
   - the "first admin" command;
   - tests that deactivated users are refused even with an old ID card, and that the
     last admin can't be removed.
2. **IMP-07 (about 3 days of work):**
   - real Sign in, Accept invitation and Recover access screens, plus two-step codes;
   - the Team screen (invite, change role, deactivate);
   - the Activity screen;
   - sign-out clears everything.
3. A plain-language guide and test checklist, like the earlier ones.
