-- M03a payments ledger: immutable payments, append-only allocations and full reversals,
-- with balance integrity enforced at commit.
-- IMP-21 | BSD-006 §12 | SR-08.1–3, SR-X03 | AT-12, AT-13
--
-- Same-currency allocation only: cross-currency settlement needs an approved policy
-- (BSD-006 §12 "cross-currency gated"); partial reversal is deferred pending approval.

CREATE TABLE billing.payments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id         uuid           NOT NULL REFERENCES billing.clients (id) ON DELETE RESTRICT,
  amount            numeric(20,6)  NOT NULL CHECK (amount > 0),
  currency          varchar(3)     NOT NULL REFERENCES billing.currencies (code),
  payment_date      date           NOT NULL,
  method            varchar(32)    NOT NULL CHECK (method IN ('BANK', 'UPI', 'CASH', 'CHEQUE', 'CARD', 'WIRE', 'OTHER')),
  method_detail     varchar(100),
  reference         varchar(100),
  evidence_id       uuid           REFERENCES billing.documents (id) ON DELETE RESTRICT,
  recorded_by       uuid           NOT NULL REFERENCES billing.users (id) ON DELETE RESTRICT,
  reporting_rate_id uuid           REFERENCES billing.exchange_rates (id) ON DELETE RESTRICT,
  reporting_rate    numeric(24,12) NOT NULL CHECK (reporting_rate > 0),
  reporting_amount  numeric(20,6)  NOT NULL CHECK (reporting_amount > 0),
  request_id        uuid           NOT NULL,
  created_at        timestamptz    NOT NULL DEFAULT now(),
  CHECK (method <> 'OTHER' OR length(btrim(coalesce(method_detail, ''))) >= 3)
);
CREATE INDEX payments_client_idx ON billing.payments (client_id, payment_date, id); -- DB-03
CREATE INDEX payments_duplicate_idx ON billing.payments (method, reference, payment_date, amount); -- warn, not unique

CREATE TABLE billing.payment_allocations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id      uuid           NOT NULL REFERENCES billing.payments (id) ON DELETE RESTRICT,
  invoice_id      uuid           NOT NULL REFERENCES billing.invoices (id) ON DELETE RESTRICT,
  kind            varchar(32)    NOT NULL CHECK (kind IN ('APPLY', 'DEALLOCATE')),
  reverses_id     uuid           UNIQUE REFERENCES billing.payment_allocations (id) ON DELETE RESTRICT,
  amount          numeric(20,6)  NOT NULL CHECK (amount > 0),
  invoice_amount  numeric(20,6)  NOT NULL CHECK (invoice_amount > 0),
  conversion_rate numeric(24,12) NOT NULL DEFAULT 1,
  rate_id         uuid           REFERENCES billing.exchange_rates (id) ON DELETE RESTRICT,
  effective_date  date           NOT NULL,
  actor_id        uuid           NOT NULL REFERENCES billing.users (id) ON DELETE RESTRICT,
  request_id      uuid           NOT NULL,
  created_at      timestamptz    NOT NULL DEFAULT now(),
  CHECK ((kind = 'DEALLOCATE') = (reverses_id IS NOT NULL)),
  -- Same currency only (cross-currency gated): rate 1, equal amounts, no rate row.
  CHECK (conversion_rate = 1 AND amount = invoice_amount AND rate_id IS NULL)
);
CREATE INDEX payment_allocations_invoice_idx ON billing.payment_allocations (invoice_id, effective_date, id);
CREATE INDEX payment_allocations_payment_idx ON billing.payment_allocations (payment_id, effective_date, id);

