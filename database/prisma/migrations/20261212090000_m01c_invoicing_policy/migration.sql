-- Invoicing policy for international invoices (configurable instead of always strict).
-- Defaults to the strict GST-export checks; an administrator may relax them per company.
-- Uses the existing billing_api UPDATE grant on company_settings (no new grants).
ALTER TABLE billing.company_settings
  ADD COLUMN international_policy jsonb NOT NULL DEFAULT
    '{"internationalTaxRuleRequired":true,"exportEligibilityRequired":true,"lutRequired":true,"statutoryRateRequired":true}'
    CHECK (jsonb_typeof(international_policy) = 'object');
