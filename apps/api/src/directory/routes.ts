import type { Logger } from '@billing/shared';
import {
  ArchiveInput,
  ClientAddressInput,
  ClientContactInput,
  ClientCreated,
  ClientDetail,
  ClientInput,
  ClientSummary,
  ClientUpdate,
  DirectoryQuery,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  RevisionOnly,
  Service,
  ServiceCategory,
  ServiceCategoryInput,
  ServiceCategoryUpdate,
  ServiceInput,
  ServiceUpdate,
  dataEnvelope,
  listEnvelope,
} from '@billing/validation';
import type { Response, Router } from 'express';
import { z } from 'zod';
import { ApiError } from '../http/api-error.js';
import { principalOf, requirePermission } from '../http/auth.js';
import { decodeCursor, encodeCursor } from '../http/cursor.js';
import { sendContract } from '../http/respond.js';
import { parseRequest } from '../http/validate.js';
import type { DirectoryRepository, Status } from './repository.js';

const ClientParams = z.strictObject({ clientId: z.uuid() });
const ContactParams = z.strictObject({ clientId: z.uuid(), contactId: z.uuid() });
const AddressParams = z.strictObject({ clientId: z.uuid(), addressId: z.uuid() });
const IdParams = z.strictObject({ id: z.uuid() });
const requestIdOf = (res: Response) => String(res.locals.requestId);

