-- M03b credit notes, credit applications, receipts and settlements.
-- IMP-26 | BSD-006 §12 "Credits, receipts and settlement", TX-03 | SR-12.1–2, SR-15.1–2 | AT-14/15
--
-- Conservative until finance approves (D02):
--   * a credit note applies only to its original invoice; unused credit stays visible as
--     client credit (no refunds, no transfer to other invoices);
--   * credit notes cannot be cancelled, and an invoice with a credit note cannot be
--     cancelled;
--   * statutory (IRP) registration of credit notes is not built: the API refuses to issue a
--     credit note for an e-invoicing registration (conditional IRP gate).
-- Caps: per original line (quantity and taxable value) and per original tax component,
-- across every issued or statutory-pending credit, checked at commit.

-- ---------------------------------------------------------------- credit notes
CREATE TABLE billing.credit_notes (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id        uuid          NOT NULL REFERENCES billing.invoices (id) ON DELETE RESTRICT,
  client_id         uuid          NOT NULL REFERENCES billing.clients (id) ON DELETE RESTRICT,
  registration_id   uuid          NOT NULL REFERENCES billing.tax_registrations (id) ON DELETE RESTRICT,
  currency          varchar(3)    NOT NULL REFERENCES billing.currencies (code),
  state             varchar(32)   NOT NULL DEFAULT 'DRAFT'
                    CHECK (state IN ('DRAFT', 'APPROVED', 'STATUTORY_PENDING', 'ISSUED', 'CANCELLED')),
  revision          integer       NOT NULL DEFAULT 1 CHECK (revision >= 1),
  reason            varchar(500)  NOT NULL CHECK (length(btrim(reason)) >= 3),
  taxable           numeric(20,6) NOT NULL DEFAULT 0 CHECK (taxable >= 0),
  tax_total         numeric(20,6) NOT NULL DEFAULT 0 CHECK (tax_total >= 0),
  total             numeric(20,6) NOT NULL DEFAULT 0 CHECK (total >= 0),
  created_by        uuid          NOT NULL REFERENCES billing.users (id) ON DELETE RESTRICT,
  approved_by       uuid          REFERENCES billing.users (id) ON DELETE RESTRICT,
  approved_revision integer,
  approved_at       timestamptz,
  issue_date        date,
  issued_at         timestamptz,
  issued_by         uuid          REFERENCES billing.users (id) ON DELETE RESTRICT,
  snapshot          jsonb,
  snapshot_hash     varchar(64)   CHECK (snapshot_hash ~ '^[0-9a-f]{64}$'),
  created_at        timestamptz   NOT NULL DEFAULT now(),
  updated_at        timestamptz   NOT NULL DEFAULT now(),
  CHECK (total = taxable + tax_total),
  -- Maker-checker (D03 #4), also for credits: the preparer never approves.
  CHECK (approved_by IS NULL OR approved_by <> created_by),
  CHECK (state NOT IN ('APPROVED', 'STATUTORY_PENDING', 'ISSUED')
         OR (approved_by IS NOT NULL AND approved_revision = revision AND approved_at IS NOT NULL)),
  CHECK (state NOT IN ('STATUTORY_PENDING', 'ISSUED')
         OR (snapshot IS NOT NULL AND snapshot_hash IS NOT NULL AND issue_date IS NOT NULL
             AND issued_at IS NOT NULL AND issued_by IS NOT NULL AND total > 0))
);
CREATE INDEX credit_notes_invoice_idx ON billing.credit_notes (invoice_id, state);
CREATE INDEX credit_notes_client_idx ON billing.credit_notes (client_id, created_at, id);

CREATE FUNCTION billing.credit_notes_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  inv record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT state, client_id, registration_id, currency INTO inv
      FROM billing.invoices WHERE id = NEW.invoice_id FOR SHARE;
    IF inv.state IS DISTINCT FROM 'ISSUED' THEN
      RAISE EXCEPTION 'a credit note needs an issued original invoice' USING ERRCODE = '23514';
    END IF;
    IF inv.client_id <> NEW.client_id OR inv.registration_id <> NEW.registration_id OR inv.currency <> NEW.currency THEN
      RAISE EXCEPTION 'a credit note keeps its invoice''s client, registration and currency' USING ERRCODE = '23514';
    END IF;
    IF NEW.state <> 'DRAFT' THEN
      RAISE EXCEPTION 'credit notes start as drafts' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.invoice_id <> OLD.invoice_id OR NEW.client_id <> OLD.client_id OR NEW.registration_id <> OLD.registration_id
     OR NEW.currency <> OLD.currency OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a credit note''s original, client and currency never change' USING ERRCODE = '42501';
  END IF;
  IF OLD.state IN ('ISSUED', 'STATUTORY_PENDING', 'CANCELLED') THEN
    RAISE EXCEPTION 'an issued credit note is immutable' USING ERRCODE = '42501';
  END IF;
  -- Not yet available: statutory registration and cancellation need approved paths (D02).
  IF NOT ((OLD.state = 'DRAFT' AND NEW.state IN ('DRAFT', 'APPROVED'))
       OR (OLD.state = 'APPROVED' AND NEW.state IN ('DRAFT', 'ISSUED'))) THEN
    RAISE EXCEPTION 'credit note state cannot go from % to %', OLD.state, NEW.state USING ERRCODE = '42501';
  END IF;
  IF NEW.state = 'ISSUED' THEN
    SELECT state INTO inv FROM billing.invoices WHERE id = NEW.invoice_id FOR SHARE;
    IF inv.state IS DISTINCT FROM 'ISSUED' THEN
      RAISE EXCEPTION 'the original invoice is no longer issued' USING ERRCODE = '23514';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER credit_notes_guard BEFORE INSERT OR UPDATE ON billing.credit_notes
  FOR EACH ROW EXECUTE FUNCTION billing.credit_notes_guard();
CREATE TRIGGER credit_notes_no_delete BEFORE DELETE ON billing.credit_notes
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();

-- ---------------------------------------------------------------- credit lines and taxes
CREATE TABLE billing.credit_note_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  credit_note_id  uuid          NOT NULL REFERENCES billing.credit_notes (id) ON DELETE RESTRICT,
  invoice_item_id uuid          NOT NULL REFERENCES billing.invoice_items (id) ON DELETE RESTRICT,
  quantity        numeric(20,6) CHECK (quantity > 0), -- NULL: value-only credit
  taxable         numeric(20,6) NOT NULL CHECK (taxable > 0),
  tax_total       numeric(20,6) NOT NULL CHECK (tax_total >= 0),
  total           numeric(20,6) NOT NULL CHECK (total > 0),
  UNIQUE (credit_note_id, invoice_item_id),
  CHECK (total = taxable + tax_total)
);
CREATE INDEX credit_note_items_item_idx ON billing.credit_note_items (invoice_item_id);

