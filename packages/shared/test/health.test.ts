import { describe, expect, it } from 'vitest';
import {
  aggregateStatus,
  buildHealthPayload,
  httpStatusForHealth,
  isHealthPayload,
} from '../src/index.js';

describe('health contract', () => {
  it('reports ok when there are no checks', () => {
    const payload = buildHealthPayload({
      service: 'api',
      version: '1.2.3',
      now: new Date('2026-12-02T00:00:00.000Z'),
    });
    expect(payload).toEqual({
      status: 'ok',
      service: 'api',
      version: '1.2.3',
      time: '2026-12-02T00:00:00.000Z',
      checks: [],
    });
  });

  it('aggregates to the worst check status', () => {
    expect(aggregateStatus([{ name: 'a', status: 'ok' }])).toBe('ok');
    expect(
      aggregateStatus([
        { name: 'a', status: 'ok' },
        { name: 'b', status: 'degraded' },
      ]),
    ).toBe('degraded');
    expect(
      aggregateStatus([
        { name: 'a', status: 'degraded' },
        { name: 'b', status: 'unavailable' },
      ]),
    ).toBe('unavailable');
  });

  it('maps only unavailable to HTTP 503', () => {
    expect(httpStatusForHealth('ok')).toBe(200);
    expect(httpStatusForHealth('degraded')).toBe(200);
    expect(httpStatusForHealth('unavailable')).toBe(503);
  });

  it('validates untrusted payloads', () => {
    expect(isHealthPayload(buildHealthPayload({ service: 'worker', version: 'x' }))).toBe(true);
    expect(isHealthPayload(null)).toBe(false);
    expect(
      isHealthPayload({ status: 'ok', service: 'other', version: 'x', time: 't', checks: [] }),
    ).toBe(false);
    expect(
      isHealthPayload({ status: 'great', service: 'api', version: 'x', time: 't', checks: [] }),
    ).toBe(false);
  });
});
