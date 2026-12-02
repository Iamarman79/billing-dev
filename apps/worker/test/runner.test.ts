import { createLogger } from '@billing/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRunner } from '../src/runner.js';

const silent = createLogger({ service: 'worker', sink: () => undefined });

describe('worker runner', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is unavailable before start and after stop', async () => {
    const runner = createRunner({ tickMs: 100, logger: silent });
    expect(runner.check().status).toBe('unavailable');
    runner.start();
    expect(runner.check().status).toBe('ok');
    await runner.stop();
    expect(runner.check().status).toBe('unavailable');
  });

  it('ticks on its interval and records heartbeats', async () => {
    vi.useFakeTimers();
    const runner = createRunner({ tickMs: 100, logger: silent });
    runner.start();
    await vi.advanceTimersByTimeAsync(350);
    expect(runner.ticks).toBe(3);
    expect(runner.check().status).toBe('ok');
    await runner.stop();
  });

  it('reports a stale heartbeat as unavailable', () => {
    let clock = 0;
    const runner = createRunner({ tickMs: 100, logger: silent, now: () => clock });
    runner.start();
    clock = 301;
    expect(runner.check().status).toBe('unavailable');
    void runner.stop();
  });

  it('survives a failing tick and waits for in-flight work on stop', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const runner = createRunner({
      tickMs: 10,
      logger: silent,
      onTick: () => {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error('boom')) : Promise.resolve();
      },
    });
    runner.start();
    await vi.advanceTimersByTimeAsync(35);
    expect(calls).toBe(3);
    expect(runner.ticks).toBe(2);
    await runner.stop();
  });
});
