import { z } from 'zod';
import { ERROR_CATALOG, type ErrorCode } from './errors.js';
import { PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX } from './envelopes.js';
import { contracts } from './registry.js';
// Side-effect import: registers HealthPayload so every entry point documents it.
import './health.js';
import './identity.js';
import './settings.js';
import './directory.js';
import './invoices.js';
import './payments.js';
import './credits.js';
import './quotes.js';
import './recurring.js';
import './reports.js';

export const API_VERSION = 'v1';
export const API_BASE_PATH = '/api/v1';

type JsonObject = Record<string, unknown>;

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const responseRef = (name: string) => ({ $ref: `#/components/responses/${name}` });

/** Error responses shared by every operation, keyed by HTTP status. */
const ERROR_RESPONSES: Record<string, { name: string; codes: ErrorCode[] }> = {
  '400': { name: 'MalformedRequest', codes: ['MALFORMED_REQUEST'] },
  '401': { name: 'AuthRequired', codes: ['AUTH_REQUIRED'] },
  '403': { name: 'Forbidden', codes: ['FORBIDDEN', 'MFA_REQUIRED', 'REAUTHENTICATION_REQUIRED'] },
  '404': { name: 'NotFound', codes: ['NOT_FOUND'] },
  '409': {
    name: 'Conflict',
    codes: [
      'REVISION_CONFLICT',
      'ALLOCATION_CONFLICT',
      'IDEMPOTENCY_MISMATCH',
      'LAST_ADMIN_PROTECTED',
      'INVITATION_UNAVAILABLE',
    ],
  },
  '422': { name: 'ValidationFailed', codes: ['VALIDATION_FAILED'] },
  '429': { name: 'RateLimited', codes: ['RATE_LIMITED'] },
  '500': { name: 'InternalError', codes: ['INTERNAL_ERROR'] },
  '503': { name: 'Unavailable', codes: ['UNAVAILABLE'] },
};

function errorResponse(codes: ErrorCode[], retryAfter: boolean): JsonObject {
  return {
    description: codes.map((c) => `${c}: ${ERROR_CATALOG[c].message}`).join(' '),
    headers: {
      'X-Request-Id': { $ref: '#/components/headers/RequestId' },
      ...(retryAfter ? { 'Retry-After': { $ref: '#/components/headers/RetryAfter' } } : {}),
    },
    content: { 'application/json': { schema: ref('ErrorEnvelope') } },
  };
}

/** The standard error responses for an operation: `{ "400": {$ref}, … }`. */
export function standardErrors(...statuses: string[]): JsonObject {
  return Object.fromEntries(
    statuses.map((s) => {
      const entry = ERROR_RESPONSES[s];
      if (entry === undefined) throw new Error(`no standard error response for ${s}`);
      return [s, responseRef(entry.name)];
    }),
  );
}

function dataResponse(description: string, schema: JsonObject): JsonObject {
  return {
    description,
    headers: { 'X-Request-Id': { $ref: '#/components/headers/RequestId' } },
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['data', 'requestId'],
          additionalProperties: false,
          properties: { data: schema, requestId: { type: 'string', format: 'uuid' } },
        },
      },
    },
  };
}

const jsonBody = (name: string): JsonObject => ({
  required: true,
  content: { 'application/json': { schema: ref(name) } },
});

const pathId = (name: string): JsonObject => ({
  name,
  in: 'path',
  required: true,
  schema: { type: 'string', format: 'uuid' },
});

