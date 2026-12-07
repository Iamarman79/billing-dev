-- M04c recurring schedules: DRAFT → ACTIVE ↔ PAUSED → ARCHIVED; one occurrence per
-- schedule and date, which creates at most ONE draft invoice (never an issued one).
-- IMP-31 | BSD-006 §13 "recurring_invoices / recurring_invoice_items / recurring_occurrences",
-- TX-04 | SRS-005 SR-13.1–2 | TRD-002 TR-07 | AT-19
--
-- Proposed defaults awaiting finance/operations approval (SRS-005 §12): month-end clamp
-- keeping the anchor day; missed occurrences go to REVIEW rather than being backfilled;
-- resume continues from the next occurrence on or after the resume date.

CREATE TABLE billing.recurring_invoices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id       uuid          NOT NULL REFERENCES billing.clients (id) ON DELETE RESTRICT,
  registration_id uuid          NOT NULL REFERENCES billing.tax_registrations (id) ON DELETE RESTRICT,
  name            varchar(200)  NOT NULL CHECK (length(btrim(name)) >= 1),
  state           varchar(32)   NOT NULL DEFAULT 'DRAFT'
                  CHECK (state IN ('DRAFT', 'ACTIVE', 'PAUSED', 'ARCHIVED')),
  interval_unit   varchar(32)   NOT NULL CHECK (interval_unit IN ('DAY', 'WEEK', 'MONTH', 'YEAR')),
  interval_count  integer       NOT NULL CHECK (interval_count BETWEEN 1 AND 366),
  anchor_day      integer       CHECK (anchor_day BETWEEN 1 AND 31),
  timezone        varchar(64)   NOT NULL DEFAULT 'Asia/Kolkata',
  start_date      date          NOT NULL,
  end_date        date,
  next_run_date   date,
  currency        varchar(3)    NOT NULL REFERENCES billing.currencies (code),
  mode            varchar(32),
  place_of_supply varchar(20),
  terms_days      integer       NOT NULL DEFAULT 30 CHECK (terms_days BETWEEN 0 AND 365),
  notes           varchar(2000),
  revision        integer       NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_by      uuid          NOT NULL REFERENCES billing.users (id) ON DELETE RESTRICT,
  created_at      timestamptz   NOT NULL DEFAULT now(),
  updated_at      timestamptz   NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR end_date >= start_date),
  -- An active schedule always knows its next date (BSD-006).
  CHECK (state <> 'ACTIVE' OR next_run_date IS NOT NULL),
  -- The anchor day only means something for month/year cadences.
  CHECK (anchor_day IS NULL OR interval_unit IN ('MONTH', 'YEAR'))
);
CREATE INDEX recurring_invoices_due_idx ON billing.recurring_invoices (next_run_date) WHERE state = 'ACTIVE';
CREATE INDEX recurring_invoices_client_idx ON billing.recurring_invoices (client_id, updated_at, id);

CREATE TABLE billing.recurring_invoice_items (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recurring_id   uuid          NOT NULL REFERENCES billing.recurring_invoices (id) ON DELETE RESTRICT,
  position       integer       NOT NULL CHECK (position >= 1),
  service_id     uuid          REFERENCES billing.services (id) ON DELETE RESTRICT,
  description    varchar(500),
  quantity       numeric(20,6) NOT NULL CHECK (quantity > 0),
  unit_price     numeric(20,6) NOT NULL CHECK (unit_price >= 0),
  unit           varchar(32),
  sac_hsn        varchar(20)   CHECK (sac_hsn IS NULL OR sac_hsn ~ '^[0-9]{4,8}$'),
  tax_profile_id uuid          REFERENCES billing.tax_profiles (id) ON DELETE RESTRICT,
  discount_kind  varchar(32)   CHECK (discount_kind IN ('PERCENT', 'AMOUNT')),
  discount_input numeric(20,6) CHECK (discount_input >= 0),
  UNIQUE (recurring_id, position),
  CHECK ((discount_kind IS NULL) = (discount_input IS NULL))
);

