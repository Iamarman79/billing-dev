import { buildHealthPayload } from '@billing/shared';
import { describe, expect, it } from 'vitest';
import { apiBaseUrl, describeCheck, describeOverall, fetchApiHealth } from '../src/api-health.js';

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('fetchApiHealth', () => {
  it('returns the readiness payload for a healthy API', async () => {
    const payload = buildHealthPayload({
      service: 'api',
      version: '1.0.0',
      checks: [{ name: 'database', status: 'ok' }],
    });
    let requested = '';
    const result = await fetchApiHealth('https://api.example.test', (input) => {
      requested = input instanceof Request ? input.url : input.toString();
      return Promise.resolve(jsonResponse(payload));
    });
    expect(requested).toBe('https://api.example.test/health/ready');
    expect(result).toEqual({ kind: 'ok', payload });
  });

  it('treats a 503 with a valid payload as reachable but not ready', async () => {
    const payload = buildHealthPayload({
      service: 'api',
      version: '1.0.0',
      checks: [{ name: 'database', status: 'unavailable' }],
    });
    const result = await fetchApiHealth('', () => Promise.resolve(jsonResponse(payload, 503)));
    expect(result).toEqual({ kind: 'ok', payload });
  });

  it('reports HTTP failures, bad shapes and network errors as unreachable', async () => {
    expect(await fetchApiHealth('', () => Promise.resolve(jsonResponse({}, 503)))).toEqual({
      kind: 'unreachable',
      reason: 'HTTP 503',
    });
    expect(await fetchApiHealth('', () => Promise.resolve(jsonResponse({}, 502)))).toEqual({
      kind: 'unreachable',
      reason: 'HTTP 502',
    });
    expect(await fetchApiHealth('', () => Promise.resolve(jsonResponse({ hello: 1 })))).toEqual({
      kind: 'unreachable',
      reason: 'Unexpected response',
    });
    expect(await fetchApiHealth('', () => Promise.reject(new TypeError('fail')))).toEqual({
      kind: 'unreachable',
      reason: 'Network error',
    });
  });
});

describe('status labels', () => {
  it('describe the database check in plain language', () => {
    expect(describeCheck('database', 'ok')).toBe('Connected');
    expect(describeCheck('database', 'degraded')).toMatch(/Not configured/);
    expect(describeCheck('database', 'unavailable')).toBe('Cannot connect');
    expect(describeCheck('other', 'ok')).toBe('OK');
  });

  it('describe overall readiness', () => {
    expect(describeOverall('ok')).toBe('Ready');
    expect(describeOverall('degraded')).toBe('Running with warnings');
    expect(describeOverall('unavailable')).toBe('Not ready');
  });
});

describe('apiBaseUrl', () => {
  it('normalises empty and trailing-slash values', () => {
    expect(apiBaseUrl(undefined)).toBe('');
    expect(apiBaseUrl('  ')).toBe('');
    expect(apiBaseUrl('https://api.example.test///')).toBe('https://api.example.test');
  });
});
