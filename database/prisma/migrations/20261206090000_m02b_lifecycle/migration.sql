-- M02b (lifecycle): approvals, append-only events, the official number registry, frozen
-- invoice snapshots and statutory (IRP) registration records; early M05a immutability,
-- grants and integrity indexes.
-- IMP-16 | BSD-006 §09 (document_numbers), §10 (invoice_snapshots), §11 | SR-06, SR-X03
-- | AT-09, AT-10, AT-21, AT-22
--
-- Deferred: template_versions and the documents/snapshot template link (IMP-19); credit
-- note / receipt / quotation number owners (IMP-26/29).

-- ---------------------------------------------------------------- e-invoicing switch
-- Whether invoices under this registration must be registered with the IRP before issue
-- (turnover-based mandate: finance decides, D01/D02). Off by default.
ALTER TABLE billing.tax_registrations ADD COLUMN einvoicing_required boolean NOT NULL DEFAULT false;

-- ---------------------------------------------------------------- approvals
-- Approval binds the exact canonical draft content (content_hash) of one revision.
CREATE TABLE billing.invoice_approvals (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id   uuid         NOT NULL REFERENCES billing.invoices (id) ON DELETE RESTRICT,
  revision     integer      NOT NULL CHECK (revision >= 1),
  actor_id     uuid         NOT NULL REFERENCES billing.users (id) ON DELETE RESTRICT,
  action       varchar(32)  NOT NULL CHECK (action IN ('SUBMIT', 'APPROVE', 'RETURN', 'REVOKE')),
  reason       varchar(500),
  content_hash varchar(64)  NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  request_id   uuid         NOT NULL,
  created_at   timestamptz  NOT NULL DEFAULT now(),
  CHECK (action IN ('SUBMIT', 'APPROVE') OR length(btrim(coalesce(reason, ''))) >= 3)
);
-- One approval per revision; reapproval after a revoke needs a new revision.
CREATE UNIQUE INDEX invoice_approvals_one_approve ON billing.invoice_approvals (invoice_id, revision)
  WHERE action = 'APPROVE';
CREATE INDEX invoice_approvals_invoice_idx ON billing.invoice_approvals (invoice_id, created_at);

-- ---------------------------------------------------------------- events
CREATE TABLE billing.invoice_events (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id     uuid         NOT NULL REFERENCES billing.invoices (id) ON DELETE RESTRICT,
  from_state     varchar(32),
  to_state       varchar(32)  NOT NULL,
  revision       integer      NOT NULL CHECK (revision >= 1),
  -- NULL only for the worker (e.g. statutory registration completed).
  actor_id       uuid         REFERENCES billing.users (id) ON DELETE RESTRICT,
  effective_date date         NOT NULL,
  reason         varchar(500),
  request_id     uuid,
  created_at     timestamptz  NOT NULL DEFAULT now()
);
CREATE INDEX invoice_events_invoice_idx ON billing.invoice_events (invoice_id, effective_date, id); -- DB-12

-- ---------------------------------------------------------------- number registry
-- The official number lives here (joined, never copied onto the invoice). Reserved and
-- frozen in the issuing transaction; VOID keeps the number forever (no reuse).
CREATE TABLE billing.document_numbers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence_id     uuid        NOT NULL REFERENCES billing.invoice_sequences (id) ON DELETE RESTRICT,
  registration_id uuid        NOT NULL REFERENCES billing.tax_registrations (id) ON DELETE RESTRICT,
  financial_year  varchar(9)  NOT NULL,
  ordinal         bigint      NOT NULL CHECK (ordinal > 0),
  number          varchar(64) NOT NULL CHECK (number ~ '^[A-Za-z0-9/-]{1,16}$'),
  state           varchar(32) NOT NULL DEFAULT 'RESERVED' CHECK (state IN ('RESERVED', 'ISSUED', 'VOID')),
  invoice_id      uuid        UNIQUE REFERENCES billing.invoices (id) ON DELETE RESTRICT,
  reserved_at     timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sequence_id, ordinal),
  UNIQUE (registration_id, financial_year, number), -- DB-01: no collision across types
  CHECK (num_nonnulls(invoice_id) = 1)              -- more owner columns join this later
);