CREATE TABLE billing.credit_note_taxes (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  credit_note_item_id uuid          NOT NULL REFERENCES billing.credit_note_items (id) ON DELETE RESTRICT,
  invoice_tax_id      uuid          NOT NULL REFERENCES billing.invoice_taxes (id) ON DELETE RESTRICT,
  code                varchar(32)   NOT NULL,
  rate                numeric(12,6) NOT NULL CHECK (rate >= 0),
  amount              numeric(20,6) NOT NULL CHECK (amount >= 0),
  UNIQUE (credit_note_item_id, invoice_tax_id)
);
CREATE INDEX credit_note_taxes_tax_idx ON billing.credit_note_taxes (invoice_tax_id);

-- Lines change only while the credit note is a DRAFT, and only reference the original
-- invoice's own lines and tax components.
CREATE FUNCTION billing.credit_note_items_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  cn record;
  row_note uuid;
BEGIN
  row_note := CASE WHEN TG_OP = 'DELETE' THEN OLD.credit_note_id ELSE NEW.credit_note_id END;
  SELECT state, invoice_id INTO cn FROM billing.credit_notes WHERE id = row_note FOR SHARE;
  IF cn.state IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'credit lines can only change while the credit note is a draft' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.credit_note_id <> OLD.credit_note_id OR NEW.invoice_item_id <> OLD.invoice_item_id) THEN
    RAISE EXCEPTION 'a credit line keeps its credit note and original line' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM billing.invoice_items WHERE id = NEW.invoice_item_id AND invoice_id = cn.invoice_id) THEN
    RAISE EXCEPTION 'a credit line must credit a line of the original invoice' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER credit_note_items_guard BEFORE INSERT OR UPDATE OR DELETE ON billing.credit_note_items
  FOR EACH ROW EXECUTE FUNCTION billing.credit_note_items_guard();