CREATE TABLE billing.payment_reversals (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id     uuid          NOT NULL UNIQUE REFERENCES billing.payments (id) ON DELETE RESTRICT,
  amount         numeric(20,6) NOT NULL CHECK (amount > 0),
  effective_date date          NOT NULL,
  reason         varchar(500)  NOT NULL CHECK (length(btrim(reason)) >= 3),
  actor_id       uuid          NOT NULL REFERENCES billing.users (id) ON DELETE RESTRICT,
  request_id     uuid          NOT NULL,
  created_at     timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX payment_reversals_date_idx ON billing.payment_reversals (effective_date, payment_id); -- DB-12

-- Shape rules checked per row.
CREATE FUNCTION billing.payment_allocations_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  p record;
  inv record;
  orig record;
BEGIN
  SELECT client_id, currency, payment_date INTO p FROM billing.payments WHERE id = NEW.payment_id;
  SELECT client_id, currency, state INTO inv FROM billing.invoices WHERE id = NEW.invoice_id;
  IF NEW.kind = 'APPLY' THEN
    IF inv.state <> 'ISSUED' THEN
      RAISE EXCEPTION 'payments can only be allocated to issued invoices' USING ERRCODE = '23514';
    END IF;
    IF inv.client_id <> p.client_id THEN
      RAISE EXCEPTION 'the invoice belongs to another client' USING ERRCODE = '23514';
    END IF;
    IF inv.currency <> p.currency THEN
      RAISE EXCEPTION 'the invoice is in another currency' USING ERRCODE = '23514';
    END IF;
    IF NEW.effective_date < p.payment_date THEN
      RAISE EXCEPTION 'an allocation cannot be dated before its payment' USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT payment_id, invoice_id, kind, amount, invoice_amount INTO orig
      FROM billing.payment_allocations WHERE id = NEW.reverses_id;
    IF orig.kind <> 'APPLY' OR orig.payment_id <> NEW.payment_id OR orig.invoice_id <> NEW.invoice_id
       OR orig.amount <> NEW.amount OR orig.invoice_amount <> NEW.invoice_amount THEN
      RAISE EXCEPTION 'a deallocation must exactly reverse its original allocation' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER payment_allocations_guard BEFORE INSERT ON billing.payment_allocations
  FOR EACH ROW EXECUTE FUNCTION billing.payment_allocations_guard();

CREATE FUNCTION billing.payment_reversals_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  p record;
BEGIN
  SELECT amount, payment_date INTO p FROM billing.payments WHERE id = NEW.payment_id;
  IF NEW.amount <> p.amount THEN
    RAISE EXCEPTION 'only full reversals are allowed (partial reversal pending approval)' USING ERRCODE = '23514';
  END IF;
  IF NEW.effective_date < p.payment_date THEN
    RAISE EXCEPTION 'a reversal cannot be dated before its payment' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER payment_reversals_guard BEFORE INSERT ON billing.payment_reversals
  FOR EACH ROW EXECUTE FUNCTION billing.payment_reversals_guard();

-- Ledger rows are never changed or deleted, not even by the owner.
CREATE TRIGGER payments_immutable BEFORE UPDATE OR DELETE ON billing.payments
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();
CREATE TRIGGER payment_allocations_immutable BEFORE UPDATE OR DELETE ON billing.payment_allocations
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();
CREATE TRIGGER payment_reversals_immutable BEFORE UPDATE OR DELETE ON billing.payment_reversals
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();

-- Balances (BSD-006 §12 invariants). Net allocation = APPLY − DEALLOCATE.
CREATE VIEW billing.payment_balances AS
SELECT p.id AS payment_id, p.client_id, p.currency, p.amount,
       (r.payment_id IS NOT NULL) AS reversed,
       coalesce(sum(CASE a.kind WHEN 'APPLY' THEN a.amount ELSE -a.amount END), 0) AS allocated,
       CASE WHEN r.payment_id IS NOT NULL THEN 0
            ELSE p.amount - coalesce(sum(CASE a.kind WHEN 'APPLY' THEN a.amount ELSE -a.amount END), 0) END AS available
  FROM billing.payments p
  LEFT JOIN billing.payment_reversals r ON r.payment_id = p.id
  LEFT JOIN billing.payment_allocations a ON a.payment_id = p.id
 GROUP BY p.id, r.payment_id;

-- Outstanding = issued total − net allocations (credits join this with M03b).
CREATE VIEW billing.invoice_balances AS
SELECT i.id AS invoice_id, i.client_id, i.currency, i.state, i.due_date, s.total,
       coalesce(sum(CASE a.kind WHEN 'APPLY' THEN a.invoice_amount ELSE -a.invoice_amount END), 0) AS paid,
       s.total - coalesce(sum(CASE a.kind WHEN 'APPLY' THEN a.invoice_amount ELSE -a.invoice_amount END), 0) AS balance
  FROM billing.invoices i
  JOIN billing.invoice_snapshots s ON s.invoice_id = i.id
  LEFT JOIN billing.payment_allocations a ON a.invoice_id = i.id
 GROUP BY i.id, s.total;

-- At commit: no payment over-allocated, a reversed payment has nothing left allocated,
-- and no invoice is paid beyond its total (no negative balance), whatever the code path.
CREATE FUNCTION billing.payment_ledger_integrity() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  pay_id uuid;
  inv_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'payment_allocations' THEN
    pay_id := NEW.payment_id;
    inv_id := NEW.invoice_id;
  ELSE
    pay_id := NEW.payment_id;
  END IF;
  IF EXISTS (SELECT 1 FROM billing.payment_balances b WHERE b.payment_id = pay_id
              AND (b.allocated < 0 OR b.allocated > b.amount OR (b.reversed AND b.allocated <> 0))) THEN
    RAISE EXCEPTION 'payment % is over-allocated or still allocated after reversal', pay_id USING ERRCODE = '23514';
  END IF;
  IF inv_id IS NOT NULL AND EXISTS (SELECT 1 FROM billing.invoice_balances b WHERE b.invoice_id = inv_id
              AND (b.balance < 0 OR b.paid < 0)) THEN
    RAISE EXCEPTION 'invoice % would be paid beyond its total', inv_id USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER payment_allocations_integrity AFTER INSERT ON billing.payment_allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing.payment_ledger_integrity();
CREATE CONSTRAINT TRIGGER payment_reversals_integrity AFTER INSERT ON billing.payment_reversals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing.payment_ledger_integrity();

-- Must match database/grants.manifest.json. Ledger: INSERT + SELECT only.
GRANT SELECT, INSERT ON billing.payments, billing.payment_allocations, billing.payment_reversals TO billing_api;
GRANT SELECT ON billing.payments, billing.payment_allocations, billing.payment_reversals,
  billing.payment_balances, billing.invoice_balances TO billing_worker, billing_support;
GRANT SELECT ON billing.payment_balances, billing.invoice_balances TO billing_api;
