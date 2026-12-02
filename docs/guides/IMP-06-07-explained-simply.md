# IMP-06 and IMP-07: real sign-in, explained simply

_A guide for anyone. Written 2026-12-02._

## 1. What changed

Until now the app's doors were locked for everyone, and only fake "test users" could look
around. Now **real people can sign in**:

| Part                         | In plain words                                                                                                                                                                                     |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ID cards** (IMP-06)        | Supabase checks your password and issues a digital ID card (a "token"). Our system checks that card on **every single click**: is it genuine, is it current, and is this person still active here? |
| **Who's who** (IMP-06)       | Our own database decides your role (Administrator, Finance, Staff or Viewer) and what you may do. Supabase only proves who you are.                                                                |
| **The front door** (IMP-07)  | Real **Sign in**, **Accept invitation**, **Forgot password** and **two-step code** pages.                                                                                                          |
| **Team screen** (IMP-07)     | Admins invite people, change roles, switch someone off (instantly), or reset a lost authenticator.                                                                                                 |
| **Activity screen** (IMP-07) | A permanent diary of who did what, and when, including refused attempts. Nobody can edit or delete it, not even the database owner.                                                                |

### Your rules (decision D03), now enforced

- **Invite only.** Nobody can sign themselves up.
- **Admins and Finance must use an authenticator app** (a 6-digit code from Google
  Authenticator, Microsoft Authenticator or 1Password).
- **Only admins** can invite people, change the team, or read the activity diary.
- **Only another admin** can reset someone's lost authenticator.
- **Sensitive team changes** ask you to confirm your password and code again if your last
  sign-in was **more than 60 minutes ago**.
- **There must always be at least one active administrator.** The system refuses to
  remove the last one.
- **Switching someone off takes effect immediately**, even if they're in the middle of a
  session.

---

## 2. Your steps to get the first two administrators in

### Step 1: make sure Supabase can email you both ⚠️

Supabase's free built-in email service only sends to people who are **members of your
Supabase organization**, and only about **2 emails per hour**.

Choose one option.

**Option A (quick): add both addresses as members of your Supabase organization.**

1. Supabase dashboard → your organization (top-left) → **Team** (or
   **Organization settings → Team**).
2. Invite `hello@pagezerosolutions.com` (and `a.mansury2000@gmail.com`, if that isn't the
   address you log in to Supabase with).
3. Accept those Supabase invitations from each inbox.

**Option B (proper, needed later anyway):** set up your own email sender (custom SMTP,
for example Brevo, Resend or Postmark) under **Project Settings → Authentication → SMTP
Settings**. This removes both limits. It's decision D05, for later.

### Step 2: two small Supabase settings

1. **Authentication → URL Configuration:** make sure Redirect URLs include
   `http://127.0.0.1:5173/**`.
2. **Authentication → Policies** (or **Providers → Email**): set the **minimum password
   length to 12**, to match the app.

### Step 3: restart the app

In the terminal where the app runs, press **Ctrl + C**, then:

```sh
pnpm db:up      # the local database (also applies the new tables)
pnpm dev        # now with real sign-in
```

### Step 4: send the two administrator invitations

In a **second** terminal, in the project folder:

```sh
pnpm admin:bootstrap -- --email a.mansury2000@gmail.com --name "Arman"
pnpm admin:bootstrap -- --email hello@pagezerosolutions.com --name "Pagezero solutions"
```

Each prints `Invitation sent to … (Administrator).` If it says Supabase didn't send the
email, it explains why. Usually it's Step 1, or the 2-emails-per-hour limit: wait, then
run the same command again. Running it again simply resends.

> The emailed link expires fairly quickly (Supabase's default is about an hour). If it
> expires, run the same command again **before** anyone has accepted. Once one
> administrator has joined, further invitations come from the **Team** screen instead.

### Step 5: accept, and set up the authenticator

1. Open the email and click the link. It opens `http://127.0.0.1:5173/invite`, so the
   app must be running.
2. Enter your name and a password (at least 12 characters), then **Accept and continue**.
3. You're taken to **Two-step verification**. Scan the QR code with your authenticator
   app and type the 6-digit code.
4. You land on the dashboard, signed in for real, as **Administrator**.

Repeat for the second administrator, ideally on a different computer or in a private
browser window.

---

## 3. Test checklist

| #   | Do this                                                              | You should see                                                                   | ✅/❌ |
| --- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----- |
| 1   | Accept your invitation (Step 5)                                      | Name/password form, then the QR code                                             |       |
| 2   | Finish MFA                                                           | Dashboard, with your name in the header                                          |       |
| 3   | Open **Team**                                                        | You and the second admin (or their pending invitation)                           |       |
| 4   | Your own row                                                         | **No** "Deactivate" or "Reset two-step" buttons on yourself                      |       |
| 5   | Open **Activity**                                                    | "First administrator invited", "Invitation accepted" …                           |       |
| 6   | Sign out, then sign in again                                         | Email + password, then the 6-digit code                                          |       |
| 7   | Wrong password                                                       | A generic error (doesn't say whether the account exists)                         |       |
| 8   | **Forgot your password?** with any email                             | "If an account exists…" (same message for every address)                         |       |
| 9   | As admin 1, change admin 2 to **Viewer** and back                    | It works, and both changes appear in Activity                                    |       |
| 10  | Try to make **yourself** a Viewer while you're the only active admin | "At least one active administrator must remain."                                 |       |
| 11  | Deactivate admin 2 while they're signed in elsewhere                 | Their next action that loads data (e.g. opening Team or Activity) signs them out |       |
| 12  | Reactivate admin 2                                                   | They can sign in again                                                           |       |
| 13  | After more than 60 minutes signed in, try a Team change              | "Confirm it's you" asks for your password and code, then continues               |       |
| 14  | (Optional) Invite a test person with an address Supabase can email   | "Invitation sent", pending in Team                                               |       |

---

## 4. What we found and fixed while building it

| Found                                                                                                                                                 | Fixed                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Your Supabase settings file had the **dashboard address** instead of the project's API address.                                                       | Corrected it. The app now rejects that mistake with a clear message.                          |
| A safety rule ("keep at least one admin") wrongly blocked the very first non-admin user. Found by a **live test against your real Supabase project**. | Narrowed the rule to only act when an admin would actually be removed.                        |
| My live test temporarily changed your local database's internal passwords (a side effect of testing on the same server).                              | Restored them. The test tools now **refuse** to run on a server holding your real local data. |
| Pop-up windows didn't return keyboard focus to the button that opened them.                                                                           | Fixed (an accessibility requirement).                                                         |
| On a phone, the Team page scrolled sideways.                                                                                                          | Fixed. Tested at 320 pixels wide.                                                             |
| Supabase's free mailer only emails organization members (see Step 1).                                                                                 | The bootstrap command explains this if it happens.                                            |

---

## 5. Where things stand

| Task                                            | State                                                                                                                                       |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| IMP-06 (ID checking, roles, invitations, audit) | ✅ Built, ~60 automated tests plus a live Supabase check. Awaiting review; reviewing sign-in code is **mandatory** under the project rules. |
| IMP-07 (sign-in pages, Team, Activity)          | ✅ Built, 110 screen tests plus 49 browser tests. Awaiting **your real sign-in test** (section 3) and review.                               |
| Saved in git?                                   | Sprint 1 is committed (`e2ea075`). IMP-06/07 are committed with IMP-08 to IMP-10 (`ca395c9`).                                               |

**Next in the plan:** IMP-08, company settings: legal details, registrations, bank
accounts, numbering.
