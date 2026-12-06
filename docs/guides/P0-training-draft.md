# Training draft: everyday billing (P0)

_IMP-25. Draft for review by product and finance. Covers what exists today: sign-in,
clients and services, invoices, approval, issuing, PDFs, payments and the dashboard.
Practice only with made-up data until go-live is approved._

## Who does what

| Role              | Can                                                                                                   | Cannot                           |
| ----------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------- |
| **Staff**         | Add clients and services; create and submit invoices                                                  | Approve, issue, record payments  |
| **Finance**       | Everything Staff can, plus approve someone else's invoice, issue, cancel, record and reverse payments | Approve an invoice they prepared |
| **Administrator** | Everything, plus team, company settings, numbering and the invoice template                           | Approve an invoice they prepared |
| **Viewer**        | See the dashboard, clients, services and invoices; download PDFs                                      | Change anything; see payments    |

Administrators and Finance must use two-step sign-in (an authenticator app).

## 1. Sign in

Open the app, sign in with your email and password, then enter the 6-digit code from
your authenticator app. After 60 minutes, sensitive actions ask you to sign in again.

## 2. Create an invoice

1. **Invoices → New invoice.**
2. Pick the client. The currency, due date and place of supply fill in by themselves.
3. **Add service**, or **Add line** for a one-off item. Check the totals on the right.
4. The draft saves itself. "All changes saved" means it is safe to leave.
5. Fix anything listed under **Before you can submit**, then **Submit for approval**.

If someone else edits the same draft, you'll be asked whether to load their version or
keep yours. Nothing is lost silently.

## 3. Approve or return (Finance/Admin)

Open the invoice → **Review**. Check client, lines, tax and total. Then **Approve**, or
**Return** with a reason. You can never approve an invoice you prepared: ask a colleague.

## 4. Issue

**Issue invoice** gives it the next official number and freezes it. This cannot be
undone. After a few seconds "PDF ready" appears: **Download PDF**. The link works for 5
minutes; ask for a new one any time.

Mistakes after issuing: **Cancel** (with a reason) is allowed only within 24 hours _(to be
confirmed by finance)_. The number stays used ("void") forever. Later corrections will use
credit notes (coming next).

## 5. Record a payment (Finance/Admin)

1. **Payments → Record payment.**
2. Client, amount, date, method and the bank/UPI/cheque reference.
3. Under **Apply to invoices**, enter how much goes to each open invoice. Anything left
   over stays **unapplied** on the client's account.
4. **Record payment.** The invoices update to _Partially paid_ or _Paid_.

If the app warns **This may be a duplicate**, check that you haven't entered it before.

**Bounced or wrong payment:** open it → **Reverse payment** → give a reason. The whole
payment is reversed and the invoices become due again. Entries are never edited or
deleted; the history always shows what happened.

## 6. Dashboard

Billed, collected, outstanding and overdue for this financial year, **one row per
currency** (rupees and dollars are never added together), plus work waiting for you. "Not
available" means the figure couldn't load: it never means zero.

## 7. Practice checklist (walkthrough)

Use the checklist in [IMP-12 to IMP-20 explained simply](IMP-12-20-explained-simply.md)
section 3, then:

| #   | Do                                                            | Expect                                                   | ✅/❌ |
| --- | ------------------------------------------------------------- | -------------------------------------------------------- | ----- |
| 1   | Record ₹5,000 against an issued ₹11,800 invoice               | Invoice: _Partially paid_, ₹6,800 due                    |       |
| 2   | Record ₹6,800 more                                            | _Paid_, ₹0 due                                           |       |
| 3   | Try to apply ₹1 more                                          | Refused: it would overpay the invoice                    |       |
| 4   | Reverse the ₹6,800 payment with a reason                      | _Partially paid_ again; the reason shows on the payment  |       |
| 5   | Dashboard                                                     | Billed and collected changed by exactly those amounts    |       |
| 6   | Sign in as a Viewer                                           | No Payments menu; invoices visible; no buttons to change |       |
| 7   | Use only the keyboard (Tab, Enter, Esc) for one whole invoice | Everything reachable, focus always visible               |       |

Write down anything confusing: it goes into the defect triage list in the
[G4 evidence pack](../handover/G4-gate-evidence-pack.md).

## Getting help

_To be completed: support contact and escalation path (D05/IMP-39)._
