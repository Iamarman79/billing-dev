import {
  type ClaimedJob,
  claimJob,
  completeJob,
  extendLease,
  failJob,
  reclaimExpiredLeases,
} from '@billing/database';
import type { Logger } from '@billing/shared';
import type pg from 'pg';
import { JobError } from './errors.js';

/**
 * Worker job processing (IMP-18; BSD-006 §16, §25). Each tick:
 *  1. returns expired leases (a crashed worker) to the queue or to review;
 *  2. claims due jobs one at a time (SKIP LOCKED) and runs the handler OUTSIDE any
 *     transaction, renewing the lease while it runs (heartbeat);
 *  3. completes or fails the job only with its own lease token (fencing): if the lease
 *     was lost meanwhile, the result is dropped and the newer owner wins.
 * Handlers must be idempotent: a crash after the effect but before completion replays the
 * job, and the handler must recognise the effect already happened (one logical effect).
 */
export interface JobContext {
  readonly pool: pg.Pool;
  readonly logger: Logger;
}
export type JobHandler = (job: ClaimedJob, ctx: JobContext) => Promise<void>;

export interface ProcessorOptions {
  readonly pool: pg.Pool;
  readonly logger: Logger;
  readonly workerId: string;
  readonly handlers: Readonly<Record<string, JobHandler>>;
  readonly leaseSeconds?: number;
  /** Most jobs per tick, so one tick cannot starve the health heartbeat. */
  readonly batchSize?: number;
  /** Types whose effects may not be repeated blindly: an expired lease goes to REVIEW. */
  readonly reviewTypes?: readonly string[];
  readonly random?: () => number;
}

export function createJobProcessor(options: ProcessorOptions) {
  const leaseSeconds = options.leaseSeconds ?? 120;
  const batch = options.batchSize ?? 10;
  const types = Object.keys(options.handlers);
  const { pool, logger } = options;

  async function runOne(job: ClaimedJob): Promise<void> {
    const handler = options.handlers[job.type];
    const heartbeat = setInterval(
      () => {
        void extendLease(pool, job, leaseSeconds).then((alive) => {
          if (!alive) logger.warn('job lease lost', { jobId: job.id, type: job.type });
        });
      },
      Math.max(1000, (leaseSeconds * 1000) / 3),
    );
    heartbeat.unref();
    try {
      if (handler === undefined)
        throw new JobError('NO_HANDLER', `No handler for ${job.type}`, 'permanent');
      await handler(job, { pool, logger });
      if (!(await completeJob(pool, job)))
        logger.warn('job finished after its lease was lost', { jobId: job.id, type: job.type });
    } catch (error) {
      const e =
        error instanceof JobError
          ? error
          : new JobError(
              'UNEXPECTED',
              error instanceof Error ? error.name : 'unknown error',
              'retryable',
            );
      const status = await failJob(
        pool,
        job,
        {
          code: e.code,
          summary: e.message,
          retryable: e.kind === 'retryable',
          outcomeUnknown: e.kind === 'unknown_outcome',
        },
        options.random,
      );
      logger.warn('job attempt failed', {
        jobId: job.id,
        type: job.type,
        code: e.code,
        attempt: job.attempt,
        status,
      });
    } finally {
      clearInterval(heartbeat);
    }
  }

  return {
    /** One processing round; returns how many jobs were handled. */
    async tick(): Promise<number> {
      const reclaimed = await reclaimExpiredLeases(pool, {
        reviewTypes: options.reviewTypes ?? [],
      });
      if (reclaimed > 0) logger.warn('reclaimed expired job leases', { count: reclaimed });
      let handled = 0;
      while (handled < batch) {
        const job = await claimJob(pool, { workerId: options.workerId, leaseSeconds, types });
        if (job === null) break;
        await runOne(job);
        handled += 1;
      }
      return handled;
    },
  };
}
