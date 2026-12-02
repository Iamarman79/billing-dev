import type { Logger } from '@billing/shared';
import type { Response } from 'express';
import type { z } from 'zod';
import { ApiError } from './api-error.js';

/**
 * Sends a success body after validating it against its response contract (TR-11 "Zod
 * validates request and response contracts"). A violation is a server bug: it is
 * logged by code only and the client receives a generic 500, never the bad payload.
 */
export function sendContract<S extends z.ZodType>(
  res: Response,
  logger: Logger,
  schema: S,
  body: z.input<S>,
  status = 200,
): void {
  const result = schema.safeParse(body);
  if (!result.success) {
    logger.error('response contract violation', {
      requestId: String(res.locals.requestId),
      issues: result.error.issues.length,
      paths: result.error.issues
        .slice(0, 5)
        .map((i) => i.path.join('.'))
        .join(','),
    });
    throw new ApiError('INTERNAL_ERROR');
  }
  res.status(status).json(result.data);
}
