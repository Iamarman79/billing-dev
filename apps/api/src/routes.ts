import type { Router } from 'express';
import type pg from 'pg';
import type { RouteContext } from './app.js';
import { registerDashboardRoutes } from './dashboard/dashboard.js';
import { createDirectoryRepository } from './directory/repository.js';
import { registerDirectoryRoutes } from './directory/routes.js';
import { registerBrandingRoutes } from './branding/branding.js';
import { registerCreditRoutes } from './credits/credits.js';
import type { IdentityProviderAdmin } from './identity/identity-provider.js';
import type { createIdentityRepository } from './identity/repository.js';
import { registerIdentityRoutes } from './identity/routes.js';
import { registerDocumentRoutes } from './invoices/documents.js';
import { createInvoiceLifecycle } from './invoices/lifecycle.js';
import { createInvoiceRepository } from './invoices/repository.js';
import { registerInvoiceRoutes } from './invoices/routes.js';
import { registerJobRoutes } from './jobs/routes.js';
import type { FieldCipher } from './lib/field-cipher.js';
import { registerPaymentRoutes } from './payments/payments.js';
import { registerQuoteRoutes } from './quotes/quotes.js';
import { createRecurringService, registerRecurringRoutes } from './recurring/recurring.js';
import { registerReportRoutes } from './reports/reports.js';
import { registerReceiptRoutes } from './payments/receipts.js';
import { createSettingsRepository } from './settings/repository.js';
import { registerInvoicingPolicyRoutes } from './settings/invoicing-policy.js';
import { registerCustomTemplateRoutes } from './settings/custom-templates.js';
import { registerTaxRuleRoutes } from './settings/tax-rules.js';
import { registerSettingsRoutes } from './settings/routes.js';

export interface ApiRouteDeps {
  readonly pool: pg.Pool;
  readonly identity: ReturnType<typeof createIdentityRepository>;
  readonly idp: IdentityProviderAdmin | undefined;
  readonly cipher: FieldCipher | undefined;
  readonly webAppUrl: string;
}

/**
 * Every authenticated API v1 module, in one place, so the server and the P0 security
 * smoke test (IMP-24) mount exactly the same routes.
 */
export function registerApiRoutes(router: Router, ctx: RouteContext, deps: ApiRouteDeps): void {
  const { pool } = deps;
  registerIdentityRoutes(router, {
    repo: deps.identity,
    idp: deps.idp,
    logger: ctx.logger,
    cursorSecret: ctx.cursorSecret,
    inviteRedirectUrl: `${deps.webAppUrl}/invite`,
  });
  registerSettingsRoutes(router, {
    repo: createSettingsRepository(pool, deps.cipher),
    logger: ctx.logger,
  });
  registerInvoicingPolicyRoutes(router, { pool, logger: ctx.logger });
  registerTaxRuleRoutes(router, { pool, logger: ctx.logger });
  registerDirectoryRoutes(router, {
    repo: createDirectoryRepository(pool),
    logger: ctx.logger,
    cursorSecret: ctx.cursorSecret,
  });
  registerJobRoutes(router, { pool, logger: ctx.logger });
  registerDashboardRoutes(router, { pool, logger: ctx.logger });
  registerReportRoutes(router, { pool, logger: ctx.logger });
  registerPaymentRoutes(router, { pool, logger: ctx.logger, cursorSecret: ctx.cursorSecret });
  registerReceiptRoutes(router, { pool, logger: ctx.logger });
  registerCreditRoutes(router, { pool, logger: ctx.logger, cursorSecret: ctx.cursorSecret });
  registerBrandingRoutes(router, { pool, logger: ctx.logger });
  registerCustomTemplateRoutes(router, { pool, logger: ctx.logger });
  registerDocumentRoutes(router, { pool, logger: ctx.logger, secret: ctx.cursorSecret });
  const invoiceRepo = createInvoiceRepository(pool);
  registerQuoteRoutes(router, {
    pool,
    invoices: invoiceRepo,
    logger: ctx.logger,
    cursorSecret: ctx.cursorSecret,
  });
  registerRecurringRoutes(router, {
    service: createRecurringService(pool, invoiceRepo),
    logger: ctx.logger,
    cursorSecret: ctx.cursorSecret,
  });
  registerInvoiceRoutes(router, {
    repo: invoiceRepo,
    lifecycle: createInvoiceLifecycle(pool, invoiceRepo),
    pool,
    logger: ctx.logger,
    cursorSecret: ctx.cursorSecret,
  });
}