CREATE TABLE billing.recurring_occurrences (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recurring_id      uuid          NOT NULL REFERENCES billing.recurring_invoices (id) ON DELETE RESTRICT,
  scheduled_date    date          NOT NULL,
  schedule_revision integer       NOT NULL CHECK (schedule_revision >= 1),
  status            varchar(32)   NOT NULL DEFAULT 'PENDING'
                    CHECK (status IN ('PENDING', 'DRAFT_CREATED', 'FAILED', 'REVIEW', 'SKIPPED')),
  attempts          integer       NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  error_code        varchar(100),
  error_summary     varchar(500),
  resolved_by       uuid          REFERENCES billing.users (id) ON DELETE RESTRICT,
  created_at        timestamptz   NOT NULL DEFAULT now(),
  updated_at        timestamptz   NOT NULL DEFAULT now(),
  -- The occurrence key: a duplicate run of the same date can never make a second draft.
  UNIQUE (recurring_id, scheduled_date),
  CHECK (status NOT IN ('FAILED', 'REVIEW') OR error_code IS NOT NULL)
);
CREATE INDEX recurring_occurrences_status_idx ON billing.recurring_occurrences (status, scheduled_date)
  WHERE status IN ('FAILED', 'REVIEW', 'PENDING');

-- ---------------------------------------------------------------- invoice source link
ALTER TABLE billing.invoices
  ADD COLUMN source_occurrence_id uuid UNIQUE REFERENCES billing.recurring_occurrences (id) ON DELETE RESTRICT;
ALTER TABLE billing.invoices
  ADD CONSTRAINT invoices_one_source CHECK (num_nonnulls(source_quote_version_id, source_occurrence_id) <= 1);

CREATE FUNCTION billing.invoices_occurrence_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.source_occurrence_id IS DISTINCT FROM OLD.source_occurrence_id
     AND (OLD.source_occurrence_id IS NOT NULL OR OLD.state <> 'DRAFT') THEN
    RAISE EXCEPTION 'an invoice''s source occurrence is set once, while it is a draft' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER invoices_occurrence_guard BEFORE UPDATE OF source_occurrence_id ON billing.invoices
  FOR EACH ROW EXECUTE FUNCTION billing.invoices_occurrence_guard();

-- ---------------------------------------------------------------- schedule lifecycle
CREATE FUNCTION billing.recurring_invoices_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'DRAFT' OR NEW.revision <> 1 THEN
      RAISE EXCEPTION 'schedules start as draft revision 1' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.client_id <> OLD.client_id OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a schedule keeps its client and author' USING ERRCODE = '42501';
  END IF;
  IF OLD.state = 'ARCHIVED' THEN
    RAISE EXCEPTION 'an archived schedule is final' USING ERRCODE = '42501';
  END IF;
  IF NOT (
       OLD.state = NEW.state
    OR (OLD.state = 'DRAFT' AND NEW.state IN ('ACTIVE', 'ARCHIVED'))
    OR (OLD.state = 'ACTIVE' AND NEW.state IN ('PAUSED', 'ARCHIVED'))
    OR (OLD.state = 'PAUSED' AND NEW.state IN ('ACTIVE', 'ARCHIVED'))
  ) THEN
    RAISE EXCEPTION 'schedule state cannot go from % to %', OLD.state, NEW.state USING ERRCODE = '42501';
  END IF;
  -- Terms (cadence, client data, lines) are locked while active: pause to edit.
  IF OLD.state = 'ACTIVE' AND NEW.state = 'ACTIVE' AND (
       NEW.registration_id <> OLD.registration_id OR NEW.interval_unit <> OLD.interval_unit
    OR NEW.interval_count <> OLD.interval_count OR NEW.anchor_day IS DISTINCT FROM OLD.anchor_day
    OR NEW.timezone <> OLD.timezone OR NEW.start_date <> OLD.start_date
    OR NEW.end_date IS DISTINCT FROM OLD.end_date OR NEW.currency <> OLD.currency
    OR NEW.mode IS DISTINCT FROM OLD.mode OR NEW.place_of_supply IS DISTINCT FROM OLD.place_of_supply
    OR NEW.terms_days <> OLD.terms_days OR NEW.notes IS DISTINCT FROM OLD.notes
    OR NEW.name <> OLD.name OR NEW.revision <> OLD.revision) THEN
    RAISE EXCEPTION 'pause the schedule before changing it' USING ERRCODE = '42501';
  END IF;
  IF NEW.revision < OLD.revision OR NEW.revision > OLD.revision + 1 THEN
    RAISE EXCEPTION 'revisions only move forward by one' USING ERRCODE = '42501';
  END IF;
  IF NEW.state = 'ARCHIVED' THEN
    NEW.next_run_date := NULL;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER recurring_invoices_guard BEFORE INSERT OR UPDATE ON billing.recurring_invoices
  FOR EACH ROW EXECUTE FUNCTION billing.recurring_invoices_guard();
