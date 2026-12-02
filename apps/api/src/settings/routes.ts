import type { Logger } from '@billing/shared';
import {
  BankAccount,
  BankAccountInput,
  BankAccountUpdate,
  CompanySettings,
  CompanySettingsUpdate,
  CompanyVersionInput,
  Currency,
  CurrencyUpdate,
  REAUTH_MAX_AGE_MINUTES,
  Readiness,
  RegistrationAction,
  Sequence,
  SequenceInput,
  SequenceUpdate,
  TaxRegistration,
  TaxRegistrationInput,
  dataEnvelope,
} from '@billing/validation';
import type { Response, Router } from 'express';
import { z } from 'zod';
import { ApiError } from '../http/api-error.js';
import { principalOf, requirePermission, requireRecentAuth } from '../http/auth.js';
import { sendContract } from '../http/respond.js';
import { parseRequest } from '../http/validate.js';
import type { SettingsRepository } from './repository.js';

const IdParams = z.strictObject({ id: z.uuid() });
const CodeParams = z.strictObject({ code: z.string().regex(/^[A-Z]{3}$/) });
const requestIdOf = (res: Response) => String(res.locals.requestId);

/** Company settings API (IMP-08; SR-02.1; D03 #9: risky settings need a recent sign-in). */
export function registerSettingsRoutes(
  router: Router,
  deps: { repo: SettingsRepository; logger: Logger; now?: () => Date },
): void {
  const { repo, logger } = deps;
  const manage = requirePermission('settings.manage');
  const recent = requireRecentAuth(REAUTH_MAX_AGE_MINUTES, deps.now);
  const actor = (res: Response) => principalOf(res).userId;
  const send = <S extends z.ZodType>(res: Response, schema: S, data: z.input<S>, status = 200) => {
    sendContract(
      res,
      logger,
      dataEnvelope(schema),
      { data, requestId: requestIdOf(res) } as never,
      status,
    );
  };

  // Reference data any signed-in user needs (pickers): enabled currencies only.
  router.get('/currencies', async (_req, res) => {
    send(res, z.array(Currency), await repo.currencies(true));
  });

  // Readiness is visible to those who will issue (Admin, Finance).
  router.get('/settings/readiness', async (_req, res) => {
    const p = principalOf(res);
    if (!p.permissions.has('settings.manage') && !p.permissions.has('invoice.issue'))
      throw new ApiError('FORBIDDEN');
    send(res, Readiness, await repo.readiness(deps.now?.()));
  });

  router.get('/settings/company', manage, async (_req, res) => {
    send(res, CompanySettings, await repo.companySettings());
  });
  router.patch('/settings/company', manage, recent, async (req, res) => {
    const body = parseRequest(CompanySettingsUpdate, 'body', req.body);
    send(
      res,
      CompanySettings,
      await repo.updateCompanySettings(body, actor(res), requestIdOf(res)),
    );
  });
  router.put('/settings/company/draft', manage, recent, async (req, res) => {
    const body = parseRequest(CompanyVersionInput, 'body', req.body);
    send(res, CompanySettings, await repo.saveDraft(body, actor(res), requestIdOf(res)));
  });
  router.post('/settings/company/draft/publish', manage, recent, async (_req, res) => {
    send(res, CompanySettings, await repo.publishDraft(actor(res), requestIdOf(res)));
  });

  router.get('/settings/currencies', manage, async (_req, res) => {
    send(res, z.array(Currency), await repo.currencies(false));
  });
  router.patch('/settings/currencies/:code', manage, recent, async (req, res) => {
    const { code } = parseRequest(CodeParams, 'params', req.params);
    const body = parseRequest(CurrencyUpdate, 'body', req.body);
    await repo.setCurrencyEnabled(code, body.enabled, actor(res), requestIdOf(res));
    send(res, z.array(Currency), await repo.currencies(false));
  });

  router.get('/settings/registrations', manage, async (_req, res) => {
    send(res, z.array(TaxRegistration), await repo.registrations());
  });
  router.post('/settings/registrations', manage, recent, async (req, res) => {
    const body = parseRequest(TaxRegistrationInput, 'body', req.body);
    send(
      res,
      TaxRegistration,
      await repo.createRegistration(body, actor(res), requestIdOf(res)),
      201,
    );
  });
  for (const [path, to] of [
    ['approve', 'APPROVED'],
    ['retire', 'RETIRED'],
  ] as const) {
    router.post(`/settings/registrations/:id/${path}`, manage, recent, async (req, res) => {
      const { id } = parseRequest(IdParams, 'params', req.params);
      const body = parseRequest(RegistrationAction, 'body', req.body);
      send(
        res,
        TaxRegistration,
        await repo.transitionRegistration(
          id,
          to,
          body.expectedRevision,
          body.validTo,
          actor(res),
          requestIdOf(res),
        ),
      );
    });
  }

  router.get('/settings/bank-accounts', manage, async (_req, res) => {
    send(res, z.array(BankAccount), await repo.bankAccounts());
  });
  router.post('/settings/bank-accounts', manage, recent, async (req, res) => {
    const body = parseRequest(BankAccountInput, 'body', req.body);
    send(res, BankAccount, await repo.createBankAccount(body, actor(res), requestIdOf(res)), 201);
  });
  router.patch('/settings/bank-accounts/:id', manage, recent, async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const body = parseRequest(BankAccountUpdate, 'body', req.body);
    send(
      res,
      BankAccount,
      await repo.setBankAccountActive(
        id,
        body.active,
        body.expectedRevision,
        actor(res),
        requestIdOf(res),
      ),
    );
  });

  router.get('/settings/sequences', manage, async (_req, res) => {
    send(res, z.array(Sequence), await repo.sequences());
  });
  router.post('/settings/sequences', manage, recent, async (req, res) => {
    const body = parseRequest(SequenceInput, 'body', req.body);
    send(res, Sequence, await repo.createSequence(body, actor(res), requestIdOf(res)), 201);
  });
  router.patch('/settings/sequences/:id', manage, recent, async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const body = parseRequest(SequenceUpdate, 'body', req.body);
    send(res, Sequence, await repo.updateSequence(id, body, actor(res), requestIdOf(res)));
  });
}