CREATE FUNCTION billing.credit_note_taxes_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  item record;
  row_item uuid;
BEGIN
  row_item := CASE WHEN TG_OP = 'DELETE' THEN OLD.credit_note_item_id ELSE NEW.credit_note_item_id END;
  SELECT ci.invoice_item_id, cn.state INTO item
    FROM billing.credit_note_items ci JOIN billing.credit_notes cn ON cn.id = ci.credit_note_id
   WHERE ci.id = row_item FOR SHARE OF cn;
  IF item.state IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'credit taxes can only change while the credit note is a draft' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NOT EXISTS (SELECT 1 FROM billing.invoice_taxes t WHERE t.id = NEW.invoice_tax_id
                    AND t.invoice_item_id = item.invoice_item_id AND t.code = NEW.code AND t.rate = NEW.rate) THEN
    RAISE EXCEPTION 'a credit tax must copy a tax component of the original line' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER credit_note_taxes_guard BEFORE INSERT OR UPDATE OR DELETE ON billing.credit_note_taxes
  FOR EACH ROW EXECUTE FUNCTION billing.credit_note_taxes_guard();

-- At commit, whenever a credit note becomes issued (or statutory pending): no original
-- line or tax component is credited beyond its value, across all such credits (AT-14).
CREATE FUNCTION billing.credit_cap_integrity() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state NOT IN ('ISSUED', 'STATUTORY_PENDING') THEN RETURN NULL; END IF;
  IF EXISTS (
    SELECT 1
      FROM billing.invoice_items ii
      JOIN billing.credit_note_items ci ON ci.invoice_item_id = ii.id
      JOIN billing.credit_notes cn ON cn.id = ci.credit_note_id AND cn.state IN ('ISSUED', 'STATUTORY_PENDING')
     WHERE ii.invoice_id = NEW.invoice_id
     GROUP BY ii.id, ii.taxable, ii.quantity
    HAVING sum(ci.taxable) > ii.taxable OR (ii.quantity IS NOT NULL AND coalesce(sum(ci.quantity), 0) > ii.quantity)
  ) OR EXISTS (
    SELECT 1
      FROM billing.invoice_taxes it
      JOIN billing.invoice_items ii ON ii.id = it.invoice_item_id AND ii.invoice_id = NEW.invoice_id
      JOIN billing.credit_note_taxes ct ON ct.invoice_tax_id = it.id
      JOIN billing.credit_note_items ci ON ci.id = ct.credit_note_item_id
      JOIN billing.credit_notes cn ON cn.id = ci.credit_note_id AND cn.state IN ('ISSUED', 'STATUTORY_PENDING')
     GROUP BY it.id, it.amount
    HAVING sum(ct.amount) > it.amount
  ) THEN
    RAISE EXCEPTION 'invoice % would be credited beyond its original lines or taxes', NEW.invoice_id USING ERRCODE = '23514';
  END IF;
  IF (SELECT taxable <> coalesce((SELECT sum(taxable) FROM billing.credit_note_items WHERE credit_note_id = NEW.id), 0)
             OR tax_total <> coalesce((SELECT sum(ct.amount) FROM billing.credit_note_taxes ct
                                         JOIN billing.credit_note_items ci ON ci.id = ct.credit_note_item_id
                                        WHERE ci.credit_note_id = NEW.id), 0)
        FROM billing.credit_notes WHERE id = NEW.id) THEN
    RAISE EXCEPTION 'credit note % totals do not match its lines', NEW.id USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER credit_notes_cap AFTER UPDATE ON billing.credit_notes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing.credit_cap_integrity();