/** Identity, team and audit paths (IMP-06; SR-01, SR-10; D03). */
function identityPaths(): JsonObject {
  const teamErrors = standardErrors('400', '401', '403', '404', '409', '422', '503');
  const memberAction = (summary: string, body?: string): JsonObject => ({
    post: {
      tags: ['Team'],
      summary,
      description:
        'Requires team.manage and a sign-in within the last 60 minutes (D03 #9). Audited.',
      parameters: [pathId('userId')],
      ...(body === undefined ? {} : { requestBody: jsonBody(body) }),
      responses: { '200': dataResponse('Updated member.', ref('TeamMember')), ...teamErrors },
    },
  });
  return {
    '/me': {
      get: {
        tags: ['Identity'],
        summary: 'The signed-in user, role, permissions and MFA state',
        description: 'Allowed before MFA so the client can learn that MFA is required.',
        responses: {
          '200': dataResponse('Current user.', ref('Me')),
          ...standardErrors('401', '503'),
        },
      },
    },
    '/invitations/accept': {
      post: {
        tags: ['Identity'],
        summary: 'Accept the pending invitation for the signed-in identity',
        description: 'Single use; the token email must match the invitation (SR-01.1).',
        requestBody: jsonBody('AcceptInvitationInput'),
        responses: {
          '200': dataResponse('Provisioned user.', ref('Me')),
          ...standardErrors('400', '401', '409', '422', '503'),
        },
      },
    },
    '/team': {
      get: {
        tags: ['Team'],
        summary: 'Members and invitations',
        responses: {
          '200': dataResponse('Team.', ref('Team')),
          ...standardErrors('401', '403', '503'),
        },
      },
    },
    '/team/invitations': {
      post: {
        tags: ['Team'],
        summary: 'Invite a person by email with a role (admins only; 72-hour, single use)',
        requestBody: jsonBody('InviteInput'),
        responses: { '201': dataResponse('Invitation created.', ref('Invitation')), ...teamErrors },
      },
    },
    '/team/invitations/{invitationId}/resend': {
      post: {
        tags: ['Team'],
        summary: 'Send a pending invitation email again (renews the 72-hour expiry)',
        parameters: [pathId('invitationId')],
        responses: { '200': dataResponse('Invitation.', ref('Invitation')), ...teamErrors },
      },
    },
    '/team/invitations/{invitationId}/revoke': {
      post: {
        tags: ['Team'],
        summary: 'Revoke a pending invitation',
        parameters: [pathId('invitationId')],
        responses: { '200': dataResponse('Invitation.', ref('Invitation')), ...teamErrors },
      },
    },
    '/team/members/{userId}/role': {
      patch: {
        tags: ['Team'],
        summary: 'Change a member’s role (last administrator protected)',
        parameters: [pathId('userId')],
        requestBody: jsonBody('RoleUpdate'),
        responses: { '200': dataResponse('Updated member.', ref('TeamMember')), ...teamErrors },
      },
    },
    '/team/members/{userId}/deactivate': memberAction(
      'Deactivate a member; access ends immediately',
      'DeactivateInput',
    ),
    '/team/members/{userId}/reactivate': memberAction('Reactivate a member'),
    '/team/members/{userId}/mfa-reset': memberAction(
      'Remove a member’s MFA factors (another admin only)',
    ),
    '/audit-logs': {
      get: {
        tags: ['Audit'],
        summary: 'Activity (audit) log, newest first; admins only (D03 #8)',
        parameters: [
          { $ref: '#/components/parameters/Limit' },
          { $ref: '#/components/parameters/Cursor' },
          { name: 'action', in: 'query', required: false, schema: { type: 'string' } },
          {
            name: 'outcome',
            in: 'query',
            required: false,
            schema: { type: 'string', enum: ['SUCCESS', 'DENIED', 'FAILED'] },
          },
          {
            name: 'from',
            in: 'query',
            required: false,
            schema: { type: 'string', format: 'date' },
          },
          { name: 'to', in: 'query', required: false, schema: { type: 'string', format: 'date' } },
        ],
        responses: {
          '200': {
            description: 'A page of events.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['data', 'nextCursor', 'requestId'],
                  additionalProperties: false,
                  properties: {
                    data: { type: 'array', items: ref('AuditEvent') },
                    nextCursor: { type: ['string', 'null'] },
                    requestId: { type: 'string', format: 'uuid' },
                  },
                },
              },
            },
          },
          ...standardErrors('401', '403', '422', '503'),
        },
      },
    },
  };
}

