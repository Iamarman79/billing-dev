-- M02a (billing core) + early M04a primitives: versioned tax profiles and components,
-- export authorizations, exchange-rate observations, invoice header/lines/tax
-- components, private document metadata, durable jobs and idempotency records.
-- IMP-11 | BSD-006 §08, §09 (invoices), §10 (items, taxes), §15 (documents), §16 (jobs,
-- idempotency), §19 DB-02/06/07/10 | SR-04/05, SR-X02/X03 | AT-04, AT-05, AT-22, AT-23
--
-- Types (BSD-006 legend): money M = numeric(20,6); FX = numeric(24,12); tax rate
-- R = numeric(12,6) percentage points. Business dates are `date`, never timestamps.
--
-- Deferred (their parent tables do not exist yet; added later with nullable expand):
--   template_version_id on invoices/documents (IMP-19); document_numbers, invoice_snapshots,
--   invoice_events (M02b, IMP-16); quote/recurring source links (IMP-29/32); credit note,
--   receipt and quotation document owners (IMP-26/29).

-- ---------------------------------------------------------------- tax profiles
-- Versioned typed rules reviewed by finance; no executable scripts (BSD-006 §08).
CREATE TABLE billing.tax_profiles (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_key     varchar(80) NOT NULL CHECK (profile_key ~ '^[A-Z0-9][A-Z0-9_.-]{0,79}$'),
  version         integer     NOT NULL CHECK (version >= 1),
  jurisdiction    varchar(32) NOT NULL CHECK (jurisdiction IN ('IN_GST', 'NON_GST', 'FOREIGN')),
  treatment       varchar(32) NOT NULL CHECK (treatment IN (
                    'TAXABLE', 'EXEMPT', 'NIL_RATED', 'NON_GST', 'OUT_OF_SCOPE',
                    'EXPORT_LUT', 'EXPORT_WITH_TAX', 'REVERSE_CHARGE', 'FOREIGN_VAT')),
  document_type   varchar(32) NOT NULL CHECK (document_type IN ('INVOICE', 'CREDIT_NOTE', 'RECEIPT', 'QUOTATION')),
  effective_from  date        NOT NULL,
  effective_to    date        CHECK (effective_to IS NULL OR effective_to >= effective_from),
  status          varchar(32) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'RETIRED')),
  reason          text        NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  applicability   jsonb       NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(applicability) = 'object'),
  declaration     text        CHECK (declaration IS NULL OR length(declaration) <= 2000),
  rounding_policy varchar(64) NOT NULL CHECK (rounding_policy ~ '^[A-Z0-9_]{1,64}$'),
  approved_by     uuid        REFERENCES billing.users (id) ON DELETE RESTRICT,
  approved_at     timestamptz,
  revision        integer     NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (profile_key, version),
  CHECK (status = 'DRAFT' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)),
  -- Foreign VAT can never masquerade as GST, and GST treatments stay under IN_GST.
  CHECK (jurisdiction <> 'IN_GST' OR treatment IN
         ('TAXABLE', 'EXEMPT', 'NIL_RATED', 'EXPORT_LUT', 'EXPORT_WITH_TAX', 'REVERSE_CHARGE')),
  CHECK (jurisdiction <> 'NON_GST' OR treatment IN ('NON_GST', 'OUT_OF_SCOPE')),
  CHECK (jurisdiction <> 'FOREIGN' OR treatment IN ('FOREIGN_VAT', 'OUT_OF_SCOPE'))
);
CREATE INDEX tax_profiles_effective_idx ON billing.tax_profiles (profile_key, effective_from);

CREATE TABLE billing.tax_profile_components (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid          NOT NULL REFERENCES billing.tax_profiles (id) ON DELETE RESTRICT,
  code       varchar(32)   NOT NULL CHECK (code IN ('CGST', 'SGST', 'UTGST', 'IGST', 'CESS', 'FOREIGN_VAT', 'FOREIGN_OTHER')),
  rate       numeric(12,6) NOT NULL CHECK (rate >= 0 AND rate <= 100),
  -- Exclusive taxable base only, initially (BSD-006 §08).
  base_rule  varchar(32)   NOT NULL DEFAULT 'TAXABLE_VALUE' CHECK (base_rule IN ('TAXABLE_VALUE')),
  ordinal    integer       NOT NULL CHECK (ordinal >= 1),
  UNIQUE (profile_id, ordinal),
  UNIQUE (profile_id, code)
);

