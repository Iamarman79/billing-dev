-- M04d: logos are uploaded as static SVG. Earlier PNG/JPEG versions stay valid
-- so existing branding versions (and invoices frozen to them) still render.
ALTER TABLE billing.branding_versions DROP CONSTRAINT branding_versions_logo_mime_check;
ALTER TABLE billing.branding_versions
  ADD CONSTRAINT branding_versions_logo_mime_check
  CHECK (logo_mime IN ('image/svg+xml', 'image/png', 'image/jpeg'));