/** Company settings, tax registrations, bank accounts and numbering (IMP-08; SR-02; D03). */
function settingsPaths(): JsonObject {
  const errors = standardErrors('400', '401', '403', '404', '409', '422', '503');
  const readErrors = standardErrors('401', '403', '503');
  const manage =
    'Requires settings.manage (administrators); changes also need a sign-in within the last 60 minutes. Audited.';
  const list = (summary: string, schema: string, description = manage): JsonObject => ({
    get: {
      tags: ['Settings'],
      summary,
      description,
      responses: {
        '200': dataResponse(`${schema} list.`, { type: 'array', items: ref(schema) }),
        ...readErrors,
      },
    },
  });
  const create = (summary: string, body: string, schema: string): JsonObject => ({
    post: {
      tags: ['Settings'],
      summary,
      description: manage,
      requestBody: jsonBody(body),
      responses: { '201': dataResponse('Created.', ref(schema)), ...errors },
    },
  });
  const update = (summary: string, param: string, body: string, schema: string): JsonObject => ({
    patch: {
      tags: ['Settings'],
      summary,
      description: manage,
      parameters: [
        param === 'code'
          ? {
              name: 'code',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^[A-Z]{3}$' },
            }
          : pathId(param),
      ],
      requestBody: jsonBody(body),
      responses: { '200': dataResponse('Updated.', ref(schema)), ...errors },
    },
  });
  const transition = (summary: string): JsonObject => ({
    post: {
      tags: ['Settings'],
      summary,
      description: manage,
      parameters: [pathId('id')],
      requestBody: jsonBody('RegistrationAction'),
      responses: { '200': dataResponse('Registration.', ref('TaxRegistration')), ...errors },
    },
  });
  return {
    '/currencies': list(
      'Enabled currencies (for pickers)',
      'Currency',
      'Any signed-in user. Disabled currencies are excluded.',
    ),
    '/settings/readiness': {
      get: {
        tags: ['Settings'],
        summary: 'Whether invoices can be issued, and what blocks it',
        description: 'Requires settings.manage or invoice.issue.',
        responses: { '200': dataResponse('Readiness.', ref('Readiness')), ...readErrors },
      },
    },
    '/settings/company': {
      get: {
        tags: ['Settings'],
        summary: 'Current published company version, pending draft and base currency',
        description: manage,
        responses: {
          '200': dataResponse('Company settings.', ref('CompanySettings')),
          ...readErrors,
        },
      },
      patch: {
        tags: ['Settings'],
        summary: 'Change company-wide options (base currency)',
        description: manage,
        requestBody: jsonBody('CompanySettingsUpdate'),
        responses: { '200': dataResponse('Company settings.', ref('CompanySettings')), ...errors },
      },
    },
    '/settings/company/draft': {
      put: {
        tags: ['Settings'],
        summary: 'Create or replace the draft company version',
        description: manage,
        requestBody: jsonBody('CompanyVersionInput'),
        responses: { '200': dataResponse('Company settings.', ref('CompanySettings')), ...errors },
      },
    },
    '/settings/company/draft/publish': {
      post: {
        tags: ['Settings'],
        summary: 'Publish the draft; published versions are immutable (SR-02.1)',
        description: `${manage} Affects only documents issued afterwards.`,
        responses: { '200': dataResponse('Company settings.', ref('CompanySettings')), ...errors },
      },
    },
    '/settings/currencies': list('All currencies with their enabled state', 'Currency'),
    '/settings/currencies/{code}': update(
      'Enable or disable a currency (not the base currency)',
      'code',
      'CurrencyUpdate',
      'Currency',
    ),
    '/settings/registrations': {
      ...list('Tax registrations', 'TaxRegistration'),
      ...create(
        'Add a draft tax registration (GSTIN checksum validated)',
        'TaxRegistrationInput',
        'TaxRegistration',
      ),
    },
    '/settings/registrations/{id}/approve': transition('Approve a draft registration'),
    '/settings/registrations/{id}/retire': transition(
      'Retire an approved registration (validTo required)',
    ),
    '/settings/bank-accounts': {
      ...list('Bank accounts (account number masked; never returned)', 'BankAccount'),
      ...create(
        'Add a bank account (account number encrypted at rest)',
        'BankAccountInput',
        'BankAccount',
      ),
    },
    '/settings/bank-accounts/{id}': update(
      'Activate or deactivate a bank account',
      'id',
      'BankAccountUpdate',
      'BankAccount',
    ),
    '/settings/sequences': {
      ...list('Document numbering sequences', 'Sequence'),
      ...create(
        'Add a numbering sequence (GST: at most 16 characters, A–Z 0–9 / -)',
        'SequenceInput',
        'Sequence',
      ),
    },
    '/settings/sequences/{id}': update(
      'Change a sequence; numbers can only move forward',
      'id',
      'SequenceUpdate',
      'Sequence',
    ),
  };
}