-- Lifecycle DRAFT → APPROVED → RETIRED. Approved rows are immutable except retiring and
-- closing effective_to; no overlapping APPROVED intervals per key (DB-06: locked
-- publishing instead of btree_gist). Approval requires a coherent component set.
CREATE FUNCTION billing.tax_profiles_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  n_components integer;
  n_positive integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'RETIRED' THEN
      RAISE EXCEPTION 'retired tax profiles are immutable' USING ERRCODE = '42501';
    END IF;
    IF NEW.profile_key <> OLD.profile_key OR NEW.version <> OLD.version THEN
      RAISE EXCEPTION 'tax profile identity is immutable' USING ERRCODE = '42501';
    END IF;
    IF OLD.status = 'APPROVED' AND (
         NEW.jurisdiction <> OLD.jurisdiction OR NEW.treatment <> OLD.treatment
      OR NEW.document_type <> OLD.document_type OR NEW.effective_from <> OLD.effective_from
      OR NEW.reason <> OLD.reason OR NEW.applicability <> OLD.applicability
      OR NEW.declaration IS DISTINCT FROM OLD.declaration OR NEW.rounding_policy <> OLD.rounding_policy
      OR NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
      OR NEW.status NOT IN ('APPROVED', 'RETIRED')
      OR (OLD.effective_to IS NOT NULL AND (NEW.effective_to IS NULL OR NEW.effective_to > OLD.effective_to))) THEN
      RAISE EXCEPTION 'approved tax profiles can only be retired or have their end date brought forward'
        USING ERRCODE = '42501';
    END IF;
    IF OLD.status = 'DRAFT' AND NEW.status = 'RETIRED' THEN
      RAISE EXCEPTION 'a draft tax profile cannot be retired' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'tax profiles are created as drafts and approved separately' USING ERRCODE = '23514';
  END IF;

  IF NEW.status = 'APPROVED' THEN
    IF TG_OP = 'UPDATE' AND OLD.status = 'DRAFT' THEN
      SELECT count(*), count(*) FILTER (WHERE rate > 0) INTO n_components, n_positive
        FROM billing.tax_profile_components WHERE profile_id = NEW.id;
      IF NEW.treatment IN ('TAXABLE', 'EXPORT_WITH_TAX', 'FOREIGN_VAT') AND n_positive = 0 THEN
        RAISE EXCEPTION 'a % profile needs at least one component with a rate', NEW.treatment USING ERRCODE = '23514';
      END IF;
      IF NEW.treatment IN ('EXEMPT', 'NIL_RATED', 'NON_GST', 'OUT_OF_SCOPE', 'EXPORT_LUT', 'REVERSE_CHARGE')
         AND n_positive > 0 THEN
        RAISE EXCEPTION 'a % profile charges no tax on the invoice', NEW.treatment USING ERRCODE = '23514';
      END IF;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('billing.tax_profile:' || NEW.profile_key));
    IF EXISTS (
      SELECT 1 FROM billing.tax_profiles p
       WHERE p.id <> NEW.id AND p.profile_key = NEW.profile_key AND p.status = 'APPROVED'
         AND daterange(p.effective_from, p.effective_to, '[]') && daterange(NEW.effective_from, NEW.effective_to, '[]')
    ) THEN
      RAISE EXCEPTION 'another approved version of % covers these dates', NEW.profile_key USING ERRCODE = '23P01';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER tax_profiles_guard BEFORE INSERT OR UPDATE ON billing.tax_profiles
  FOR EACH ROW EXECUTE FUNCTION billing.tax_profiles_guard();

-- Components change only while their profile is a draft, and their codes must fit the
-- profile's jurisdiction (GST codes only under IN_GST; foreign codes only under FOREIGN).
CREATE FUNCTION billing.tax_profile_components_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  p record;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT status INTO p FROM billing.tax_profiles WHERE id = OLD.profile_id FOR SHARE;
    IF p.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'components of an approved tax profile are immutable' USING ERRCODE = '42501';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  END IF;
  SELECT status, jurisdiction INTO p FROM billing.tax_profiles WHERE id = NEW.profile_id FOR SHARE;
  IF p.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'components of an approved tax profile are immutable' USING ERRCODE = '42501';
  END IF;
  IF (NEW.code IN ('CGST', 'SGST', 'UTGST', 'IGST', 'CESS')) <> (p.jurisdiction = 'IN_GST') THEN
    RAISE EXCEPTION 'component % does not belong to a % profile', NEW.code, p.jurisdiction USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tax_profile_components_guard BEFORE INSERT OR UPDATE OR DELETE ON billing.tax_profile_components
  FOR EACH ROW EXECUTE FUNCTION billing.tax_profile_components_guard();

