-- M02c: administrator approval controls (owner decision, 2026-12-07; deviates from D03 #4).
-- 1. Only administrators approve invoices and credit notes (FINANCE loses invoice.approve).
-- 2. An administrator's own invoices and credit notes need no second approver
--    (document.approveown); everyone else still submits for an administrator's approval.
-- 3. Only administrators cancel issued invoices (invoice.cancel) or discard un-issued
--    ones (invoice.discard). Discarded invoices are kept, never deleted: no grant changes.

INSERT INTO billing.permissions (code, description) VALUES
  ('document.approveown', 'Approve invoices and credit notes one prepared (administrators)'),
  ('invoice.cancel',        'Cancel issued invoices'),
  ('invoice.discard',       'Discard invoices that were never issued');

INSERT INTO billing.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM billing.roles r CROSS JOIN billing.permissions p
 WHERE r.code = 'ADMIN' AND p.code IN ('document.approveown', 'invoice.cancel', 'invoice.discard');

DELETE FROM billing.role_permissions rp
 USING billing.roles r, billing.permissions p
 WHERE rp.role_id = r.id AND rp.permission_id = p.id
   AND r.code = 'FINANCE' AND p.code = 'invoice.approve';

-- Credit notes: the preparer-never-approves rule moves to the API (permission based).
ALTER TABLE billing.credit_notes DROP CONSTRAINT credit_notes_check1;

-- Invoices: a DISCARDED state for never-issued invoices.
ALTER TABLE billing.invoices DROP CONSTRAINT invoices_state_check;
ALTER TABLE billing.invoices ADD CONSTRAINT invoices_state_check CHECK (state IN (
  'DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'STATUTORY_PENDING', 'ISSUED', 'CANCELLED', 'DISCARDED'));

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
    OR (OLD.state = 'ISSUED' AND NEW.state = 'CANCELLED')
    -- Admin discard: never numbered, so no gap in the invoice series.
    OR (OLD.state IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED') AND NEW.state = 'DISCARDED')) THEN
    RAISE EXCEPTION 'an invoice cannot go from % to %', OLD.state, NEW.state USING ERRCODE = '42501';
  END IF;
  IF OLD.state IN ('CANCELLED', 'DISCARDED') THEN
    RAISE EXCEPTION '% invoices are immutable', lower(OLD.state) USING ERRCODE = '42501';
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
