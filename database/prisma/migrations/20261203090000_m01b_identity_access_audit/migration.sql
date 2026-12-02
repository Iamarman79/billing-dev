-- M01b (identity part): users, roles, permissions, invitations, audit log
-- IMP-06 | BSD-006 §05 (identity, access, invitations), §15 (audit_logs) | SR-01.1–3, SR-10.1
-- | AT-01, AT-21, AT-22 | Decision D03 (docs/decisions/D03-identity-access-decisions.md)
--
-- Company/registration/currency masters belong to IMP-08 (rest of M01b).
-- user_client_scopes is intentionally NOT created: D03 #3 = all clients visible.

-- ---------------------------------------------------------------- roles / permissions
CREATE TABLE billing.roles (
  id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code   varchar(32)  NOT NULL UNIQUE CHECK (code ~ '^[A-Z]+$'),
  label  varchar(100) NOT NULL,
  active boolean      NOT NULL DEFAULT true
);

CREATE TABLE billing.permissions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        varchar(80) NOT NULL UNIQUE CHECK (code ~ '^[a-z]+(\.[a-z]+)+$'),
  description text        NOT NULL
);

CREATE TABLE billing.role_permissions (
  role_id       uuid NOT NULL REFERENCES billing.roles (id) ON DELETE RESTRICT,
  permission_id uuid NOT NULL REFERENCES billing.permissions (id) ON DELETE RESTRICT,
  PRIMARY KEY (role_id, permission_id)
);

-- ---------------------------------------------------------------- users
-- One row per internal person, created when an invitation is accepted. The identity
-- provider (Supabase Auth) holds credentials; we hold status and role (authoritative).
CREATE TABLE billing.users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_subject  uuid         NOT NULL UNIQUE,
  email         varchar(254) NOT NULL CHECK (email = lower(email) AND position('@' in email) > 1),
  display_name  varchar(200) NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 200),
  status        varchar(32)  NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
  authz_version integer      NOT NULL DEFAULT 1 CHECK (authz_version >= 1),
  created_at    timestamptz  NOT NULL DEFAULT now(),
  updated_at    timestamptz  NOT NULL DEFAULT now(),
  last_seen_at  timestamptz,
  disabled_at   timestamptz,
  CHECK ((status = 'DISABLED') = (disabled_at IS NOT NULL))
);
CREATE UNIQUE INDEX users_email_key ON billing.users (lower(email));

-- Exactly one role per user initially (BSD-006: composite PK + UK user_id).
CREATE TABLE billing.user_roles (
  user_id     uuid        NOT NULL UNIQUE REFERENCES billing.users (id) ON DELETE RESTRICT,
  role_id     uuid        NOT NULL REFERENCES billing.roles (id) ON DELETE RESTRICT,
  assigned_by uuid        REFERENCES billing.users (id) ON DELETE RESTRICT,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role_id)
);

-- ---------------------------------------------------------------- invitations
CREATE TABLE billing.invitations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email            varchar(254) NOT NULL CHECK (email = lower(email) AND position('@' in email) > 1),
  display_name     varchar(200) CHECK (display_name IS NULL OR length(btrim(display_name)) BETWEEN 1 AND 200),
  role_id          uuid         NOT NULL REFERENCES billing.roles (id) ON DELETE RESTRICT,
  invited_by       uuid         REFERENCES billing.users (id) ON DELETE RESTRICT, -- NULL = system bootstrap
  status           varchar(32)  NOT NULL DEFAULT 'PENDING'
                   CHECK (status IN ('PENDING', 'ACCEPTED', 'EXPIRED', 'REVOKED')),
  expires_at       timestamptz  NOT NULL,
  provider_ref     varchar(200), -- identity-provider user id; never a token
  created_at       timestamptz  NOT NULL DEFAULT now(),
  accepted_at      timestamptz,
  accepted_user_id uuid         REFERENCES billing.users (id) ON DELETE RESTRICT,
  CHECK ((status = 'ACCEPTED') = (accepted_at IS NOT NULL AND accepted_user_id IS NOT NULL)),
  CHECK (expires_at > created_at)
);
-- One pending invitation per normalized email (BSD-006 §05).
CREATE UNIQUE INDEX invitations_one_pending ON billing.invitations (lower(email)) WHERE status = 'PENDING';

-- ---------------------------------------------------------------- audit_logs
-- Append-only (SR-10.1): runtime may INSERT and SELECT only; a trigger blocks UPDATE,
-- DELETE and TRUNCATE for everyone, including the owner during normal operation.
CREATE TABLE billing.audit_logs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id       uuid         REFERENCES billing.users (id) ON DELETE RESTRICT,
  actor_kind     varchar(32)  NOT NULL CHECK (actor_kind IN ('USER', 'SYSTEM', 'ANONYMOUS')),
  action         varchar(100) NOT NULL CHECK (action ~ '^[a-z]+(\.[a-z_]+)+$'),
  entity_type    varchar(80)  NOT NULL,
  entity_id      uuid,        -- polymorphic: deliberately no FK (BSD-006)
  request_id     uuid         NOT NULL,
  event_at       timestamptz  NOT NULL DEFAULT now(),
  effective_date date,
  outcome        varchar(32)  NOT NULL CHECK (outcome IN ('SUCCESS', 'DENIED', 'FAILED')),
  summary        jsonb        NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(summary) = 'object'),
  policy_version varchar(40),
  CHECK ((actor_kind = 'USER') = (actor_id IS NOT NULL))
);
CREATE INDEX audit_logs_entity_idx ON billing.audit_logs (entity_type, entity_id, event_at DESC);
CREATE INDEX audit_logs_actor_idx ON billing.audit_logs (actor_id, event_at DESC);
CREATE INDEX audit_logs_event_idx ON billing.audit_logs (event_at DESC, id DESC);

