-- M04b quotations: versions frozen on share, exact-revision acceptance with evidence, and
-- once-only conversion to a linked draft invoice (TX-04).
-- IMP-28 | BSD-006 §13 "Quotations", TX-04 | SR-11.1–2 | AT-17
--
-- EXPIRED is not stored by a timer: the API reports a shared/accepted quote past its
-- valid-until date as expired and refuses to accept or convert it.

CREATE TABLE billing.quotations (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id              uuid         NOT NULL REFERENCES billing.clients (id) ON DELETE RESTRICT,
  state                  varchar(32)  NOT NULL DEFAULT 'DRAFT'
                         CHECK (state IN ('DRAFT', 'SHARED', 'ACCEPTED', 'CONVERTED', 'DECLINED', 'EXPIRED')),
  revision               integer      NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_by             uuid         NOT NULL REFERENCES billing.users (id) ON DELETE RESTRICT,
  accepted_revision      integer,
  accepted_on            date,
  accepted_at            timestamptz,
  accepted_by            uuid         REFERENCES billing.users (id) ON DELETE RESTRICT,
  acceptance_reference   varchar(200),
  acceptance_evidence_id uuid         REFERENCES billing.documents (id) ON DELETE RESTRICT,
  declined_reason        varchar(500),
  converted_invoice_id   uuid         UNIQUE REFERENCES billing.invoices (id) ON DELETE RESTRICT,
  created_at             timestamptz  NOT NULL DEFAULT now(),
  updated_at             timestamptz  NOT NULL DEFAULT now(),
  -- Acceptance is of the exact current revision, with evidence (AT-17).
  CHECK (state NOT IN ('ACCEPTED', 'CONVERTED')
         OR (accepted_revision = revision AND accepted_on IS NOT NULL AND accepted_by IS NOT NULL
             AND length(btrim(coalesce(acceptance_reference, ''))) >= 3)),
  CHECK ((state = 'CONVERTED') = (converted_invoice_id IS NOT NULL)),
  CHECK (state <> 'DECLINED' OR length(btrim(coalesce(declined_reason, ''))) >= 3)
);
CREATE INDEX quotations_client_idx ON billing.quotations (client_id, updated_at, id);

CREATE TABLE billing.quotation_versions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quotation_id    uuid          NOT NULL REFERENCES billing.quotations (id) ON DELETE RESTRICT,
  revision        integer       NOT NULL CHECK (revision >= 1),
  registration_id uuid          NOT NULL REFERENCES billing.tax_registrations (id) ON DELETE RESTRICT,
  quote_date      date          NOT NULL,
  valid_until     date          NOT NULL,
  currency        varchar(3)    NOT NULL REFERENCES billing.currencies (code),
  mode            varchar(32),
  place_of_supply varchar(20),
  notes           varchar(2000),
  totals          jsonb,
  snapshot        jsonb,
  shared_at       timestamptz,
  created_at      timestamptz   NOT NULL DEFAULT now(),
  UNIQUE (quotation_id, revision),
  CHECK (valid_until >= quote_date),
  CHECK (shared_at IS NULL OR (snapshot IS NOT NULL AND totals IS NOT NULL))
);

CREATE TABLE billing.quotation_items (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quotation_version_id uuid          NOT NULL REFERENCES billing.quotation_versions (id) ON DELETE RESTRICT,
  position             integer       NOT NULL CHECK (position >= 1),
  service_id           uuid          REFERENCES billing.services (id) ON DELETE RESTRICT,
  description          varchar(500),
  sac_hsn              varchar(20)   CHECK (sac_hsn IS NULL OR sac_hsn ~ '^[0-9]{4,8}$'),
  unit                 varchar(32),
  quantity             numeric(20,6) NOT NULL CHECK (quantity > 0),
  unit_price           numeric(20,6) NOT NULL CHECK (unit_price >= 0),
  discount_kind        varchar(32)   CHECK (discount_kind IN ('PERCENT', 'AMOUNT')),
  discount_input       numeric(20,6) CHECK (discount_input >= 0),
  tax_profile_id       uuid          REFERENCES billing.tax_profiles (id) ON DELETE RESTRICT,
  UNIQUE (quotation_version_id, position),
  CHECK ((discount_kind IS NULL) = (discount_input IS NULL))
);

-- A shared version (and its items) never changes: changes need a new revision.
CREATE FUNCTION billing.quotation_versions_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.shared_at IS NOT NULL THEN
      RAISE EXCEPTION 'a shared quotation version is immutable' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.shared_at IS NOT NULL THEN
    RAISE EXCEPTION 'a shared quotation version is immutable' USING ERRCODE = '42501';
  END IF;
  IF NEW.quotation_id <> OLD.quotation_id OR NEW.revision <> OLD.revision THEN
    RAISE EXCEPTION 'a quotation version keeps its quotation and revision' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER quotation_versions_guard BEFORE UPDATE OR DELETE ON billing.quotation_versions
  FOR EACH ROW EXECUTE FUNCTION billing.quotation_versions_guard();

CREATE FUNCTION billing.quotation_items_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  shared timestamptz;
BEGIN
  SELECT shared_at INTO shared FROM billing.quotation_versions
   WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.quotation_version_id ELSE NEW.quotation_version_id END FOR SHARE;
  IF shared IS NOT NULL THEN
    RAISE EXCEPTION 'a shared quotation version is immutable' USING ERRCODE = '42501';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