ALTER TABLE billing.services
  ADD COLUMN tax_profile_id uuid REFERENCES billing.tax_profiles (id) ON DELETE RESTRICT;

-- ---------------------------------------------------------------- documents
-- Private object metadata only; files live in private storage (BSD-006 §15). Every
-- document has an owner: a financial record, or the staff member who staged it.
CREATE TABLE billing.documents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind          varchar(32)  NOT NULL CHECK (kind IN ('INVOICE_PDF', 'ATTACHMENT', 'EVIDENCE', 'LOGO')),
  owner_user_id uuid         REFERENCES billing.users (id) ON DELETE RESTRICT,
  invoice_id    uuid,        -- FK added after invoices exist
  generation    integer      NOT NULL DEFAULT 1 CHECK (generation > 0),
  status        varchar(32)  NOT NULL DEFAULT 'NOT_REQUESTED'
                CHECK (status IN ('NOT_REQUESTED', 'QUEUED', 'PROCESSING', 'READY', 'FAILED')),
  object_key    varchar(512) UNIQUE CHECK (object_key IS NULL OR object_key ~ '^[A-Za-z0-9/_.-]+$'),
  sha256        varchar(64)  CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  mime          varchar(100),
  size_bytes    bigint       CHECK (size_bytes IS NULL OR size_bytes >= 0),
  scan_status   varchar(32)  NOT NULL DEFAULT 'PENDING'
                CHECK (scan_status IN ('NOT_REQUIRED', 'PENDING', 'CLEAN', 'INFECTED', 'FAILED')),
  created_by    uuid         REFERENCES billing.users (id) ON DELETE RESTRICT,
  ready_at      timestamptz,
  error_code    varchar(100),
  created_at    timestamptz  NOT NULL DEFAULT now(),
  updated_at    timestamptz  NOT NULL DEFAULT now(),
  -- At most one financial owner (more owner columns join this list later), and some owner.
  CHECK (num_nonnulls(invoice_id) <= 1),
  CHECK (num_nonnulls(invoice_id, owner_user_id) >= 1),
  -- A generated PDF belongs to its financial record.
  CHECK (kind <> 'INVOICE_PDF' OR invoice_id IS NOT NULL),
  CHECK (status <> 'READY' OR (object_key IS NOT NULL AND sha256 IS NOT NULL AND mime IS NOT NULL
                               AND size_bytes IS NOT NULL AND ready_at IS NOT NULL))
);
CREATE UNIQUE INDEX documents_invoice_generation_uk ON billing.documents (invoice_id, kind, generation)
  WHERE invoice_id IS NOT NULL;

-- A READY file is never overwritten or re-pointed: a new generation is a new row.
CREATE FUNCTION billing.documents_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'READY' AND (
       NEW.status <> 'READY' OR NEW.object_key IS DISTINCT FROM OLD.object_key
    OR NEW.sha256 IS DISTINCT FROM OLD.sha256 OR NEW.mime IS DISTINCT FROM OLD.mime
    OR NEW.size_bytes IS DISTINCT FROM OLD.size_bytes OR NEW.ready_at IS DISTINCT FROM OLD.ready_at) THEN
    RAISE EXCEPTION 'a ready document is immutable; create a new generation' USING ERRCODE = '42501';
  END IF;
  IF NEW.kind <> OLD.kind OR NEW.generation <> OLD.generation
     OR (OLD.invoice_id IS NOT NULL AND NEW.invoice_id IS DISTINCT FROM OLD.invoice_id) THEN
    RAISE EXCEPTION 'document kind, generation and financial owner are immutable' USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER documents_guard BEFORE UPDATE ON billing.documents
  FOR EACH ROW EXECUTE FUNCTION billing.documents_guard();

ALTER TABLE billing.tax_registrations
  ADD COLUMN registration_evidence_id uuid REFERENCES billing.documents (id) ON DELETE RESTRICT;