CREATE FUNCTION billing.document_numbers_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  seq record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT registration_id, financial_year, document_type INTO seq
      FROM billing.invoice_sequences WHERE id = NEW.sequence_id;
    IF seq.registration_id <> NEW.registration_id OR seq.financial_year <> NEW.financial_year
       OR (NEW.invoice_id IS NOT NULL AND seq.document_type <> 'INVOICE') THEN
      RAISE EXCEPTION 'number does not match its sequence scope' USING ERRCODE = '23514';
    END IF;
    IF NEW.state <> 'RESERVED' AND NEW.state <> 'ISSUED' THEN
      RAISE EXCEPTION 'numbers start reserved or issued' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.number <> OLD.number OR NEW.ordinal <> OLD.ordinal OR NEW.sequence_id <> OLD.sequence_id
     OR NEW.registration_id <> OLD.registration_id OR NEW.financial_year <> OLD.financial_year
     OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id OR NEW.reserved_at <> OLD.reserved_at THEN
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
CREATE TRIGGER document_numbers_guard BEFORE INSERT OR UPDATE ON billing.document_numbers
  FOR EACH ROW EXECUTE FUNCTION billing.document_numbers_guard();
-- Numbers are never deleted, not even by the owner: VOID keeps them forever.
CREATE TRIGGER document_numbers_no_delete BEFORE DELETE ON billing.document_numbers
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();

-- ---------------------------------------------------------------- snapshots
-- One canonical frozen copy per invoice, written in the issuing transaction from one
-- calculation. Never updated or deleted, not even by the owner (BSD-006 §10).
CREATE TABLE billing.invoice_snapshots (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id              uuid          NOT NULL UNIQUE REFERENCES billing.invoices (id) ON DELETE RESTRICT,
  frozen_revision         integer       NOT NULL CHECK (frozen_revision >= 1),
  payload                 jsonb         NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND payload ? 'schemaVersion'),
  payload_hash            varchar(64)   NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  calc_version            varchar(40)   NOT NULL,
  rounding_policy         varchar(64)   NOT NULL,
  gross                   numeric(20,6) NOT NULL CHECK (gross >= 0),
  line_discount           numeric(20,6) NOT NULL CHECK (line_discount >= 0),
  document_discount       numeric(20,6) NOT NULL CHECK (document_discount >= 0),
  taxable                 numeric(20,6) NOT NULL CHECK (taxable >= 0),
  tax_total               numeric(20,6) NOT NULL CHECK (tax_total >= 0),
  rounding                numeric(20,6) NOT NULL DEFAULT 0,
  total                   numeric(20,6) NOT NULL CHECK (total >= 0),
  currency                varchar(3)    NOT NULL REFERENCES billing.currencies (code),
  reporting_currency      varchar(3)    NOT NULL REFERENCES billing.currencies (code),
  reporting_rate_id       uuid          REFERENCES billing.exchange_rates (id) ON DELETE RESTRICT,
  reporting_rate          numeric(24,12) NOT NULL CHECK (reporting_rate > 0),
  reporting_total         numeric(20,6) NOT NULL CHECK (reporting_total >= 0),
  statutory_rate_id       uuid          REFERENCES billing.exchange_rates (id) ON DELETE RESTRICT,
  statutory_rate          numeric(24,12) CHECK (statutory_rate IS NULL OR statutory_rate > 0),
  export_authorization_id uuid          REFERENCES billing.export_authorizations (id) ON DELETE RESTRICT,
  frozen_at               timestamptz   NOT NULL DEFAULT now(),
  CHECK (total = taxable + tax_total + rounding),
  CHECK (taxable = gross - line_discount - document_discount),
  -- Same currency: rate 1 and no rate row; foreign currency: an approved rate row.
  CHECK ((currency = reporting_currency) = (reporting_rate_id IS NULL)),
  CHECK (currency <> reporting_currency OR (reporting_rate = 1 AND reporting_total = total))
);
CREATE TRIGGER invoice_snapshots_immutable BEFORE UPDATE OR DELETE ON billing.invoice_snapshots
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();

-- ---------------------------------------------------------------- statutory registration
CREATE TABLE billing.invoice_registrations (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id           uuid         NOT NULL UNIQUE REFERENCES billing.invoices (id) ON DELETE RESTRICT,
  document_number_id   uuid         NOT NULL UNIQUE REFERENCES billing.document_numbers (id) ON DELETE RESTRICT,
  provider             varchar(80)  NOT NULL,
  status               varchar(32)  NOT NULL DEFAULT 'PENDING'
                       CHECK (status IN ('PENDING', 'SUBMITTED', 'REGISTERED', 'REJECTED', 'UNKNOWN', 'CANCELLED')),
  request_hash         varchar(64)  NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  irn                  varchar(128) UNIQUE,
  acknowledgement_no   varchar(100),
  acknowledgement_at   timestamptz,
  signed_qr            text,
  response_document_id uuid         REFERENCES billing.documents (id) ON DELETE RESTRICT,
  created_at           timestamptz  NOT NULL DEFAULT now(),
  updated_at           timestamptz  NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('REGISTERED', 'CANCELLED') OR (irn IS NOT NULL AND acknowledgement_no IS NOT NULL
         AND acknowledgement_at IS NOT NULL AND signed_qr IS NOT NULL))
);

