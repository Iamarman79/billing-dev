import { z } from 'zod';
import { contracts } from './registry.js';

const status = z.enum(['ok', 'degraded', 'unavailable']);

/** Health probe payload (mirrors @billing/shared HealthPayload; IMP-01/02). */
export const HealthPayload = z
  .strictObject({
    status,
    service: z.enum(['web', 'api', 'worker']),
    version: z.string(),
    time: z.iso.datetime(),
    checks: z.array(z.strictObject({ name: z.string(), status })),
  })
  .register(contracts, { id: 'HealthPayload' });