-- ---------------------------------------------------------------- export authorizations
CREATE TABLE billing.export_authorizations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id uuid         NOT NULL REFERENCES billing.tax_registrations (id) ON DELETE RESTRICT,
  kind            varchar(32)  NOT NULL CHECK (kind IN ('LUT', 'BOND')),
  reference       varchar(100) NOT NULL CHECK (length(btrim(reference)) BETWEEN 1 AND 100),
  valid_from      date         NOT NULL,
  valid_to        date         NOT NULL CHECK (valid_to >= valid_from),
  status          varchar(32)  NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'RETIRED')),
  evidence_id     uuid         REFERENCES billing.documents (id) ON DELETE RESTRICT,
  approved_by     uuid         REFERENCES billing.users (id) ON DELETE RESTRICT,
  approved_at     timestamptz,
  revision        integer      NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at      timestamptz  NOT NULL DEFAULT now(),
  updated_at      timestamptz  NOT NULL DEFAULT now(),
  UNIQUE (registration_id, kind, reference),
  -- Approval needs evidence (the filed LUT/bond) and an approver.
  CHECK (status = 'DRAFT' OR (evidence_id IS NOT NULL AND approved_by IS NOT NULL AND approved_at IS NOT NULL))
);

CREATE FUNCTION billing.export_authorizations_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'RETIRED' OR (OLD.status = 'APPROVED' AND (
         NEW.status NOT IN ('APPROVED', 'RETIRED') OR NEW.registration_id <> OLD.registration_id
      OR NEW.kind <> OLD.kind OR NEW.reference <> OLD.reference OR NEW.valid_from <> OLD.valid_from
      OR NEW.valid_to > OLD.valid_to OR NEW.evidence_id IS DISTINCT FROM OLD.evidence_id
      OR NEW.approved_by IS DISTINCT FROM OLD.approved_by)) THEN
      RAISE EXCEPTION 'approved export authorizations can only be retired or shortened' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'export authorizations are created as drafts' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'APPROVED' THEN
    PERFORM pg_advisory_xact_lock(hashtext('billing.export_authorization:' || NEW.registration_id::text || NEW.kind));
    IF EXISTS (
      SELECT 1 FROM billing.export_authorizations a
       WHERE a.id <> NEW.id AND a.registration_id = NEW.registration_id AND a.kind = NEW.kind
         AND a.status = 'APPROVED'
         AND daterange(a.valid_from, a.valid_to, '[]') && daterange(NEW.valid_from, NEW.valid_to, '[]')
    ) THEN
      RAISE EXCEPTION 'another approved % covers these dates', NEW.kind USING ERRCODE = '23P01';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER export_authorizations_guard BEFORE INSERT OR UPDATE ON billing.export_authorizations
  FOR EACH ROW EXECUTE FUNCTION billing.export_authorizations_guard();

-- ---------------------------------------------------------------- exchange rates
-- Immutable approved observations: rate = to-currency units per one from-currency unit.
-- Corrections are new observations (new source/date), never overwrites (BSD-006 §08).
CREATE TABLE billing.exchange_rates (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_currency varchar(3)    NOT NULL REFERENCES billing.currencies (code),
  to_currency   varchar(3)    NOT NULL REFERENCES billing.currencies (code),
  rate          numeric(24,12) NOT NULL CHECK (rate > 0),
  rate_date     date          NOT NULL,
  source        varchar(100)  NOT NULL CHECK (length(btrim(source)) BETWEEN 1 AND 100),
  purpose       varchar(32)   NOT NULL CHECK (purpose IN ('REPORTING', 'STATUTORY', 'SETTLEMENT')),
  evidence_id   uuid          REFERENCES billing.documents (id) ON DELETE RESTRICT,
  approved_by   uuid          NOT NULL REFERENCES billing.users (id) ON DELETE RESTRICT,
  approved_at   timestamptz   NOT NULL DEFAULT now(),
  created_at    timestamptz   NOT NULL DEFAULT now(),
  UNIQUE (from_currency, to_currency, rate_date, source, purpose),
  CHECK (from_currency <> to_currency OR rate = 1)
);
CREATE FUNCTION billing.reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME USING ERRCODE = '42501';
END
$$;
CREATE TRIGGER exchange_rates_immutable BEFORE UPDATE OR DELETE ON billing.exchange_rates
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();

