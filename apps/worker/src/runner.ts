import type { HealthCheckResult, Logger } from '@billing/shared';

/**
 * Worker runner loop (IMP-01 skeleton).
 *
 * Each tick records a heartbeat used by the readiness probe. Durable job
 * claiming (SKIP LOCKED, leases, retries, outbox) is implemented in IMP-11 and
 * IMP-18; until then a tick performs no work and has no external effects.
 */
export interface Runner {
  start(): void;
  stop(): Promise<void>;
  /** Readiness: running and the last heartbeat is recent (≤ 3 tick intervals). */
  check(): HealthCheckResult;
  readonly ticks: number;
}

export function createRunner(options: {
  tickMs: number;
  logger: Logger;
  now?: () => number;
  onTick?: () => Promise<void>;
}): Runner {
  const now = options.now ?? Date.now;
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let inFlight: Promise<void> | undefined;
  let lastHeartbeat: number | undefined;
  let ticks = 0;

  const tick = async (): Promise<void> => {
    try {
      await options.onTick?.();
      lastHeartbeat = now();
      ticks += 1;
    } catch (err) {
      options.logger.error('runner tick failed', {
        errorName: err instanceof Error ? err.name : 'unknown',
      });
    }
  };

  const schedule = (): void => {
    if (!running) return;
    timer = setTimeout(() => {
      inFlight = tick().finally(() => {
        inFlight = undefined;
        schedule();
      });
    }, options.tickMs);
  };

  return {
    get ticks() {
      return ticks;
    },
    start() {
      if (running) return;
      running = true;
      lastHeartbeat = now();
      options.logger.info('runner started', { tickMs: options.tickMs });
      schedule();
    },
    async stop() {
      running = false;
      if (timer) clearTimeout(timer);
      await inFlight;
      options.logger.info('runner stopped', { ticks });
    },
    check() {
      const fresh =
        running && lastHeartbeat !== undefined && now() - lastHeartbeat <= options.tickMs * 3;
      return { name: 'runner', status: fresh ? 'ok' : 'unavailable' };
    },
  };
}