-- An invoice that has been credited can no longer be cancelled (use credits only).
CREATE FUNCTION billing.invoices_credit_cancel_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM billing.credit_notes WHERE invoice_id = NEW.id AND state IN ('ISSUED', 'STATUTORY_PENDING')) THEN
    RAISE EXCEPTION 'an invoice with a credit note cannot be cancelled' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER invoices_credit_cancel_guard BEFORE UPDATE OF state ON billing.invoices
  FOR EACH ROW WHEN (NEW.state = 'CANCELLED' AND OLD.state IS DISTINCT FROM 'CANCELLED')
  EXECUTE FUNCTION billing.invoices_credit_cancel_guard();

-- ---------------------------------------------------------------- credit applications
CREATE TABLE billing.credit_applications (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  credit_note_id uuid          NOT NULL REFERENCES billing.credit_notes (id) ON DELETE RESTRICT,
  invoice_id     uuid          NOT NULL REFERENCES billing.invoices (id) ON DELETE RESTRICT,
  kind           varchar(32)   NOT NULL CHECK (kind IN ('APPLY', 'RELEASE')),
  reverses_id    uuid          UNIQUE REFERENCES billing.credit_applications (id) ON DELETE RESTRICT,
  amount         numeric(20,6) NOT NULL CHECK (amount > 0),
  effective_date date          NOT NULL,
  actor_id       uuid          NOT NULL REFERENCES billing.users (id) ON DELETE RESTRICT,
  request_id     uuid          NOT NULL,
  created_at     timestamptz   NOT NULL DEFAULT now(),
  CHECK ((kind = 'RELEASE') = (reverses_id IS NOT NULL))
);
CREATE INDEX credit_applications_note_idx ON billing.credit_applications (credit_note_id, effective_date, id);
CREATE INDEX credit_applications_invoice_idx ON billing.credit_applications (invoice_id, effective_date, id);

CREATE FUNCTION billing.credit_applications_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  cn record;
  orig record;
BEGIN
  SELECT state, invoice_id INTO cn FROM billing.credit_notes WHERE id = NEW.credit_note_id;
  IF cn.state IS DISTINCT FROM 'ISSUED' THEN
    RAISE EXCEPTION 'only an issued credit note can be applied' USING ERRCODE = '23514';
  END IF;
  -- No cross-invoice use until a policy is approved (D02).
  IF NEW.invoice_id <> cn.invoice_id THEN
    RAISE EXCEPTION 'a credit note applies only to its original invoice' USING ERRCODE = '23514';
  END IF;
  IF NEW.kind = 'RELEASE' THEN
    SELECT credit_note_id, invoice_id, kind, amount INTO orig FROM billing.credit_applications WHERE id = NEW.reverses_id;
    IF orig.kind <> 'APPLY' OR orig.credit_note_id <> NEW.credit_note_id OR orig.invoice_id <> NEW.invoice_id
       OR orig.amount <> NEW.amount THEN
      RAISE EXCEPTION 'a release must exactly reverse its original application' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER credit_applications_guard BEFORE INSERT ON billing.credit_applications
  FOR EACH ROW EXECUTE FUNCTION billing.credit_applications_guard();
CREATE TRIGGER credit_applications_immutable BEFORE UPDATE OR DELETE ON billing.credit_applications
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();