-- ---------------------------------------------------------------- invoices
-- Incomplete drafts are allowed; client, registration, company version, currency and
-- issue date become mandatory once the invoice leaves DRAFT (BSD-006 §09).
CREATE TABLE billing.invoices (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id               uuid          REFERENCES billing.clients (id) ON DELETE RESTRICT,
  created_by              uuid          NOT NULL REFERENCES billing.users (id) ON DELETE RESTRICT,
  registration_id         uuid          REFERENCES billing.tax_registrations (id) ON DELETE RESTRICT,
  company_version_id      uuid          REFERENCES billing.company_versions (id) ON DELETE RESTRICT,
  state                   varchar(32)   NOT NULL DEFAULT 'DRAFT' CHECK (state IN (
                            'DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'STATUTORY_PENDING', 'ISSUED', 'CANCELLED')),
  revision                integer       NOT NULL DEFAULT 1 CHECK (revision >= 1),
  mode                    varchar(32)   CHECK (mode IS NULL OR mode ~ '^[A-Z_]{1,32}$'),
  document_type           varchar(32)   CHECK (document_type IS NULL OR document_type ~ '^[A-Z_]{1,32}$'),
  currency                varchar(3)    REFERENCES billing.currencies (code),
  issue_date              date,
  due_date                date,
  reference               varchar(100),
  notes                   varchar(2000),
  document_discount_kind  varchar(32)   CHECK (document_discount_kind IN ('PERCENT', 'AMOUNT')),
  document_discount       numeric(20,6) CHECK (document_discount >= 0),
  place_of_supply         varchar(32)   CHECK (place_of_supply IS NULL OR place_of_supply ~ '^[A-Z0-9_]{1,32}$'),
  reverse_charge          boolean,
  treatment               varchar(32)   CHECK (treatment IS NULL OR treatment ~ '^[A-Z_]{1,32}$'),
  reporting_rate_id       uuid          REFERENCES billing.exchange_rates (id) ON DELETE RESTRICT,
  statutory_rate_id       uuid          REFERENCES billing.exchange_rates (id) ON DELETE RESTRICT,
  export_authorization_id uuid          REFERENCES billing.export_authorizations (id) ON DELETE RESTRICT,
  export_eligibility      jsonb         CHECK (export_eligibility IS NULL OR jsonb_typeof(export_eligibility) = 'object'),
  declaration             text          CHECK (declaration IS NULL OR length(declaration) <= 2000),
  bank_account_id         uuid          REFERENCES billing.bank_accounts (id) ON DELETE RESTRICT,
  client_override         jsonb         CHECK (client_override IS NULL OR jsonb_typeof(client_override) = 'object'),
  issued_at               timestamptz,
  cancelled_at            timestamptz,
  cancellation_date       date,
  created_at              timestamptz   NOT NULL DEFAULT now(),
  updated_at              timestamptz   NOT NULL DEFAULT now(),
  CHECK (due_date IS NULL OR issue_date IS NULL OR due_date >= issue_date),
  CHECK ((document_discount_kind IS NULL) = (document_discount IS NULL)),
  CHECK (document_discount_kind IS DISTINCT FROM 'PERCENT' OR document_discount <= 100),
  CHECK (state = 'DRAFT' OR (client_id IS NOT NULL AND registration_id IS NOT NULL
         AND company_version_id IS NOT NULL AND currency IS NOT NULL AND issue_date IS NOT NULL)),
  CHECK (state <> 'ISSUED' OR issued_at IS NOT NULL),
  CHECK (issued_at IS NULL OR state IN ('ISSUED', 'CANCELLED')),
  CHECK ((state = 'CANCELLED') = (cancelled_at IS NOT NULL))
);
-- DB-02 listing indexes.
CREATE INDEX invoices_client_idx ON billing.invoices (client_id, issue_date DESC, id DESC);
CREATE INDEX invoices_state_idx ON billing.invoices (state, issue_date DESC, id DESC);
CREATE INDEX invoices_currency_idx ON billing.invoices (currency, issue_date, id);
CREATE INDEX invoices_due_idx ON billing.invoices (due_date, id) WHERE state = 'ISSUED';

-- New invoices start as drafts; an archived client can't be chosen (SR-03); revisions
-- only move forward; issued invoices can only be cancelled; cancelled ones are final.
-- (Full transition rules and snapshots arrive with IMP-16/17.)
CREATE FUNCTION billing.invoices_guard() RETURNS trigger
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
  IF OLD.state = 'CANCELLED' THEN
    RAISE EXCEPTION 'cancelled invoices are immutable' USING ERRCODE = '42501';
  END IF;
  IF OLD.state = 'ISSUED' AND NEW.state <> 'CANCELLED' THEN
    RAISE EXCEPTION 'an issued invoice can only be cancelled' USING ERRCODE = '42501';
  END IF;
  IF NEW.created_by <> OLD.created_by THEN
    RAISE EXCEPTION 'invoice creator is immutable' USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER invoices_guard BEFORE INSERT OR UPDATE ON billing.invoices
  FOR EACH ROW EXECUTE FUNCTION billing.invoices_guard();

ALTER TABLE billing.documents
  ADD CONSTRAINT documents_invoice_fk FOREIGN KEY (invoice_id) REFERENCES billing.invoices (id) ON DELETE RESTRICT;

-- ---------------------------------------------------------------- invoice items
CREATE TABLE billing.invoice_items (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id         uuid          NOT NULL REFERENCES billing.invoices (id) ON DELETE RESTRICT,
  position           integer       NOT NULL CHECK (position >= 1),
  service_id         uuid          REFERENCES billing.services (id) ON DELETE RESTRICT,
  description        varchar(500),
  sac_hsn            varchar(20)   CHECK (sac_hsn IS NULL OR sac_hsn ~ '^[0-9]{4,8}$'),
  unit               varchar(32)   CHECK (unit IS NULL OR unit ~ '^[A-Z][A-Z_]{1,31}$'),
  quantity           numeric(20,6) CHECK (quantity > 0),
  unit_price         numeric(20,6) CHECK (unit_price >= 0),
  discount_kind      varchar(32)   CHECK (discount_kind IN ('PERCENT', 'AMOUNT')),
  discount_input     numeric(20,6) CHECK (discount_input >= 0),
  tax_profile_id     uuid          REFERENCES billing.tax_profiles (id) ON DELETE RESTRICT,
  -- Server-computed (IMP-12); nonnegative.
  gross              numeric(20,6) CHECK (gross >= 0),
  line_discount      numeric(20,6) CHECK (line_discount >= 0),
  allocated_discount numeric(20,6) CHECK (allocated_discount >= 0),
  taxable            numeric(20,6) CHECK (taxable >= 0),
  tax_total          numeric(20,6) CHECK (tax_total >= 0),
  line_total         numeric(20,6) CHECK (line_total >= 0),
  created_at         timestamptz   NOT NULL DEFAULT now(),
  updated_at         timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT invoice_items_position_uk UNIQUE (invoice_id, position) DEFERRABLE INITIALLY IMMEDIATE,
  CHECK ((discount_kind IS NULL) = (discount_input IS NULL)),
  CHECK (discount_kind IS DISTINCT FROM 'PERCENT' OR discount_input <= 100)
);
CREATE INDEX invoice_items_service_idx ON billing.invoice_items (service_id) WHERE service_id IS NOT NULL;

-- ---------------------------------------------------------------- invoice taxes
-- No client-supplied tax: code and rate are copied from the approved component.
CREATE TABLE billing.invoice_taxes (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_item_id      uuid          NOT NULL REFERENCES billing.invoice_items (id) ON DELETE RESTRICT,
  profile_component_id uuid          NOT NULL REFERENCES billing.tax_profile_components (id) ON DELETE RESTRICT,
  code                 varchar(32)   NOT NULL,
  rate                 numeric(12,6) NOT NULL CHECK (rate >= 0),
  taxable_base         numeric(20,6) NOT NULL CHECK (taxable_base >= 0),
  amount               numeric(20,6) NOT NULL CHECK (amount >= 0),
  ordinal              integer       NOT NULL CHECK (ordinal >= 1),
  UNIQUE (invoice_item_id, ordinal)
);
CREATE INDEX invoice_taxes_component_idx ON billing.invoice_taxes (profile_component_id);

-- Lines and their tax components change only while the invoice is a DRAFT (the
-- invoice row is share-locked, so a concurrent state change waits). A line's tax
-- profile must be APPROVED when chosen; tax rows must copy that profile's components.
CREATE FUNCTION billing.invoice_items_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  inv_state varchar(32);
  prof_status varchar(32);
BEGIN
  SELECT state INTO inv_state FROM billing.invoices
   WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_id ELSE NEW.invoice_id END FOR SHARE;
  IF inv_state <> 'DRAFT' THEN
    RAISE EXCEPTION 'lines can only change while the invoice is a draft' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND NEW.invoice_id <> OLD.invoice_id THEN
    RAISE EXCEPTION 'a line cannot move to another invoice' USING ERRCODE = '42501';
  END IF;
  IF NEW.service_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.service_id IS DISTINCT FROM OLD.service_id)
     AND EXISTS (SELECT 1 FROM billing.services WHERE id = NEW.service_id AND archived_at IS NOT NULL) THEN
    RAISE EXCEPTION 'an archived service cannot be added to an invoice' USING ERRCODE = '23514';
  END IF;
  IF NEW.tax_profile_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.tax_profile_id IS DISTINCT FROM OLD.tax_profile_id) THEN
    SELECT status INTO prof_status FROM billing.tax_profiles WHERE id = NEW.tax_profile_id;
    IF prof_status <> 'APPROVED' THEN
      RAISE EXCEPTION 'only approved tax profiles can be used on a line' USING ERRCODE = '23514';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER invoice_items_guard BEFORE INSERT OR UPDATE OR DELETE ON billing.invoice_items
  FOR EACH ROW EXECUTE FUNCTION billing.invoice_items_guard();

