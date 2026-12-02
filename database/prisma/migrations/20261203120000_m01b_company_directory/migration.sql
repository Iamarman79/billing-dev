-- M01b (company + directory part): currencies, versioned company identity, tax
-- registrations, encrypted bank accounts, numbering sequences, clients, contacts,
-- addresses, service categories and services.
-- IMP-08/09 | BSD-006 §06, §07, §08 (currencies), §09 (invoice_sequences) | SR-02.1, SR-03.1–2
-- | AT-02, AT-03, AT-21, AT-22
--
-- Deferred: template_versions (IMP-19, with the PDF renderer), exchange_rates and
-- tax_profiles (M02a, IMP-11/13), document_numbers (M02b, IMP-16), logo documents (IMP-19).
-- No client scopes (D03 #3).

-- ---------------------------------------------------------------- currencies
CREATE TABLE billing.currencies (
  code        varchar(3)  PRIMARY KEY CHECK (code ~ '^[A-Z]{3}$'),
  name        varchar(80) NOT NULL,
  minor_units integer     NOT NULL CHECK (minor_units BETWEEN 0 AND 6),
  enabled     boolean     NOT NULL DEFAULT true
);
-- Approved seed list (BSD-006 §26): INR/USD/EUR/GBP/AED (2), JPY (0). Finance (D01)
-- confirms which are enabled; admins can disable any except the company base currency.
INSERT INTO billing.currencies (code, name, minor_units) VALUES
  ('INR', 'Indian Rupee', 2), ('USD', 'US Dollar', 2), ('EUR', 'Euro', 2),
  ('GBP', 'Pound Sterling', 2), ('AED', 'UAE Dirham', 2), ('JPY', 'Japanese Yen', 0);

-- ---------------------------------------------------------------- company
CREATE TABLE billing.company_settings (
  singleton          boolean     PRIMARY KEY DEFAULT true CHECK (singleton),
  current_version_id uuid,       -- FK added after company_versions exists
  timezone           varchar(64) NOT NULL DEFAULT 'Asia/Kolkata',
  base_currency      varchar(3)  NOT NULL DEFAULT 'INR' REFERENCES billing.currencies (code),
  revision           integer     NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_by         uuid        REFERENCES billing.users (id),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE billing.company_versions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    boolean      NOT NULL DEFAULT true REFERENCES billing.company_settings (singleton),
  version       integer      NOT NULL CHECK (version >= 1),
  status        varchar(32)  NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED')),
  legal_name    varchar(200) NOT NULL CHECK (length(btrim(legal_name)) BETWEEN 1 AND 200),
  display_name  varchar(200) CHECK (display_name IS NULL OR length(btrim(display_name)) BETWEEN 1 AND 200),
  address       jsonb        NOT NULL CHECK (jsonb_typeof(address) = 'object'),
  country       varchar(2)   NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  email         varchar(254),
  phone         varchar(40),
  website       varchar(200),
  branding      jsonb        NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(branding) = 'object'),
  created_by    uuid         NOT NULL REFERENCES billing.users (id),
  created_at    timestamptz  NOT NULL DEFAULT now(),
  updated_at    timestamptz  NOT NULL DEFAULT now(),
  published_by  uuid         REFERENCES billing.users (id),
  published_at  timestamptz,
  UNIQUE (company_id, version),
  CHECK ((status = 'PUBLISHED') = (published_at IS NOT NULL AND published_by IS NOT NULL))
);
-- At most one editable draft at a time.
CREATE UNIQUE INDEX company_versions_one_draft ON billing.company_versions (company_id) WHERE status = 'DRAFT';

ALTER TABLE billing.company_settings
  ADD CONSTRAINT company_settings_current_version_fk FOREIGN KEY (current_version_id)
  REFERENCES billing.company_versions (id) DEFERRABLE INITIALLY DEFERRED;