/** Client and service directory API (IMP-09; SR-03; AT-03/22). */
export function registerDirectoryRoutes(
  router: Router,
  deps: { repo: DirectoryRepository; logger: Logger; cursorSecret: string },
): void {
  const { repo, logger, cursorSecret } = deps;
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

  function page(query: unknown) {
    const q = parseRequest(DirectoryQuery, 'query', query);
    const limit = q.limit === undefined ? PAGE_LIMIT_DEFAULT : Number(q.limit);
    if (limit < 1 || limit > PAGE_LIMIT_MAX) {
      throw new ApiError('VALIDATION_FAILED', {
        fields: [
          {
            path: 'query.limit',
            code: 'too_big',
            message: `Must be between 1 and ${String(PAGE_LIMIT_MAX)}`,
          },
        ],
      });
    }
    const status: Status = q.status ?? 'active';
    const filters = { search: q.search ?? '', status, categoryId: q.categoryId ?? '' };
    let after: [string, string] | undefined;
    if (q.cursor !== undefined) {
      const [name, id] = decodeCursor(q.cursor, filters, cursorSecret).after;
      if (typeof name !== 'string' || typeof id !== 'string')
        throw new ApiError('VALIDATION_FAILED');
      after = [name, id];
    }
    return { q, limit, status, filters, after };
  }
  const nextCursor = (next: [string, string] | null, filters: Record<string, unknown>) =>
    next === null ? null : encodeCursor({ after: next }, filters, cursorSecret);

  // ---- Clients (read: everyone; manage: Admin/Finance/Staff) ------------------------
  router.get('/clients', requirePermission('client.read'), async (req, res) => {
    const p = page(req.query);
    const result = await repo.listClients({
      search: p.q.search,
      status: p.status,
      limit: p.limit,
      after: p.after,
    });
    sendContract(res, logger, listEnvelope(ClientSummary), {
      data: result.rows,
      nextCursor: nextCursor(result.next, p.filters),
      requestId: requestIdOf(res),
    });
  });
  router.get('/clients/:clientId', requirePermission('client.read'), async (req, res) => {
    const { clientId } = parseRequest(ClientParams, 'params', req.params);
    send(res, ClientDetail, await repo.detail(clientId));
  });
  router.post('/clients', requirePermission('client.manage'), async (req, res) => {
    const body = parseRequest(ClientInput, 'body', req.body);
    send(res, ClientCreated, await repo.createClient(body, actor(res), requestIdOf(res)), 201);
  });
  router.put('/clients/:clientId', requirePermission('client.manage'), async (req, res) => {
    const { clientId } = parseRequest(ClientParams, 'params', req.params);
    const body = parseRequest(ClientUpdate, 'body', req.body);
    send(res, ClientDetail, await repo.updateClient(clientId, body, actor(res), requestIdOf(res)));
  });
  router.post(
    '/clients/:clientId/archive',
    requirePermission('client.manage'),
    async (req, res) => {
      const { clientId } = parseRequest(ClientParams, 'params', req.params);
      const body = parseRequest(ArchiveInput, 'body', req.body);
      send(
        res,
        ClientDetail,
        await repo.setClientArchived(
          clientId,
          true,
          body.reason,
          body.expectedRevision,
          actor(res),
          requestIdOf(res),
        ),
      );
    },
  );
  router.post(
    '/clients/:clientId/unarchive',
    requirePermission('client.manage'),
    async (req, res) => {
      const { clientId } = parseRequest(ClientParams, 'params', req.params);
      const body = parseRequest(RevisionOnly, 'body', req.body);
      send(
        res,
        ClientDetail,
        await repo.setClientArchived(
          clientId,
          false,
          undefined,
          body.expectedRevision,
          actor(res),
          requestIdOf(res),
        ),
      );
    },
  );

  router.post(
    '/clients/:clientId/contacts',
    requirePermission('client.manage'),
    async (req, res) => {
      const { clientId } = parseRequest(ClientParams, 'params', req.params);
      const body = parseRequest(ClientContactInput, 'body', req.body);
      send(
        res,
        ClientDetail,
        await repo.saveContact(clientId, null, body, actor(res), requestIdOf(res)),
        201,
      );
    },
  );
  router.put(
    '/clients/:clientId/contacts/:contactId',
    requirePermission('client.manage'),
    async (req, res) => {
      const { clientId, contactId } = parseRequest(ContactParams, 'params', req.params);
      const body = parseRequest(ClientContactInput, 'body', req.body);
      send(
        res,
        ClientDetail,
        await repo.saveContact(clientId, contactId, body, actor(res), requestIdOf(res)),
      );
    },
  );
  router.post(
    '/clients/:clientId/contacts/:contactId/archive',
    requirePermission('client.manage'),
    async (req, res) => {
      const { clientId, contactId } = parseRequest(ContactParams, 'params', req.params);
      const body = parseRequest(RevisionOnly, 'body', req.body);
      send(
        res,
        ClientDetail,
        await repo.archiveChild(
          'contact',
          clientId,
          contactId,
          body.expectedRevision,
          actor(res),
          requestIdOf(res),
        ),
      );
    },
  );
  router.post(
    '/clients/:clientId/addresses',
    requirePermission('client.manage'),
    async (req, res) => {
      const { clientId } = parseRequest(ClientParams, 'params', req.params);
      const body = parseRequest(ClientAddressInput, 'body', req.body);
      send(
        res,
        ClientDetail,
        await repo.saveAddress(clientId, null, body, actor(res), requestIdOf(res)),
        201,
      );
    },
  );
  router.put(
    '/clients/:clientId/addresses/:addressId',
    requirePermission('client.manage'),
    async (req, res) => {
      const { clientId, addressId } = parseRequest(AddressParams, 'params', req.params);
      const body = parseRequest(ClientAddressInput, 'body', req.body);
      send(
        res,
        ClientDetail,
        await repo.saveAddress(clientId, addressId, body, actor(res), requestIdOf(res)),
      );
    },
  );
  router.post(
    '/clients/:clientId/addresses/:addressId/archive',
    requirePermission('client.manage'),
    async (req, res) => {
      const { clientId, addressId } = parseRequest(AddressParams, 'params', req.params);
      const body = parseRequest(RevisionOnly, 'body', req.body);
      send(
        res,
        ClientDetail,
        await repo.archiveChild(
          'address',
          clientId,
          addressId,
          body.expectedRevision,
          actor(res),
          requestIdOf(res),
        ),
      );
    },
  );

  // ---- Services and categories -----------------------------------------------------
  router.get('/services', requirePermission('service.read'), async (req, res) => {
    const p = page(req.query);
    const result = await repo.listServices({
      search: p.q.search,
      status: p.status,
      categoryId: p.q.categoryId,
      limit: p.limit,
      after: p.after,
    });
    sendContract(res, logger, listEnvelope(Service), {
      data: result.rows,
      nextCursor: nextCursor(result.next, p.filters),
      requestId: requestIdOf(res),
    });
  });
  router.get('/services/:id', requirePermission('service.read'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    send(res, Service, await repo.service(id));
  });
  router.post('/services', requirePermission('service.manage'), async (req, res) => {
    const body = parseRequest(ServiceInput, 'body', req.body);
    send(res, Service, await repo.saveService(null, body, actor(res), requestIdOf(res)), 201);
  });
  router.put('/services/:id', requirePermission('service.manage'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const body = parseRequest(ServiceUpdate, 'body', req.body);
    send(res, Service, await repo.saveService(id, body, actor(res), requestIdOf(res)));
  });
  for (const [path, archived] of [
    ['archive', true],
    ['unarchive', false],
  ] as const) {
    router.post(`/services/:id/${path}`, requirePermission('service.manage'), async (req, res) => {
      const { id } = parseRequest(IdParams, 'params', req.params);
      const body = parseRequest(RevisionOnly, 'body', req.body);
      send(
        res,
        Service,
        await repo.setServiceArchived(
          id,
          archived,
          body.expectedRevision,
          actor(res),
          requestIdOf(res),
        ),
      );
    });
  }
  router.get('/service-categories', requirePermission('service.read'), async (req, res) => {
    const includeArchived = req.query.includeArchived === 'true';
    send(res, z.array(ServiceCategory), await repo.categories(includeArchived));
  });
  router.post('/service-categories', requirePermission('service.manage'), async (req, res) => {
    const body = parseRequest(ServiceCategoryInput, 'body', req.body);
    send(
      res,
      ServiceCategory,
      await repo.saveCategory(null, body.name, undefined, actor(res), requestIdOf(res)),
      201,
    );
  });
  router.put('/service-categories/:id', requirePermission('service.manage'), async (req, res) => {
    const { id } = parseRequest(IdParams, 'params', req.params);
    const body = parseRequest(ServiceCategoryUpdate, 'body', req.body);
    send(
      res,
      ServiceCategory,
      await repo.saveCategory(id, body.name, body.archived, actor(res), requestIdOf(res)),
    );
  });
}