CREATE FUNCTION billing.invoice_taxes_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  inv_state varchar(32);
  item_profile uuid;
  comp record;
BEGIN
  SELECT i.state, it.tax_profile_id INTO inv_state, item_profile
    FROM billing.invoice_items it JOIN billing.invoices i ON i.id = it.invoice_id
   WHERE it.id = CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_item_id ELSE NEW.invoice_item_id END
     FOR SHARE OF i;
  IF inv_state <> 'DRAFT' THEN
    RAISE EXCEPTION 'tax components can only change while the invoice is a draft' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND NEW.invoice_item_id <> OLD.invoice_item_id THEN
    RAISE EXCEPTION 'a tax component cannot move to another line' USING ERRCODE = '42501';
  END IF;
  SELECT profile_id, code, rate INTO comp FROM billing.tax_profile_components WHERE id = NEW.profile_component_id;
  IF item_profile IS NULL OR comp.profile_id <> item_profile THEN
    RAISE EXCEPTION 'tax component does not belong to the line''s tax profile' USING ERRCODE = '23514';
  END IF;
  IF NEW.code <> comp.code OR NEW.rate <> comp.rate THEN
    RAISE EXCEPTION 'tax code and rate must be copied from the approved component' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER invoice_taxes_guard BEFORE INSERT OR UPDATE OR DELETE ON billing.invoice_taxes
  FOR EACH ROW EXECUTE FUNCTION billing.invoice_taxes_guard();