-- Registered evidence (IRN, acknowledgement, signed QR) never changes; a registration
-- can only end CANCELLED (with provider confirmation) after REGISTERED.
CREATE FUNCTION billing.invoice_registrations_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.invoice_id <> OLD.invoice_id OR NEW.document_number_id <> OLD.document_number_id
     OR NEW.request_hash <> OLD.request_hash OR NEW.provider <> OLD.provider THEN
    RAISE EXCEPTION 'a registration keeps its invoice, number and payload' USING ERRCODE = '42501';
  END IF;
  IF OLD.status IN ('REGISTERED', 'CANCELLED') AND (
       NEW.irn IS DISTINCT FROM OLD.irn OR NEW.acknowledgement_no IS DISTINCT FROM OLD.acknowledgement_no
    OR NEW.acknowledgement_at IS DISTINCT FROM OLD.acknowledgement_at OR NEW.signed_qr IS DISTINCT FROM OLD.signed_qr) THEN
    RAISE EXCEPTION 'registered evidence is immutable' USING ERRCODE = '42501';
  END IF;
  IF (OLD.status = 'REGISTERED' AND NEW.status NOT IN ('REGISTERED', 'CANCELLED'))
     OR (OLD.status = 'CANCELLED' AND NEW.status <> 'CANCELLED') THEN
    RAISE EXCEPTION 'registration cannot go from % to %', OLD.status, NEW.status USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER invoice_registrations_guard BEFORE UPDATE ON billing.invoice_registrations
  FOR EACH ROW EXECUTE FUNCTION billing.invoice_registrations_guard();

CREATE TABLE billing.registration_events (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id     uuid         NOT NULL REFERENCES billing.invoice_registrations (id) ON DELETE RESTRICT,
  action              varchar(32)  NOT NULL CHECK (action IN ('SUBMIT', 'LOOKUP', 'CANCEL')),
  result              varchar(32)  NOT NULL CHECK (result IN ('REGISTERED', 'REJECTED', 'UNKNOWN', 'NOT_FOUND', 'CANCELLED', 'ERROR')),
  provider_request_id varchar(160),
  evidence_id         uuid         REFERENCES billing.documents (id) ON DELETE RESTRICT,
  error_code          varchar(100),
  request_id          uuid,
  created_at          timestamptz  NOT NULL DEFAULT now()
);
CREATE INDEX registration_events_idx ON billing.registration_events (registration_id, created_at);

-- Append-only history tables: no update or delete, not even by the owner.
CREATE TRIGGER invoice_approvals_append_only BEFORE UPDATE OR DELETE ON billing.invoice_approvals
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();
CREATE TRIGGER invoice_events_append_only BEFORE UPDATE OR DELETE ON billing.invoice_events
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();
CREATE TRIGGER registration_events_append_only BEFORE UPDATE OR DELETE ON billing.registration_events
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();