CREATE VIEW billing.credit_note_balances AS
SELECT cn.id AS credit_note_id, cn.invoice_id, cn.client_id, cn.currency, cn.state, cn.total,
       coalesce(sum(CASE a.kind WHEN 'APPLY' THEN a.amount ELSE -a.amount END), 0) AS applied,
       CASE WHEN cn.state = 'ISSUED'
            THEN cn.total - coalesce(sum(CASE a.kind WHEN 'APPLY' THEN a.amount ELSE -a.amount END), 0)
            ELSE 0 END AS unapplied
  FROM billing.credit_notes cn
  LEFT JOIN billing.credit_applications a ON a.credit_note_id = cn.id
 GROUP BY cn.id;

-- Outstanding = issued total − net payments − net credits. Same columns as M03a plus
-- `credited` at the end (CREATE OR REPLACE may only append).
CREATE OR REPLACE VIEW billing.invoice_balances AS
SELECT i.id AS invoice_id, i.client_id, i.currency, i.state, i.due_date, s.total,
       coalesce(p.paid, 0) AS paid,
       s.total - coalesce(p.paid, 0) - coalesce(c.credited, 0) AS balance,
       coalesce(c.credited, 0) AS credited
  FROM billing.invoices i
  JOIN billing.invoice_snapshots s ON s.invoice_id = i.id
  LEFT JOIN LATERAL (
    SELECT sum(CASE a.kind WHEN 'APPLY' THEN a.invoice_amount ELSE -a.invoice_amount END) AS paid
      FROM billing.payment_allocations a WHERE a.invoice_id = i.id) p ON true
  LEFT JOIN LATERAL (
    SELECT sum(CASE ca.kind WHEN 'APPLY' THEN ca.amount ELSE -ca.amount END) AS credited
      FROM billing.credit_applications ca WHERE ca.invoice_id = i.id) c ON true;

-- At commit: a credit is never applied beyond its total or below zero, and no invoice
-- goes below zero, whatever mixes payments and credits.
CREATE FUNCTION billing.credit_ledger_integrity() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM billing.credit_note_balances b WHERE b.credit_note_id = NEW.credit_note_id
              AND (b.applied < 0 OR b.applied > b.total)) THEN
    RAISE EXCEPTION 'credit note % is over-applied', NEW.credit_note_id USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM billing.invoice_balances b WHERE b.invoice_id = NEW.invoice_id
              AND (b.balance < 0 OR b.credited < 0)) THEN
    RAISE EXCEPTION 'invoice % would be settled beyond its total', NEW.invoice_id USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER credit_applications_integrity AFTER INSERT ON billing.credit_applications
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing.credit_ledger_integrity();

-- ---------------------------------------------------------------- receipts
-- One numbered original receipt per payment; its status (e.g. reversed) is derived from
-- the ledger, never stored. The PDF template version is set when it is rendered.
CREATE TABLE billing.receipts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id          uuid        NOT NULL UNIQUE REFERENCES billing.payments (id) ON DELETE RESTRICT,
  registration_id     uuid        NOT NULL REFERENCES billing.tax_registrations (id) ON DELETE RESTRICT,
  issue_date          date        NOT NULL,
  snapshot            jsonb       NOT NULL,
  snapshot_hash       varchar(64) NOT NULL CHECK (snapshot_hash ~ '^[0-9a-f]{64}$'),
  template_version_id uuid        REFERENCES billing.template_versions (id) ON DELETE RESTRICT,
  issued_by           uuid        NOT NULL REFERENCES billing.users (id) ON DELETE RESTRICT,
  request_id          uuid        NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER receipts_immutable BEFORE UPDATE OR DELETE ON billing.receipts
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();