-- At commit, a computed line's tax_total equals the sum of its components (BSD-006 §10).
CREATE FUNCTION billing.invoice_tax_reconcile() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  item_id uuid;
  expected numeric(20,6);
  actual numeric(20,6);
BEGIN
  -- Separate branches: each table's row type only has its own columns.
  IF TG_TABLE_NAME = 'invoice_items' THEN
    item_id := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    item_id := OLD.invoice_item_id;
  ELSE
    item_id := NEW.invoice_item_id;
  END IF;
  SELECT tax_total INTO expected FROM billing.invoice_items WHERE id = item_id;
  IF expected IS NULL THEN RETURN NULL; END IF; -- not computed yet, or line removed
  SELECT coalesce(sum(amount), 0) INTO actual FROM billing.invoice_taxes WHERE invoice_item_id = item_id;
  IF actual <> expected THEN
    RAISE EXCEPTION 'line tax_total % does not match its components (%)', expected, actual USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER invoice_items_tax_reconcile AFTER INSERT OR UPDATE ON billing.invoice_items
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing.invoice_tax_reconcile();
CREATE CONSTRAINT TRIGGER invoice_taxes_tax_reconcile AFTER INSERT OR UPDATE OR DELETE ON billing.invoice_taxes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing.invoice_tax_reconcile();