-- Published versions are immutable snapshots (BSD-006 §06); only DRAFT → PUBLISHED.
CREATE FUNCTION billing.company_versions_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'PUBLISHED' THEN
      RAISE EXCEPTION 'published company versions are immutable' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'PUBLISHED' THEN
    RAISE EXCEPTION 'published company versions are immutable' USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER company_versions_immutable BEFORE UPDATE OR DELETE ON billing.company_versions
  FOR EACH ROW EXECUTE FUNCTION billing.company_versions_guard();

-- The current pointer may only reference a PUBLISHED version.
CREATE FUNCTION billing.company_current_must_be_published() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.current_version_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM billing.company_versions WHERE id = NEW.current_version_id AND status = 'PUBLISHED'
  ) THEN
    RAISE EXCEPTION 'current company version must be published' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER company_settings_current_published AFTER INSERT OR UPDATE ON billing.company_settings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing.company_current_must_be_published();

-- ---------------------------------------------------------------- tax registrations
CREATE TABLE billing.tax_registrations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_key varchar(64) NOT NULL UNIQUE CHECK (registration_key ~ '^[A-Z0-9][A-Z0-9_-]{0,63}$'),
  label            varchar(100) NOT NULL,
  jurisdiction     varchar(32) NOT NULL CHECK (jurisdiction IN ('IN_GST', 'UNREGISTERED')),
  tax_id           varchar(64), -- GSTIN when IN_GST; masked in logs
  state_code       varchar(10),
  country          varchar(2)  NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  status           varchar(32) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'RETIRED')),
  valid_from       date        NOT NULL,
  valid_to         date,
  approved_by      uuid        REFERENCES billing.users (id),
  approved_at      timestamptz,
  revision         integer     NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to >= valid_from),
  CHECK ((jurisdiction = 'IN_GST') = (tax_id IS NOT NULL AND state_code IS NOT NULL)),
  CHECK (tax_id IS NULL OR tax_id ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  CHECK (tax_id IS NULL OR substr(tax_id, 1, 2) = state_code),
  CHECK ((status IN ('APPROVED', 'RETIRED')) = (approved_at IS NOT NULL AND approved_by IS NOT NULL))
);
-- No overlapping APPROVED periods for the same tax identity (BSD-006 §06). A trigger with
-- an advisory lock instead of an exclusion constraint: no extension (btree_gist) needed.
CREATE FUNCTION billing.tax_registrations_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status IN ('APPROVED', 'RETIRED') AND (
       NEW.tax_id IS DISTINCT FROM OLD.tax_id OR NEW.state_code IS DISTINCT FROM OLD.state_code
    OR NEW.jurisdiction <> OLD.jurisdiction OR NEW.country <> OLD.country OR NEW.valid_from <> OLD.valid_from
    OR NEW.registration_key <> OLD.registration_key OR (OLD.status = 'RETIRED')) THEN
    RAISE EXCEPTION 'approved registrations can only be retired (by closing valid_to)' USING ERRCODE = '42501';
  END IF;
  IF NEW.status = 'APPROVED' AND NEW.tax_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('billing.tax_registration:' || NEW.tax_id));
    IF EXISTS (
      SELECT 1 FROM billing.tax_registrations r
       WHERE r.id <> NEW.id AND r.status = 'APPROVED' AND r.tax_id = NEW.tax_id
         AND daterange(r.valid_from, r.valid_to, '[]') && daterange(NEW.valid_from, NEW.valid_to, '[]')
    ) THEN
      RAISE EXCEPTION 'an approved registration with this tax ID already covers these dates' USING ERRCODE = '23P01';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER tax_registrations_guard BEFORE INSERT OR UPDATE ON billing.tax_registrations
  FOR EACH ROW EXECUTE FUNCTION billing.tax_registrations_guard();