CREATE FUNCTION billing.audit_logs_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only (% denied)', TG_OP USING ERRCODE = '42501';
END
$$;
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON billing.audit_logs
  FOR EACH ROW EXECUTE FUNCTION billing.audit_logs_append_only();
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON billing.audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION billing.audit_logs_append_only();

-- ---------------------------------------------------------------- last-admin guard
-- Defense in depth for SR-01.3 "protect last active administrator": a transaction that
-- removes an active administrator (deactivation, role change, role removal) may not
-- leave none. Other updates (e.g. last_seen_at) are never blocked. The API checks first
-- and returns a clear 409; this trigger catches anything that bypasses it.
CREATE FUNCTION billing.assert_active_admin_remains() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  removes_admin boolean;
BEGIN
  IF TG_TABLE_NAME = 'users' THEN
    removes_admin := OLD.status = 'ACTIVE' AND NEW.status <> 'ACTIVE' AND EXISTS (
      SELECT 1 FROM billing.user_roles ur JOIN billing.roles r ON r.id = ur.role_id
       WHERE ur.user_id = OLD.id AND r.code = 'ADMIN');
  ELSE
    removes_admin := (TG_OP = 'DELETE' OR NEW.role_id <> OLD.role_id)
      AND EXISTS (SELECT 1 FROM billing.roles WHERE id = OLD.role_id AND code = 'ADMIN')
      AND EXISTS (SELECT 1 FROM billing.users WHERE id = OLD.user_id AND status = 'ACTIVE');
  END IF;
  IF removes_admin AND NOT EXISTS (
    SELECT 1 FROM billing.users u
      JOIN billing.user_roles ur ON ur.user_id = u.id
      JOIN billing.roles r ON r.id = ur.role_id
     WHERE u.status = 'ACTIVE' AND r.code = 'ADMIN'
  ) THEN
    RAISE EXCEPTION 'at least one active administrator must remain' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER users_keep_admin AFTER UPDATE ON billing.users
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing.assert_active_admin_remains();
CREATE CONSTRAINT TRIGGER user_roles_keep_admin AFTER UPDATE OR DELETE ON billing.user_roles
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION billing.assert_active_admin_remains();

CREATE FUNCTION billing.touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER users_touch BEFORE UPDATE ON billing.users
  FOR EACH ROW EXECUTE FUNCTION billing.touch_updated_at();

-- ---------------------------------------------------------------- reference data
-- Immutable role and permission codes (BSD-006 §05 "Seed immutable role/permission
-- codes"). Mapping per SRS-005 role matrix + D03. Changing it needs a reviewed migration.
INSERT INTO billing.roles (code, label) VALUES
  ('ADMIN', 'Administrator'), ('FINANCE', 'Finance'), ('STAFF', 'Staff'), ('VIEWER', 'Viewer');

INSERT INTO billing.permissions (code, description) VALUES
  ('dashboard.read',   'View the dashboard'),
  ('client.read',      'View clients'),
  ('client.manage',    'Create, edit and archive clients'),
  ('service.read',     'View services'),
  ('service.manage',   'Create, edit and archive services'),
  ('invoice.read',     'View invoices'),
  ('invoice.create',   'Create and edit invoice drafts'),
  ('invoice.submit',   'Submit drafts for approval'),
  ('invoice.approve',  'Return or approve invoices (never one''s own: maker-checker)'),
  ('invoice.issue',    'Issue approved invoices'),
  ('quotation.manage', 'Create, share and convert quotations'),
  ('payment.read',     'View payments'),
  ('payment.record',   'Record and allocate payments'),
  ('payment.reverse',  'Reverse payments'),
  ('credit.manage',    'Create and issue credit notes'),
  ('recurring.manage', 'Manage recurring schedules'),
  ('report.read',      'View financial reports'),
  ('report.export',    'Export financial reports'),
  ('audit.read',       'View the activity (audit) log'),
  ('team.manage',      'Invite users, change roles, deactivate users, reset MFA'),
  ('settings.manage',  'Manage company, tax, numbering and notification settings');

INSERT INTO billing.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM billing.roles r CROSS JOIN billing.permissions p
 WHERE (r.code = 'ADMIN')
    OR (r.code = 'FINANCE' AND p.code IN ('dashboard.read','client.read','client.manage','service.read',
        'service.manage','invoice.read','invoice.create','invoice.submit','invoice.approve','invoice.issue',
        'quotation.manage','payment.read','payment.record','payment.reverse','credit.manage',
        'recurring.manage','report.read','report.export'))
    OR (r.code = 'STAFF' AND p.code IN ('dashboard.read','client.read','client.manage','service.read',
        'service.manage','invoice.read','invoice.create','invoice.submit','quotation.manage'))
    OR (r.code = 'VIEWER' AND p.code IN ('dashboard.read','client.read','service.read','invoice.read',
        'report.read'));

-- ---------------------------------------------------------------- grants (explicit)
-- Must match database/grants.manifest.json. No DELETE anywhere; audit is INSERT+SELECT.
GRANT SELECT ON billing.roles, billing.permissions, billing.role_permissions
  TO billing_api, billing_worker, billing_support;
GRANT SELECT, INSERT, UPDATE ON billing.users, billing.user_roles, billing.invitations TO billing_api;
GRANT SELECT, INSERT ON billing.audit_logs TO billing_api;
GRANT INSERT ON billing.audit_logs TO billing_worker;
GRANT SELECT ON billing.users, billing.user_roles, billing.invitations, billing.audit_logs TO billing_support;