CREATE TRIGGER quotation_items_guard BEFORE INSERT OR UPDATE OR DELETE ON billing.quotation_items
  FOR EACH ROW EXECUTE FUNCTION billing.quotation_items_guard();

-- Lifecycle (BSD-006): DRAFT → SHARED → ACCEPTED → CONVERTED; DECLINED; a renewed revision
-- (back to DRAFT) invalidates a prior acceptance; CONVERTED is final (no second conversion).
CREATE FUNCTION billing.quotations_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'DRAFT' OR NEW.revision <> 1 THEN
      RAISE EXCEPTION 'quotations start as draft revision 1' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.client_id <> OLD.client_id OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a quotation keeps its client and author' USING ERRCODE = '42501';
  END IF;
  IF OLD.state = 'CONVERTED' THEN
    RAISE EXCEPTION 'a converted quotation is final' USING ERRCODE = '42501';
  END IF;
  IF NEW.revision < OLD.revision OR NEW.revision > OLD.revision + 1 THEN
    RAISE EXCEPTION 'revisions only move forward by one' USING ERRCODE = '42501';
  END IF;
  IF NEW.revision = OLD.revision + 1 AND NEW.state <> 'DRAFT' THEN
    RAISE EXCEPTION 'a new revision starts as a draft' USING ERRCODE = '23514';
  END IF;
  IF NOT (
       (OLD.state = NEW.state)
    OR (OLD.state = 'DRAFT' AND NEW.state = 'SHARED')
    OR (OLD.state = 'SHARED' AND NEW.state IN ('ACCEPTED', 'DECLINED', 'EXPIRED'))
    OR (OLD.state = 'ACCEPTED' AND NEW.state IN ('CONVERTED', 'EXPIRED'))
    OR (OLD.state IN ('SHARED', 'ACCEPTED', 'DECLINED', 'EXPIRED') AND NEW.state = 'DRAFT' AND NEW.revision = OLD.revision + 1)
  ) THEN
    RAISE EXCEPTION 'quotation state cannot go from % to %', OLD.state, NEW.state USING ERRCODE = '42501';
  END IF;
  IF NEW.state = 'SHARED' AND OLD.state = 'DRAFT' AND NOT EXISTS (
       SELECT 1 FROM billing.quotation_versions v WHERE v.quotation_id = NEW.id AND v.revision = NEW.revision AND v.shared_at IS NOT NULL) THEN
    RAISE EXCEPTION 'share the current version first' USING ERRCODE = '23514';
  END IF;
  IF NEW.state = 'DRAFT' AND NEW.revision = OLD.revision + 1 THEN
    -- Renewal invalidates any acceptance of the previous revision.
    NEW.accepted_revision := NULL; NEW.accepted_on := NULL; NEW.accepted_at := NULL; NEW.accepted_by := NULL;
    NEW.acceptance_reference := NULL; NEW.acceptance_evidence_id := NULL; NEW.declined_reason := NULL;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER quotations_guard BEFORE INSERT OR UPDATE ON billing.quotations
  FOR EACH ROW EXECUTE FUNCTION billing.quotations_guard();
CREATE TRIGGER quotations_no_delete BEFORE DELETE ON billing.quotations
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();

-- ---------------------------------------------------------------- invoice source link
ALTER TABLE billing.invoices
  ADD COLUMN source_quote_version_id uuid UNIQUE REFERENCES billing.quotation_versions (id) ON DELETE RESTRICT;

CREATE FUNCTION billing.invoices_source_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.source_quote_version_id IS DISTINCT FROM OLD.source_quote_version_id
     AND (OLD.source_quote_version_id IS NOT NULL OR OLD.state <> 'DRAFT') THEN
    RAISE EXCEPTION 'an invoice''s source quotation is set once, while it is a draft' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER invoices_source_guard BEFORE UPDATE OF source_quote_version_id ON billing.invoices
  FOR EACH ROW EXECUTE FUNCTION billing.invoices_source_guard();

-- ---------------------------------------------------------------- quote numbers
ALTER TABLE billing.document_numbers
  ADD COLUMN quotation_id uuid UNIQUE REFERENCES billing.quotations (id) ON DELETE RESTRICT;
ALTER TABLE billing.document_numbers DROP CONSTRAINT document_numbers_one_owner;
ALTER TABLE billing.document_numbers
  ADD CONSTRAINT document_numbers_one_owner
  CHECK (num_nonnulls(invoice_id, credit_note_id, quotation_id, receipt_id) = 1);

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
       OR (NEW.quotation_id IS NOT NULL AND seq.document_type <> 'QUOTATION')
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
     OR NEW.quotation_id IS DISTINCT FROM OLD.quotation_id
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
-- Must match database/grants.manifest.json. Draft quotation items/versions may be replaced
-- (DELETE) only while unshared (trigger); quotations are never deleted.
GRANT SELECT, INSERT, UPDATE ON billing.quotations TO billing_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON billing.quotation_versions, billing.quotation_items TO billing_api;
GRANT SELECT ON billing.quotations, billing.quotation_versions, billing.quotation_items TO billing_worker, billing_support;
