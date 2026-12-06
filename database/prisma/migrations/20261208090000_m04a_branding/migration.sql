-- Invoice branding (customizable template settings), versioned and immutable.
-- IMP-19 follow-up (IMP-08 "templates" gap) | BSD-006 §06 template_versions | SR-07.1
--
-- Each save is a new version; the newest is current. An issued invoice records the
-- version it was issued with (snapshot payload), so later changes never alter past PDFs.

CREATE TABLE billing.branding_versions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version          integer      NOT NULL UNIQUE CHECK (version >= 1),
  accent_color     varchar(7)   NOT NULL CHECK (accent_color ~ '^#[0-9a-f]{6}$'),
  footer_text      varchar(500),
  show_sac_hsn     boolean      NOT NULL DEFAULT true,
  show_tax_summary boolean      NOT NULL DEFAULT true,
  show_bank        boolean      NOT NULL DEFAULT true,
  -- Logo embedded as base64 (PNG/JPEG only, checked by the API; ≤ 256 KB decoded).
  logo_mime        varchar(20)  CHECK (logo_mime IN ('image/png', 'image/jpeg')),
  logo_base64      text         CHECK (logo_base64 IS NULL OR length(logo_base64) <= 350000),
  created_by       uuid         NOT NULL REFERENCES billing.users (id) ON DELETE RESTRICT,
  created_at       timestamptz  NOT NULL DEFAULT now(),
  CHECK ((logo_mime IS NULL) = (logo_base64 IS NULL))
);
CREATE TRIGGER branding_versions_immutable BEFORE UPDATE OR DELETE ON billing.branding_versions
  FOR EACH ROW EXECUTE FUNCTION billing.reject_change();

-- Must match database/grants.manifest.json.
GRANT SELECT, INSERT ON billing.branding_versions TO billing_api;
GRANT SELECT ON billing.branding_versions TO billing_worker, billing_support;