-- ---------------------------------------------------------------- bank accounts
-- Account numbers are encrypted by the application (AES-256-GCM, key outside the DB);
-- only the masked form is ever listed, logged or audited (BSD-006 §06).
CREATE TABLE billing.bank_accounts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label              varchar(100) NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 100),
  holder             varchar(200) NOT NULL CHECK (length(btrim(holder)) BETWEEN 1 AND 200),
  bank_name          varchar(200) NOT NULL CHECK (length(btrim(bank_name)) BETWEEN 1 AND 200),
  account_ciphertext text         NOT NULL CHECK (account_ciphertext LIKE 'v1:%'),
  masked_account     varchar(30)  NOT NULL,
  ifsc               varchar(20)  CHECK (ifsc IS NULL OR ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  swift              varchar(20)  CHECK (swift IS NULL OR swift ~ '^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$'),
  currency           varchar(3)   NOT NULL REFERENCES billing.currencies (code),
  active             boolean      NOT NULL DEFAULT true,
  revision           integer      NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at         timestamptz  NOT NULL DEFAULT now(),
  updated_at         timestamptz  NOT NULL DEFAULT now(),
  CHECK (ifsc IS NOT NULL OR swift IS NOT NULL)
);

-- ---------------------------------------------------------------- numbering
-- Sequence settings scaffold (IMP-007 §05 "may be scaffolded in S2"); number reservation
-- (document_numbers, TX-01) arrives with M02b / IMP-16/17.
CREATE TABLE billing.invoice_sequences (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id uuid        NOT NULL REFERENCES billing.tax_registrations (id) ON DELETE RESTRICT,
  document_type   varchar(32) NOT NULL CHECK (document_type IN ('INVOICE', 'CREDIT_NOTE', 'RECEIPT', 'QUOTATION')),
  financial_year  varchar(9)  NOT NULL CHECK (financial_year ~ '^[0-9]{4}-[0-9]{2}$'),
  prefix          varchar(20) NOT NULL CHECK (prefix ~ '^[A-Za-z0-9/-]*$'),
  next_value      bigint      NOT NULL DEFAULT 1 CHECK (next_value > 0),
  padding         integer     NOT NULL CHECK (padding BETWEEN 1 AND 10),
  revision        integer     NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (registration_id, document_type, financial_year)
);
-- Numbers are never reused: next_value can only move forward (SR-06; BSD-006 §09).
CREATE FUNCTION billing.invoice_sequences_forward_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.next_value < OLD.next_value THEN
    RAISE EXCEPTION 'sequence next_value cannot decrease (no number reuse)' USING ERRCODE = '23514';
  END IF;
  IF NEW.registration_id <> OLD.registration_id OR NEW.document_type <> OLD.document_type
     OR NEW.financial_year <> OLD.financial_year THEN
    RAISE EXCEPTION 'sequence scope is immutable' USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER invoice_sequences_forward_only BEFORE UPDATE ON billing.invoice_sequences
  FOR EACH ROW EXECUTE FUNCTION billing.invoice_sequences_forward_only();

-- ---------------------------------------------------------------- clients
CREATE TABLE billing.clients (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name               varchar(200) NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  legal_name         varchar(200),
  country            varchar(2)   NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  tax_id             varchar(64),
  tax_status         varchar(32)  NOT NULL DEFAULT 'UNREGISTERED'
                     CHECK (tax_status IN ('REGISTERED', 'UNREGISTERED', 'COMPOSITION', 'OVERSEAS', 'SEZ')),
  default_currency   varchar(3)   NOT NULL REFERENCES billing.currencies (code),
  default_terms_days integer      NOT NULL DEFAULT 15 CHECK (default_terms_days BETWEEN 0 AND 365),
  notes              varchar(1000),
  archived_at        timestamptz,
  archive_reason     varchar(500),
  created_by         uuid         NOT NULL REFERENCES billing.users (id),
  created_at         timestamptz  NOT NULL DEFAULT now(),
  updated_at         timestamptz  NOT NULL DEFAULT now(),
  revision           integer      NOT NULL DEFAULT 1 CHECK (revision >= 1),
  CHECK ((tax_status = 'REGISTERED') = (tax_id IS NOT NULL)),
  CHECK ((archived_at IS NULL) = (archive_reason IS NULL))
);
-- No unique name (duplicate WARNING only, BSD-006 §07); searchable normalized name.
CREATE INDEX clients_name_idx ON billing.clients (lower(name), id);
CREATE INDEX clients_active_name_idx ON billing.clients (lower(name), id) WHERE archived_at IS NULL;