-- ---------------------------------------------------------------- settlements
-- Bank settlement versions for a payment: appended, never changed. Fees never change the
-- principal (allocations); gross − fee = net; a mismatch must be recorded as a
-- DISCREPANCY with a reason; a reversed payment's settlement can only be invalidated.
CREATE TABLE billing.settlements (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id      uuid           NOT NULL REFERENCES billing.payments (id) ON DELETE RESTRICT,
  version         integer        NOT NULL CHECK (version >= 1),
  status          varchar(32)    NOT NULL CHECK (status IN ('UNRECONCILED', 'RECONCILED', 'DISCREPANCY', 'INVALIDATED')),
  settlement_date date,
  currency        varchar(3)     REFERENCES billing.currencies (code),
  gross           numeric(20,6)  CHECK (gross >= 0),
  fee             numeric(20,6)  CHECK (fee >= 0),
  net             numeric(20,6)  CHECK (net >= 0),
  rate            numeric(24,12) CHECK (rate > 0),
  rate_id         uuid           REFERENCES billing.exchange_rates (id) ON DELETE RESTRICT,
  evidence_id     uuid           REFERENCES billing.documents (id) ON DELETE RESTRICT,
  reason          varchar(500),
  actor_id        uuid           NOT NULL REFERENCES billing.users (id) ON DELETE RESTRICT,
  request_id      uuid           NOT NULL,
  created_at      timestamptz    NOT NULL DEFAULT now(),
  UNIQUE (payment_id, version),
  CHECK (gross IS NULL OR fee IS NULL OR net IS NULL OR gross - fee = net),
  CHECK (status NOT IN ('DISCREPANCY', 'INVALIDATED') OR length(btrim(coalesce(reason, ''))) >= 3),
  CHECK (status <> 'RECONCILED' OR (settlement_date IS NOT NULL AND currency IS NOT NULL
                                    AND gross IS NOT NULL AND fee IS NOT NULL AND net IS NOT NULL)),
  CHECK ((rate IS NULL) = (rate_id IS NULL))
);
CREATE INDEX settlements_latest_idx ON billing.settlements (payment_id, version DESC); -- BSD-006 index list

CREATE FUNCTION billing.settlements_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  p record;
  latest integer;
  fx record;
BEGIN
  SELECT pb.amount, pb.currency, pb.reversed INTO p FROM billing.payment_balances pb WHERE pb.payment_id = NEW.payment_id;
  SELECT max(version) INTO latest FROM billing.settlements WHERE payment_id = NEW.payment_id;
  IF NEW.version <> coalesce(latest, 0) + 1 THEN
    RAISE EXCEPTION 'settlement versions are consecutive (expected %)', coalesce(latest, 0) + 1 USING ERRCODE = '40001';
  END IF;
  IF p.reversed AND NEW.status <> 'INVALIDATED' THEN
    RAISE EXCEPTION 'a reversed payment''s settlement can only be invalidated' USING ERRCODE = '23514';
  END IF;
  IF NEW.currency IS NOT NULL AND NEW.currency <> p.currency THEN
    -- Settled in another currency: needs an approved SETTLEMENT rate as evidence (no unapproved FX).
    IF NEW.rate_id IS NULL THEN
      RAISE EXCEPTION 'a settlement in another currency needs an approved settlement rate' USING ERRCODE = '23514';
    END IF;
    SELECT from_currency, to_currency, rate, purpose INTO fx FROM billing.exchange_rates WHERE id = NEW.rate_id;
    IF fx.purpose <> 'SETTLEMENT' OR fx.from_currency <> p.currency OR fx.to_currency <> NEW.currency OR fx.rate <> NEW.rate THEN
      RAISE EXCEPTION 'the settlement rate does not match an approved % → % settlement rate', p.currency, NEW.currency
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.rate_id IS NOT NULL THEN
    RAISE EXCEPTION 'a same-currency settlement takes no rate' USING ERRCODE = '23514';
  END IF;
  -- Reconciled means the bank's gross matches the payment's principal exactly.
  IF (NEW.status = 'RECONCILED' AND NEW.gross <> (CASE WHEN NEW.currency = p.currency THEN p.amount
                                                      ELSE round(p.amount * NEW.rate, 6) END)) THEN
    RAISE EXCEPTION 'gross does not match the payment: record a discrepancy with a reason' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER settlements_guard BEFORE INSERT ON billing.settlements
  FOR EACH ROW EXECUTE FUNCTION billing.settlements_guard();
