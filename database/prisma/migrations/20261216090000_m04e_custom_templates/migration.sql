-- M04e: uploaded invoice templates (HTML or static SVG), owner decision 2026-12-08.
-- Each upload is an immutable version. Activation is an append-only log: the newest
-- row decides which template new invoices use (custom_template_id NULL = built-in).
-- Issuing freezes the active template id in the snapshot, so later changes never
-- alter issued PDFs. The API checks every template before it is stored.

CREATE TABLE billing.custom_templates (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version       integer      NOT NULL UNIQUE CHECK (version >= 1),
  name          varchar(80)  NOT NULL CHECK (length(btrim(name)) >= 2),
  format        varchar(10)  NOT NULL CHECK (format IN ('HTML', 'SVG')),
  source        text         NOT NULL CHECK (length(source) BETWEEN 1 AND 524288),
  content_hash  varchar(64)  NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  line_slots    integer      CHECK (line_slots IS NULL OR line_slots BETWEEN 1 AND 50),
  uploaded_by   uuid         NOT NULL REFERENCES billing.users (id) ON DELETE RESTRICT,
  created_at    timestamptz  NOT NULL DEFAULT now(),
  CHECK ((format = 'SVG') = (line_slots IS NOT NULL))
);
CREATE TRIGGER custom_templates_immutable BEFORE UPDATE OR DELETE ON billing.custom_templates
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();

CREATE TABLE billing.custom_template_activations (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq                bigint       GENERATED ALWAYS AS IDENTITY UNIQUE,
  custom_template_id uuid         REFERENCES billing.custom_templates (id) ON DELETE RESTRICT,
  activated_by       uuid         NOT NULL REFERENCES billing.users (id) ON DELETE RESTRICT,
  activated_at       timestamptz  NOT NULL DEFAULT now()
);
CREATE TRIGGER custom_template_activations_immutable BEFORE UPDATE OR DELETE ON billing.custom_template_activations
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();

-- Must match database/grants.manifest.json.
GRANT SELECT, INSERT ON billing.custom_templates, billing.custom_template_activations TO billing_api;
GRANT SELECT ON billing.custom_templates TO billing_worker, billing_support;
GRANT SELECT ON billing.custom_template_activations TO billing_support;
