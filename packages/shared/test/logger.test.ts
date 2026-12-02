import { describe, expect, it } from 'vitest';
import { createLogger, parseLogLevel } from '../src/index.js';

describe('structured logger', () => {
  const now = () => new Date('2026-12-02T00:00:00.000Z');

  it('writes one JSON object per line with reserved fields', () => {
    const lines: string[] = [];
    const log = createLogger({ service: 'api', sink: (l) => lines.push(l), now });
    log.info('started', { port: 3000 });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toEqual({
      port: 3000,
      time: '2026-12-02T00:00:00.000Z',
      level: 'info',
      service: 'api',
      msg: 'started',
    });
  });

  it('prevents caller fields from overriding reserved keys', () => {
    const lines: string[] = [];
    const log = createLogger({ service: 'api', sink: (l) => lines.push(l), now });
    log.warn('real', { level: 'debug', service: 'spoofed', msg: 'fake' });
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      level: 'warn',
      service: 'api',
      msg: 'real',
    });
  });

  it('filters below the configured level', () => {
    const lines: string[] = [];
    const log = createLogger({ service: 'w', level: 'warn', sink: (l) => lines.push(l), now });
    log.debug('d');
    log.info('i');
    log.warn('w');
    log.error('e');
    expect(lines.map((l) => (JSON.parse(l) as { level: string }).level)).toEqual(['warn', 'error']);
  });

  it('parses log levels with a safe fallback', () => {
    expect(parseLogLevel('debug')).toBe('debug');
    expect(parseLogLevel('verbose')).toBe('info');
    expect(parseLogLevel(undefined, 'warn')).toBe('warn');
  });
});
