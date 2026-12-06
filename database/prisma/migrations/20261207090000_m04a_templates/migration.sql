-- M04a (documents): immutable template versions and the template used by each document.
-- IMP-19 | BSD-006 §06 (template_versions), §15 (documents) | SR-07.1–3 | AT-11, AT-22
--
-- Templates are trusted, source-controlled HTML/CSS with bundled fonts. The renderer
-- registers the version it ships (key, version, content hash); a version never changes.

CREATE TABLE billing.template_versions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_key     varchar(80) NOT NULL CHECK (template_key ~ '^[a-z0-9][a-z0-9_.-]{0,79}$'),
  version          integer     NOT NULL CHECK (version >= 1),
  asset_manifest   jsonb       NOT NULL CHECK (jsonb_typeof(asset_manifest) = 'array'),
  content_hash     varchar(64) NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  renderer_version varchar(80) NOT NULL,
  -- NULL: registered by the renderer (code release), not by a person.
  published_by     uuid        REFERENCES billing.users (id) ON DELETE RESTRICT,
  published_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (template_key, version)
);
CREATE TRIGGER template_versions_immutable BEFORE UPDATE OR DELETE ON billing.template_versions
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();

ALTER TABLE billing.documents
  ADD COLUMN template_version_id uuid REFERENCES billing.template_versions (id) ON DELETE RESTRICT,
  -- A ready PDF records exactly which template rendered it.
  ADD CONSTRAINT documents_pdf_template CHECK (kind <> 'INVOICE_PDF' OR status <> 'READY' OR template_version_id IS NOT NULL);

-- A READY file is never overwritten or re-pointed (template included).
CREATE OR REPLACE FUNCTION billing.documents_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'READY' AND (
       NEW.status <> 'READY' OR NEW.object_key IS DISTINCT FROM OLD.object_key
    OR NEW.sha256 IS DISTINCT FROM OLD.sha256 OR NEW.mime IS DISTINCT FROM OLD.mime
    OR NEW.size_bytes IS DISTINCT FROM OLD.size_bytes OR NEW.ready_at IS DISTINCT FROM OLD.ready_at
    OR NEW.template_version_id IS DISTINCT FROM OLD.template_version_id) THEN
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

-- Must match database/grants.manifest.json.
GRANT SELECT, INSERT ON billing.template_versions TO billing_worker;
GRANT SELECT ON billing.template_versions TO billing_api, billing_support;