/** Client and service directory (IMP-09; SR-03; AT-03/22). No delete operations exist. */
function directoryPaths(): JsonObject {
  const errors = standardErrors('400', '401', '403', '404', '409', '422', '503');
  const readErrors = standardErrors('401', '403', '404', '503');
  const op = (
    tag: string,
    summary: string,
    permission: string,
    params: string[],
    body: string | undefined,
    status: '200' | '201',
    schema: string,
  ): JsonObject => ({
    tags: [tag],
    summary,
    description: `Requires ${permission}. Audited. Archived records stay readable but cannot be selected for new documents.`,
    parameters: params.map(pathId),
    ...(body === undefined ? {} : { requestBody: jsonBody(body) }),
    responses: { [status]: dataResponse('Result.', ref(schema)), ...errors },
  });
  const listParams = [
    { $ref: '#/components/parameters/Limit' },
    { $ref: '#/components/parameters/Cursor' },
    { name: 'search', in: 'query', required: false, schema: { type: 'string', maxLength: 100 } },
    {
      name: 'status',
      in: 'query',
      required: false,
      schema: { type: 'string', enum: ['active', 'archived', 'all'], default: 'active' },
    },
  ];
  const page = (schema: string): JsonObject => ({
    description: 'A page of results.',
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['data', 'nextCursor', 'requestId'],
          additionalProperties: false,
          properties: {
            data: { type: 'array', items: ref(schema) },
            nextCursor: { type: ['string', 'null'] },
            requestId: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
  });
  const C = 'client.manage';
  const S = 'service.manage';
  return {
    '/clients': {
      get: {
        tags: ['Clients'],
        summary: 'Search clients by name, email or tax ID (active by default)',
        description: 'Requires client.read.',
        parameters: listParams,
        responses: { '200': page('ClientSummary'), ...standardErrors('401', '403', '422', '503') },
      },
      post: op(
        'Clients',
        'Create a client (possible duplicates are returned as a warning)',
        C,
        [],
        'ClientInput',
        '201',
        'ClientCreated',
      ),
    },
    '/clients/{clientId}': {
      get: {
        tags: ['Clients'],
        summary: 'Client with contacts and addresses',
        description: 'Requires client.read.',
        parameters: [pathId('clientId')],
        responses: { '200': dataResponse('Client.', ref('ClientDetail')), ...readErrors },
      },
      put: op('Clients', 'Update a client', C, ['clientId'], 'ClientUpdate', '200', 'ClientDetail'),
    },
    '/clients/{clientId}/archive': {
      post: op(
        'Clients',
        'Archive a client (reason required)',
        C,
        ['clientId'],
        'ArchiveInput',
        '200',
        'ClientDetail',
      ),
    },
    '/clients/{clientId}/unarchive': {
      post: op(
        'Clients',
        'Restore an archived client',
        C,
        ['clientId'],
        'RevisionOnly',
        '200',
        'ClientDetail',
      ),
    },
    '/clients/{clientId}/contacts': {
      post: op(
        'Clients',
        'Add a contact (one primary per client)',
        C,
        ['clientId'],
        'ClientContactInput',
        '201',
        'ClientDetail',
      ),
    },
    '/clients/{clientId}/contacts/{contactId}': {
      put: op(
        'Clients',
        'Update a contact',
        C,
        ['clientId', 'contactId'],
        'ClientContactInput',
        '200',
        'ClientDetail',
      ),
    },
    '/clients/{clientId}/contacts/{contactId}/archive': {
      post: op(
        'Clients',
        'Archive a contact',
        C,
        ['clientId', 'contactId'],
        'RevisionOnly',
        '200',
        'ClientDetail',
      ),
    },
    '/clients/{clientId}/addresses': {
      post: op(
        'Clients',
        'Add an address (one default per kind)',
        C,
        ['clientId'],
        'ClientAddressInput',
        '201',
        'ClientDetail',
      ),
    },
    '/clients/{clientId}/addresses/{addressId}': {
      put: op(
        'Clients',
        'Update an address',
        C,
        ['clientId', 'addressId'],
        'ClientAddressInput',
        '200',
        'ClientDetail',
      ),
    },
    '/clients/{clientId}/addresses/{addressId}/archive': {
      post: op(
        'Clients',
        'Archive an address',
        C,
        ['clientId', 'addressId'],
        'RevisionOnly',
        '200',
        'ClientDetail',
      ),
    },
    '/services': {
      get: {
        tags: ['Services'],
        summary: 'Search services (active by default)',
        description: 'Requires service.read.',
        parameters: [
          ...listParams,
          {
            name: 'categoryId',
            in: 'query',
            required: false,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: { '200': page('Service'), ...standardErrors('401', '403', '422', '503') },
      },
      post: op(
        'Services',
        'Create a service (price as a decimal string)',
        S,
        [],
        'ServiceInput',
        '201',
        'Service',
      ),
    },
    '/services/{id}': {
      get: {
        tags: ['Services'],
        summary: 'A service',
        description: 'Requires service.read.',
        parameters: [pathId('id')],
        responses: { '200': dataResponse('Service.', ref('Service')), ...readErrors },
      },
      put: op('Services', 'Update a service', S, ['id'], 'ServiceUpdate', '200', 'Service'),
    },
    '/services/{id}/archive': {
      post: op('Services', 'Archive a service', S, ['id'], 'RevisionOnly', '200', 'Service'),
    },
    '/services/{id}/unarchive': {
      post: op(
        'Services',
        'Restore an archived service',
        S,
        ['id'],
        'RevisionOnly',
        '200',
        'Service',
      ),
    },
    '/service-categories': {
      get: {
        tags: ['Services'],
        summary: 'Service categories',
        description: 'Requires service.read.',
        responses: {
          '200': dataResponse('Categories.', { type: 'array', items: ref('ServiceCategory') }),
          ...standardErrors('401', '403', '503'),
        },
      },
      post: op(
        'Services',
        'Create a category (names unique, case-insensitive)',
        S,
        [],
        'ServiceCategoryInput',
        '201',
        'ServiceCategory',
      ),
    },
    '/service-categories/{id}': {
      put: op(
        'Services',
        'Rename or archive a category',
        S,
        ['id'],
        'ServiceCategoryUpdate',
        '200',
        'ServiceCategory',
      ),
    },
  };
}

/** Lifecycle commands (IMP-17; SR-06; AT-09/10). Each returns the invoice as it now is. */
function lifecyclePaths(
  errors: JsonObject,
  draft: (d: string, s?: string) => JsonObject,
): JsonObject {
  const cmd = (summary: string, permission: string, body: string, key = false): JsonObject => ({
    post: {
      tags: ['Invoices'],
      summary,
      description: `Requires ${permission}.${key ? ' Needs an Idempotency-Key: a retry returns the original result.' : ''} Audited.`,
      parameters: [
        pathId('id'),
        ...(key ? [{ $ref: '#/components/parameters/IdempotencyKey' }] : []),
      ],
      requestBody: jsonBody(body),
      responses: draft('The invoice.'),
    },
  });
  return {
    '/invoices/{id}/submit': cmd(
      'Submit a complete draft for approval (DRAFT → PENDING_APPROVAL)',
      'invoice.submit',
      'InvoiceAction',
    ),
    '/invoices/{id}/return': cmd(
      'Return to draft with a reason',
      'invoice.approve',
      'InvoiceReasonAction',
    ),
    '/invoices/{id}/approve': cmd(
      'Approve the exact submitted revision (never your own: maker-checker)',
      'invoice.approve',
      'InvoiceAction',
    ),
    '/invoices/{id}/reopen': cmd(
      'Revoke an approval to edit again (new revision)',
      'invoice.approve',
      'InvoiceReasonAction',
    ),
    '/invoices/{id}/issue': cmd(
      'Issue: reserve the official number, freeze the snapshot, queue the PDF or IRP registration',
      'invoice.issue',
      'InvoiceAction',
      true,
    ),
    '/invoices/{id}/cancel': cmd(
      'Cancel an issued invoice within the approved window (number becomes void)',
      'invoice.issue',
      'InvoiceReasonAction',
      true,
    ),
  };
}

/** Invoice drafts (IMP-14; SR-04; AT-03/04/18). Submit/approve/issue arrive with IMP-17. */
function invoicePaths(): JsonObject {
  const errors = standardErrors('400', '401', '403', '404', '409', '422', '503');
  const draft = (description: string, status = '200'): JsonObject => ({
    [status]: dataResponse(description, ref('InvoiceDraft')),
    ...errors,
  });
  return {
    '/invoices': {
      get: {
        tags: ['Invoices'],
        summary: 'Invoices, newest first',
        description: 'Requires invoice.read (all roles; D03 #3).',
        parameters: [
          { $ref: '#/components/parameters/Limit' },
          { $ref: '#/components/parameters/Cursor' },
          { name: 'state', in: 'query', required: false, schema: { type: 'string' } },
          {
            name: 'clientId',
            in: 'query',
            required: false,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'A page of invoices.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['data', 'nextCursor', 'requestId'],
                  additionalProperties: false,
                  properties: {
                    data: { type: 'array', items: ref('InvoiceSummary') },
                    nextCursor: { type: ['string', 'null'] },
                    requestId: { type: 'string', format: 'uuid' },
                  },
                },
              },
            },
          },
          ...standardErrors('401', '403', '422', '503'),
        },
      },
      post: {
        tags: ['Invoices'],
        summary: 'Create a draft (client and service defaults copied; incomplete allowed)',
        description:
          'Requires invoice.create and an Idempotency-Key header (a retry returns the same draft; a different body with the same key is 409). Audited.',
        parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
        requestBody: jsonBody('InvoiceDraftInput'),
        responses: draft('Created draft with server totals and open issues.', '201'),
      },
    },
    '/invoices/preview': {
      post: {
        tags: ['Invoices'],
        summary: 'Authoritative calculation of unsaved content (nothing stored)',
        description: 'Requires invoice.create.',
        requestBody: jsonBody('InvoiceDraftInput'),
        responses: { '200': dataResponse('Calculation.', ref('InvoicePreview')), ...errors },
      },
    },
    '/invoices/{id}': {
      get: {
        tags: ['Invoices'],
        summary: 'A draft or invoice with lines, server totals and open issues',
        description: 'Requires invoice.read.',
        parameters: [pathId('id')],
        responses: draft('Invoice.'),
      },
      put: {
        tags: ['Invoices'],
        summary: 'Save (autosave) the whole draft; stale revision is 409',
        description: 'Requires invoice.create. Only DRAFT invoices can be edited.',
        parameters: [pathId('id')],
        requestBody: jsonBody('InvoiceDraftUpdate'),
        responses: draft('Saved draft.'),
      },
    },
    ...lifecyclePaths(errors, draft),
    '/invoices/{id}/documents': {
      get: {
        tags: ['Documents'],
        summary: 'PDF generations of an invoice and their state',
        description: 'Requires invoice.read. PDF state never changes the invoice lifecycle.',
        parameters: [pathId('id')],
        responses: {
          '200': dataResponse('Documents.', { type: 'array', items: ref('InvoiceDocument') }),
          ...errors,
        },
      },
    },
    '/invoices/{id}/documents/regenerate': {
      post: {
        tags: ['Documents'],
        summary: 'Render a failed PDF again as a new generation (same snapshot and number)',
        description: 'Requires invoice.issue. Only after the latest generation FAILED. Audited.',
        parameters: [pathId('id')],
        responses: {
          '202': dataResponse('Queued.', {
            type: 'object',
            required: ['generation'],
            properties: { generation: { type: 'integer' } },
          }),
          ...errors,
        },
      },
    },
    '/documents/{id}/link': {
      post: {
        tags: ['Documents'],
        summary: 'A download link for a ready PDF, signed for 5 minutes',
        description: 'Requires invoice.read. Audited.',
        parameters: [pathId('id')],
        responses: { '200': dataResponse('Link.', ref('DownloadLink')), ...errors },
      },
    },
    '/files/{token}': {
      get: {
        tags: ['Documents'],
        summary: 'Download through a signed link',
        description:
          'No bearer token: the signed, expiring link is the authorization. Expired or invalid links are 404.',
        security: [],
        parameters: [{ name: 'token', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': {
            description: 'The PDF.',
            content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
          },
          ...standardErrors('404'),
        },
      },
    },
    '/jobs': {
      get: {
        tags: ['Jobs'],
        summary: 'Background jobs (latest 100), optionally by status',
        description: 'Requires invoice.issue.',
        parameters: [
          {
            name: 'status',
            in: 'query',
            required: false,
            schema: {
              type: 'string',
              enum: ['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'REVIEW'],
            },
          },
        ],
        responses: {
          '200': dataResponse('Jobs.', { type: 'array', items: ref('Job') }),
          ...standardErrors('401', '403', '422', '503'),
        },
      },
    },
    '/jobs/{id}': {
      get: {
        tags: ['Jobs'],
        summary: 'One job',
        description: 'Requires invoice.issue.',
        parameters: [pathId('id')],
        responses: { '200': dataResponse('Job.', ref('Job')), ...errors },
      },
    },
    '/jobs/{id}/retry': {
      post: {
        tags: ['Jobs'],
        summary: 'Requeue a job held for review (after checking the outside world)',
        description: 'Requires invoice.issue. Audited.',
        parameters: [pathId('id')],
        responses: { '200': dataResponse('Job.', ref('Job')), ...errors },
      },
    },
    '/invoices/{id}/validate': {
      post: {
        tags: ['Invoices'],
        summary: 'Submit validation: 422 with every problem and its path, or ready',
        description: 'Requires invoice.submit. Changes nothing.',
        parameters: [pathId('id')],
        responses: { '200': dataResponse('Ready to submit.', ref('SubmitCheck')), ...errors },
      },
    },
  };
}

/**
 * OpenAPI 3.1 document for API v1 (IMP-03 skeleton). Business paths are added by the
 * tasks that implement them; component schemas come from the Zod registry, so the
 * contract and the runtime validation can never drift apart.
 */
export function buildOpenApiDocument(options: { version?: string } = {}): JsonObject {
  const { schemas } = z.toJSONSchema(contracts, {
    uri: (id) => `#/components/schemas/${id}`,
    // Input side: what clients send (ListQuery transforms strings to numbers internally).
    io: 'input',
  });
  const components: JsonObject = {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Supabase access token, verified server-side (TR-12; IMP-06).',
      },
    },
    // Sorted by name so the document is byte-identical regardless of module load order.
    schemas: Object.fromEntries(
      Object.entries(schemas)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([id, schema]) => {
          const copy: JsonObject = { ...(schema as JsonObject) };
          delete copy.$schema;
          delete copy.$id;
          delete copy.id;
          return [id, copy];
        }),
    ),
    headers: {
      RequestId: {
        description: 'Request ID (UUID) for support and log correlation.',
        schema: { type: 'string', format: 'uuid' },
      },
      RetryAfter: {
        description: 'Seconds to wait before retrying.',
        schema: { type: 'integer', minimum: 0 },
      },
    },
    parameters: {
      Limit: {
        name: 'limit',
        in: 'query',
        required: false,
        description: `Page size (default ${String(PAGE_LIMIT_DEFAULT)}, maximum ${String(PAGE_LIMIT_MAX)}).`,
        schema: {
          type: 'integer',
          minimum: 1,
          maximum: PAGE_LIMIT_MAX,
          default: PAGE_LIMIT_DEFAULT,
        },
      },
      Cursor: {
        name: 'cursor',
        in: 'query',
        required: false,
        description:
          'Opaque cursor from a previous page’s `nextCursor`, bound to the same filters.',
        schema: { type: 'string', maxLength: 512 },
      },
      IdempotencyKey: {
        name: 'Idempotency-Key',
        in: 'header',
        required: true,
        description:
          'Opaque UUID; required for financial mutations. Same key + different payload → 409.',
        schema: { type: 'string', format: 'uuid' },
      },
      RequestIdHeader: {
        name: 'X-Request-Id',
        in: 'header',
        required: false,
        description: 'Optional client UUID; echoed when valid, otherwise replaced.',
        schema: { type: 'string', format: 'uuid' },
      },
    },
    responses: Object.fromEntries(
      Object.entries(ERROR_RESPONSES).map(([status, entry]) => [
        entry.name,
        errorResponse(entry.codes, status === '429' || status === '503'),
      ]),
    ),
  };

  const healthOperation = (summary: string, ready: boolean): JsonObject => ({
    tags: ['Operations'],
    summary,
    security: [],
    responses: {
      '200': {
        description: ready ? 'Ready (or degraded).' : 'Process is alive.',
        content: { 'application/json': { schema: ref('HealthPayload') } },
      },
      ...(ready
        ? {
            '503': {
              description: 'Not ready; a dependency is unavailable.',
              content: { 'application/json': { schema: ref('HealthPayload') } },
            },
          }
        : {}),
    },
  });

  return {
    openapi: '3.1.0',
    jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema',
    info: {
      title: 'Invoice & Billing Management System API',
      version: options.version ?? '1.0.0-skeleton',
      description:
        'API v1 contract skeleton (IMP-03). Conventions: JSON UTF-8; bearer auth; UUID ids; ' +
        'YYYY-MM-DD dates; UTC ISO-8601 timestamps; money and quantities as decimal strings ' +
        '(never numbers); unknown fields rejected; cursor pagination (default 25, max 100); ' +
        'Idempotency-Key on financial mutations; errors use the ErrorEnvelope.',
    },
    servers: [{ url: API_BASE_PATH, description: 'Relative to the API origin' }],
    security: [{ bearerAuth: [] }],
    tags: [{ name: 'Operations', description: 'Health and contract discovery.' }],
    paths: {
      ...identityPaths(),
      ...settingsPaths(),
      ...directoryPaths(),
      ...invoicePaths(),
      // Probes live outside /api/v1 (infrastructure, not API resources): per-path server.
      '/health/live': {
        servers: [{ url: '/' }],
        get: healthOperation('Liveness probe', false),
      },
      '/health/ready': {
        servers: [{ url: '/' }],
        get: healthOperation('Readiness probe (includes database)', true),
      },
      '/openapi.json': {
        get: {
          tags: ['Operations'],
          summary: 'This OpenAPI document',
          security: [],
          responses: {
            '200': { description: 'OpenAPI 3.1 document.', content: { 'application/json': {} } },
          },
        },
      },
    },
    components,
  };
}