CREATE TRIGGER recurring_invoices_no_delete BEFORE DELETE ON billing.recurring_invoices
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();

-- Lines change only while the schedule is a draft or paused.
CREATE FUNCTION billing.recurring_items_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  st varchar(32);
BEGIN
  SELECT state INTO st FROM billing.recurring_invoices
   WHERE id = (CASE WHEN TG_OP = 'DELETE' THEN OLD.recurring_id ELSE NEW.recurring_id END) FOR SHARE;
  IF st NOT IN ('DRAFT', 'PAUSED') THEN
    RAISE EXCEPTION 'pause the schedule before changing its lines' USING ERRCODE = '42501';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
CREATE TRIGGER recurring_items_guard BEFORE INSERT OR UPDATE OR DELETE ON billing.recurring_invoice_items
  FOR EACH ROW EXECUTE FUNCTION billing.recurring_items_guard();

-- Occurrences: PENDING → DRAFT_CREATED | FAILED | REVIEW | SKIPPED; FAILED/REVIEW may be
-- retried (→ PENDING/DRAFT_CREATED) or skipped; DRAFT_CREATED and SKIPPED are final.
CREATE FUNCTION billing.recurring_occurrences_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;
  IF NEW.recurring_id <> OLD.recurring_id OR NEW.scheduled_date <> OLD.scheduled_date
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'an occurrence keeps its schedule and date' USING ERRCODE = '42501';
  END IF;
  IF OLD.status IN ('DRAFT_CREATED', 'SKIPPED') AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'occurrence % is final', OLD.status USING ERRCODE = '42501';
  END IF;
  IF NOT (
       OLD.status = NEW.status
    OR (OLD.status = 'PENDING' AND NEW.status IN ('DRAFT_CREATED', 'FAILED', 'REVIEW', 'SKIPPED'))
    OR (OLD.status IN ('FAILED', 'REVIEW') AND NEW.status IN ('PENDING', 'DRAFT_CREATED', 'FAILED', 'SKIPPED'))
  ) THEN
    RAISE EXCEPTION 'occurrence cannot go from % to %', OLD.status, NEW.status USING ERRCODE = '42501';
  END IF;
  IF NEW.status = 'DRAFT_CREATED' AND NOT EXISTS (
       SELECT 1 FROM billing.invoices i WHERE i.source_occurrence_id = NEW.id) THEN
    RAISE EXCEPTION 'link the draft invoice first' USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER recurring_occurrences_guard BEFORE INSERT OR UPDATE ON billing.recurring_occurrences
  FOR EACH ROW EXECUTE FUNCTION billing.recurring_occurrences_guard();
CREATE TRIGGER recurring_occurrences_no_delete BEFORE DELETE ON billing.recurring_occurrences
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();

-- ---------------------------------------------------------------- grants
-- Must match database/grants.manifest.json. Only draft/paused schedule lines may be
-- replaced (DELETE, trigger-guarded); schedules and occurrences are never deleted.
GRANT SELECT, INSERT, UPDATE ON billing.recurring_invoices, billing.recurring_occurrences TO billing_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON billing.recurring_invoice_items TO billing_api;
GRANT SELECT ON billing.recurring_invoices, billing.recurring_invoice_items, billing.recurring_occurrences
  TO billing_worker, billing_support;
