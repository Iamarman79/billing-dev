/**
 * Minimal structured (JSON-lines) logger for API and worker (NFR-10).
 *
 * Callers must pass only safe, allowlisted fields: never tokens, account
 * numbers, full personal records or financial payloads (SR-X01, TR-12).
 */

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export type LogFields = Readonly<Record<string, string | number | boolean | null | undefined>>;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
}

export type LogSink = (line: string) => void;

// Platform-neutral default (this package is shared with the browser app):
// console.log writes one line to stdout in Node and to the devtools console in browsers.
// Typed structurally so the package needs neither Node nor DOM type definitions.
const defaultSink: LogSink = (line) => {
  (globalThis as unknown as { console: { log: (line: string) => void } }).console.log(line);
};

export function parseLogLevel(value: string | undefined, fallback: LogLevel = 'info'): LogLevel {
  return (LOG_LEVELS as readonly string[]).includes(value ?? '') ? (value as LogLevel) : fallback;
}

export function createLogger(options: {
  service: string;
  level?: LogLevel;
  sink?: LogSink;
  now?: () => Date;
}): Logger {
  const threshold = LOG_LEVELS.indexOf(options.level ?? 'info');
  const sink: LogSink = options.sink ?? defaultSink;
  const now = options.now ?? (() => new Date());

  const write = (level: LogLevel, msg: string, fields?: LogFields): void => {
    if (LOG_LEVELS.indexOf(level) < threshold) return;
    // Reserved keys are written last so caller fields cannot overwrite them.
    sink(
      JSON.stringify({
        ...fields,
        time: now().toISOString(),
        level,
        service: options.service,
        msg,
      }),
    );
  };

  return {
    debug: (msg, fields) => {
      write('debug', msg, fields);
    },
    info: (msg, fields) => {
      write('info', msg, fields);
    },
    warn: (msg, fields) => {
      write('warn', msg, fields);
    },
    error: (msg, fields) => {
      write('error', msg, fields);
    },
  };
}