-- ---------------------------------------------------------------- invoice lifecycle
-- Replaces the IMP-11 guard: allowed transitions only, and content frozen outside DRAFT
-- (only state, revision and lifecycle timestamps may change).
CREATE OR REPLACE FUNCTION billing.invoices_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.client_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.client_id IS DISTINCT FROM OLD.client_id)
     AND EXISTS (SELECT 1 FROM billing.clients WHERE id = NEW.client_id AND archived_at IS NOT NULL) THEN
    RAISE EXCEPTION 'an archived client cannot be used on an invoice' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'DRAFT' THEN
      RAISE EXCEPTION 'invoices are created as drafts' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.revision < OLD.revision THEN
    RAISE EXCEPTION 'invoice revision cannot decrease' USING ERRCODE = '23514';
  END IF;
  IF NEW.created_by <> OLD.created_by THEN
    RAISE EXCEPTION 'invoice creator is immutable' USING ERRCODE = '42501';
  END IF;
  IF NEW.state <> OLD.state AND NOT (
       (OLD.state = 'DRAFT' AND NEW.state = 'PENDING_APPROVAL')
    OR (OLD.state = 'PENDING_APPROVAL' AND NEW.state IN ('DRAFT', 'APPROVED'))
    OR (OLD.state = 'APPROVED' AND NEW.state IN ('DRAFT', 'ISSUED', 'STATUTORY_PENDING'))
    OR (OLD.state = 'STATUTORY_PENDING' AND NEW.state IN ('ISSUED', 'CANCELLED'))
    OR (OLD.state = 'ISSUED' AND NEW.state = 'CANCELLED')) THEN
    RAISE EXCEPTION 'an invoice cannot go from % to %', OLD.state, NEW.state USING ERRCODE = '42501';
  END IF;
  IF OLD.state = 'CANCELLED' THEN
    RAISE EXCEPTION 'cancelled invoices are immutable' USING ERRCODE = '42501';
  END IF;
  IF OLD.state <> 'DRAFT' AND (
       NEW.client_id IS DISTINCT FROM OLD.client_id OR NEW.registration_id IS DISTINCT FROM OLD.registration_id
    OR NEW.company_version_id IS DISTINCT FROM OLD.company_version_id OR NEW.mode IS DISTINCT FROM OLD.mode
    OR NEW.document_type IS DISTINCT FROM OLD.document_type OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.issue_date IS DISTINCT FROM OLD.issue_date OR NEW.due_date IS DISTINCT FROM OLD.due_date
    OR NEW.reference IS DISTINCT FROM OLD.reference OR NEW.notes IS DISTINCT FROM OLD.notes
    OR NEW.document_discount_kind IS DISTINCT FROM OLD.document_discount_kind
    OR NEW.document_discount IS DISTINCT FROM OLD.document_discount
    OR NEW.place_of_supply IS DISTINCT FROM OLD.place_of_supply OR NEW.reverse_charge IS DISTINCT FROM OLD.reverse_charge
    OR NEW.treatment IS DISTINCT FROM OLD.treatment OR NEW.reporting_rate_id IS DISTINCT FROM OLD.reporting_rate_id
    OR NEW.statutory_rate_id IS DISTINCT FROM OLD.statutory_rate_id
    OR NEW.export_authorization_id IS DISTINCT FROM OLD.export_authorization_id
    OR NEW.export_eligibility IS DISTINCT FROM OLD.export_eligibility OR NEW.declaration IS DISTINCT FROM OLD.declaration
    OR NEW.bank_account_id IS DISTINCT FROM OLD.bank_account_id OR NEW.client_override IS DISTINCT FROM OLD.client_override) THEN
    RAISE EXCEPTION 'invoice content is frozen outside DRAFT' USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

-- At commit, an issued (or pending statutory) invoice has its number and snapshot, and a
-- cancelled issued invoice keeps them (number VOID).
CREATE FUNCTION billing.invoices_issue_integrity() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state IN ('ISSUED', 'STATUTORY_PENDING') OR (NEW.state = 'CANCELLED' AND NEW.issued_at IS NOT NULL) THEN
    IF NOT EXISTS (SELECT 1 FROM billing.invoice_snapshots WHERE invoice_id = NEW.id)
       OR NOT EXISTS (SELECT 1 FROM billing.document_numbers WHERE invoice_id = NEW.id) THEN
      RAISE EXCEPTION 'an issued invoice needs its official number and frozen snapshot' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER invoices_issue_integrity AFTER UPDATE ON billing.invoices
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing.invoices_issue_integrity();

-- ---------------------------------------------------------------- grants (explicit)
-- Must match database/grants.manifest.json. History, numbers and snapshots: no DELETE.
GRANT SELECT, INSERT ON billing.invoice_approvals, billing.invoice_events, billing.invoice_snapshots,
  billing.registration_events TO billing_api;
GRANT SELECT, INSERT, UPDATE ON billing.document_numbers, billing.invoice_registrations TO billing_api;
GRANT SELECT ON billing.invoice_approvals, billing.invoice_events, billing.document_numbers,
  billing.invoice_snapshots, billing.invoice_registrations, billing.registration_events
  TO billing_worker, billing_support;
-- The worker finalizes statutory registration: it updates only the registration, the
-- number state and the invoice's lifecycle columns, and appends events.
GRANT INSERT ON billing.invoice_events, billing.registration_events TO billing_worker;
GRANT UPDATE ON billing.invoice_registrations TO billing_worker;
-- After registration the worker queues the first PDF generation (row + job).
GRANT INSERT ON billing.documents TO billing_worker;
GRANT UPDATE (state, updated_at) ON billing.document_numbers TO billing_worker;
GRANT UPDATE (state, issued_at, cancelled_at, cancellation_date, updated_at) ON billing.invoices TO billing_worker;
-- Job review: the API may requeue a job held for review (IMP-18).
GRANT UPDATE (status, run_after, last_error_code, last_error_summary, updated_at) ON billing.jobs TO billing_api;