CREATE TABLE billing.client_contacts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id   uuid         NOT NULL REFERENCES billing.clients (id) ON DELETE RESTRICT,
  name        varchar(200) NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  email       varchar(254) CHECK (email IS NULL OR (email = lower(email) AND position('@' in email) > 1)),
  phone       varchar(40),
  is_primary  boolean      NOT NULL DEFAULT false,
  archived_at timestamptz,
  created_at  timestamptz  NOT NULL DEFAULT now(),
  updated_at  timestamptz  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX client_contacts_one_primary ON billing.client_contacts (client_id)
  WHERE is_primary AND archived_at IS NULL;

CREATE TABLE billing.client_addresses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id   uuid         NOT NULL REFERENCES billing.clients (id) ON DELETE RESTRICT,
  kind        varchar(32)  NOT NULL CHECK (kind IN ('BILLING', 'SHIPPING')),
  line1       varchar(200) NOT NULL CHECK (length(btrim(line1)) BETWEEN 1 AND 200),
  line2       varchar(200),
  city        varchar(100) NOT NULL CHECK (length(btrim(city)) BETWEEN 1 AND 100),
  state_code  varchar(32),
  postcode    varchar(20),
  country     varchar(2)   NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  is_default  boolean      NOT NULL DEFAULT false,
  archived_at timestamptz,
  created_at  timestamptz  NOT NULL DEFAULT now(),
  updated_at  timestamptz  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX client_addresses_one_default ON billing.client_addresses (client_id, kind)
  WHERE is_default AND archived_at IS NULL;

-- ---------------------------------------------------------------- services
CREATE TABLE billing.service_categories (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        varchar(100) NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  archived_at timestamptz,
  created_at  timestamptz  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX service_categories_name_key ON billing.service_categories (lower(name));

CREATE TABLE billing.services (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id   uuid           REFERENCES billing.service_categories (id) ON DELETE RESTRICT,
  name          varchar(200)   NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  description   varchar(500)   NOT NULL DEFAULT '',
  sac_hsn       varchar(20)    CHECK (sac_hsn IS NULL OR sac_hsn ~ '^[0-9]{4,8}$'),
  unit          varchar(32)    NOT NULL,
  default_price numeric(20, 6) NOT NULL CHECK (default_price >= 0),
  currency      varchar(3)     NOT NULL REFERENCES billing.currencies (code),
  archived_at   timestamptz,
  created_by    uuid           NOT NULL REFERENCES billing.users (id),
  created_at    timestamptz    NOT NULL DEFAULT now(),
  updated_at    timestamptz    NOT NULL DEFAULT now(),
  revision      integer        NOT NULL DEFAULT 1 CHECK (revision >= 1)
);
CREATE INDEX services_active_name_idx ON billing.services (lower(name), id) WHERE archived_at IS NULL;

-- ---------------------------------------------------------------- grants (explicit)
-- Must match database/grants.manifest.json. No DELETE anywhere: archive instead.
GRANT SELECT ON billing.currencies TO billing_api, billing_worker, billing_support;
GRANT UPDATE (enabled) ON billing.currencies TO billing_api;
GRANT SELECT, INSERT, UPDATE ON
  billing.company_settings, billing.company_versions, billing.tax_registrations,
  billing.bank_accounts, billing.invoice_sequences, billing.clients, billing.client_contacts,
  billing.client_addresses, billing.service_categories, billing.services
  TO billing_api;
GRANT SELECT ON
  billing.company_settings, billing.company_versions, billing.tax_registrations,
  billing.invoice_sequences, billing.clients, billing.client_contacts, billing.client_addresses,
  billing.service_categories, billing.services
  TO billing_worker, billing_support;
-- Support may see bank metadata but never the ciphertext column.
GRANT SELECT (id, label, holder, bank_name, masked_account, ifsc, swift, currency, active, revision, created_at, updated_at)
  ON billing.bank_accounts TO billing_support;