-- ---------------------------------------------------------------- jobs (durable outbox)
-- Payload carries a version and resource IDs only. Claims use FOR UPDATE SKIP LOCKED and
-- a lease token; completion is conditional on the token (fencing) (BSD-006 §16).
CREATE TABLE billing.jobs (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_key            varchar(200) NOT NULL UNIQUE CHECK (length(btrim(job_key)) >= 1),
  type               varchar(40)  NOT NULL CHECK (type ~ '^[a-z][a-z0-9_.]{0,39}$'),
  payload            jsonb        NOT NULL DEFAULT '{}'
                     CHECK (jsonb_typeof(payload) = 'object' AND pg_column_size(payload) <= 4096),
  payload_version    integer      NOT NULL DEFAULT 1 CHECK (payload_version >= 1),
  status             varchar(32)  NOT NULL DEFAULT 'QUEUED'
                     CHECK (status IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'REVIEW')),
  run_after          timestamptz  NOT NULL DEFAULT now(),
  attempt            integer      NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  max_attempts       integer      NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 50),
  lease_until        timestamptz,
  lease_token        uuid,
  claimed_by         varchar(100),
  last_error_code    varchar(100),
  last_error_summary varchar(500),
  request_id         uuid,
  finished_at        timestamptz,
  created_at         timestamptz  NOT NULL DEFAULT now(),
  updated_at         timestamptz  NOT NULL DEFAULT now(),
  CHECK (attempt <= max_attempts),
  CHECK ((status = 'RUNNING') = (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((status IN ('SUCCEEDED', 'FAILED')) = (finished_at IS NOT NULL))
);
CREATE INDEX jobs_queued_idx ON billing.jobs (run_after, id) WHERE status = 'QUEUED';
CREATE INDEX jobs_running_idx ON billing.jobs (lease_until, id) WHERE status = 'RUNNING';

-- Finished jobs are history; type, key and payload never change after enqueue.
CREATE FUNCTION billing.jobs_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('SUCCEEDED', 'FAILED') THEN
    RAISE EXCEPTION 'finished jobs are immutable' USING ERRCODE = '42501';
  END IF;
  IF NEW.job_key <> OLD.job_key OR NEW.type <> OLD.type OR NEW.payload <> OLD.payload
     OR NEW.payload_version <> OLD.payload_version OR NEW.attempt < OLD.attempt THEN
    RAISE EXCEPTION 'job identity, payload and attempt count are append-only' USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER jobs_guard BEFORE UPDATE ON billing.jobs
  FOR EACH ROW EXECUTE FUNCTION billing.jobs_guard();

-- ---------------------------------------------------------------- idempotency
-- Written in the same transaction as the operation; same key + different request hash
-- is a conflict; an exact replay returns the stored result (BSD-006 §16).
CREATE TABLE billing.idempotency_records (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id      uuid         NOT NULL REFERENCES billing.users (id) ON DELETE RESTRICT,
  operation     varchar(100) NOT NULL CHECK (operation ~ '^[a-z][a-z0-9_.]{0,99}$'),
  key           varchar(128) NOT NULL CHECK (key ~ '^[A-Za-z0-9_-]{8,128}$'),
  request_hash  varchar(64)  NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  result_status integer      CHECK (result_status BETWEEN 100 AND 599),
  result        jsonb,
  resource_id   uuid,
  expires_at    timestamptz,
  created_at    timestamptz  NOT NULL DEFAULT now(),
  completed_at  timestamptz,
  UNIQUE (actor_id, operation, key),
  CHECK ((completed_at IS NULL) = (result_status IS NULL))
);
CREATE FUNCTION billing.idempotency_records_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.completed_at IS NOT NULL OR NEW.actor_id <> OLD.actor_id OR NEW.operation <> OLD.operation
     OR NEW.key <> OLD.key OR NEW.request_hash <> OLD.request_hash THEN
    RAISE EXCEPTION 'idempotency records are written once' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER idempotency_records_guard BEFORE UPDATE ON billing.idempotency_records
  FOR EACH ROW EXECUTE FUNCTION billing.idempotency_records_guard();

-- ---------------------------------------------------------------- grants (explicit)
-- Must match database/grants.manifest.json. No DELETE except draft invoice lines and
-- their tax components (guarded by trigger: drafts only), so editors can remove lines.
GRANT SELECT, INSERT, UPDATE ON
  billing.tax_profiles, billing.tax_profile_components, billing.export_authorizations,
  billing.invoices, billing.documents, billing.idempotency_records
  TO billing_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON billing.invoice_items, billing.invoice_taxes TO billing_api;
GRANT SELECT, INSERT ON billing.exchange_rates, billing.jobs TO billing_api;
GRANT SELECT ON
  billing.tax_profiles, billing.tax_profile_components, billing.export_authorizations,
  billing.exchange_rates, billing.invoices, billing.invoice_items, billing.invoice_taxes
  TO billing_worker, billing_support;
GRANT SELECT, INSERT, UPDATE ON billing.jobs TO billing_worker;
GRANT SELECT, UPDATE ON billing.documents TO billing_worker;
GRANT SELECT ON billing.jobs, billing.documents TO billing_support;