CREATE TRIGGER settlements_immutable BEFORE UPDATE OR DELETE ON billing.settlements
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();

-- ---------------------------------------------------------------- number registry owners
ALTER TABLE billing.document_numbers
  ADD COLUMN credit_note_id uuid UNIQUE REFERENCES billing.credit_notes (id) ON DELETE RESTRICT,
  ADD COLUMN receipt_id     uuid UNIQUE REFERENCES billing.receipts (id) ON DELETE RESTRICT;
DO $$
DECLARE
  c text;
BEGIN
  SELECT conname INTO STRICT c FROM pg_constraint
   WHERE conrelid = 'billing.document_numbers'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%num_nonnulls(invoice_id)%';
  EXECUTE format('ALTER TABLE billing.document_numbers DROP CONSTRAINT %I', c);
END
$$;
ALTER TABLE billing.document_numbers
  ADD CONSTRAINT document_numbers_one_owner CHECK (num_nonnulls(invoice_id, credit_note_id, receipt_id) = 1);

CREATE OR REPLACE FUNCTION billing.document_numbers_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  seq record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT registration_id, financial_year, document_type INTO seq
      FROM billing.invoice_sequences WHERE id = NEW.sequence_id;
    IF seq.registration_id <> NEW.registration_id OR seq.financial_year <> NEW.financial_year
       OR (NEW.invoice_id IS NOT NULL AND seq.document_type <> 'INVOICE')
       OR (NEW.credit_note_id IS NOT NULL AND seq.document_type <> 'CREDIT_NOTE')
       OR (NEW.receipt_id IS NOT NULL AND seq.document_type <> 'RECEIPT') THEN
      RAISE EXCEPTION 'number does not match its sequence scope' USING ERRCODE = '23514';
    END IF;
    IF NEW.state <> 'RESERVED' AND NEW.state <> 'ISSUED' THEN
      RAISE EXCEPTION 'numbers start reserved or issued' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.number <> OLD.number OR NEW.ordinal <> OLD.ordinal OR NEW.sequence_id <> OLD.sequence_id
     OR NEW.registration_id <> OLD.registration_id OR NEW.financial_year <> OLD.financial_year
     OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id OR NEW.credit_note_id IS DISTINCT FROM OLD.credit_note_id
     OR NEW.receipt_id IS DISTINCT FROM OLD.receipt_id OR NEW.reserved_at <> OLD.reserved_at THEN
    RAISE EXCEPTION 'an official number and its owner never change' USING ERRCODE = '42501';
  END IF;
  IF NOT ((OLD.state = 'RESERVED' AND NEW.state IN ('RESERVED', 'ISSUED', 'VOID'))
       OR (OLD.state = 'ISSUED' AND NEW.state IN ('ISSUED', 'VOID'))
       OR (OLD.state = 'VOID' AND NEW.state = 'VOID')) THEN
    RAISE EXCEPTION 'number state cannot go from % to %', OLD.state, NEW.state USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------- grants
-- Must match database/grants.manifest.json. Credit lines may be deleted only while the
-- credit note is a draft (trigger); applications, receipts and settlements are insert-only.
GRANT SELECT, INSERT, UPDATE ON billing.credit_notes TO billing_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON billing.credit_note_items, billing.credit_note_taxes TO billing_api;
GRANT SELECT, INSERT ON billing.credit_applications, billing.receipts, billing.settlements TO billing_api;
GRANT SELECT ON billing.credit_note_balances TO billing_api;
GRANT SELECT ON billing.credit_notes, billing.credit_note_items, billing.credit_note_taxes, billing.credit_applications,
  billing.credit_note_balances, billing.receipts, billing.settlements TO billing_worker, billing_support;
