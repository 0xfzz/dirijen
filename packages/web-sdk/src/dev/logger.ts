import type { DevLogger } from './ports.ts';

/** Console-backed default logger for dev CLI output. */
export function createConsoleLogger(
  consoleLike: Pick<Console, 'debug' | 'log' | 'warn' | 'error'> = console,
): DevLogger {
  return {
    debug: (message) => consoleLike.debug(message),
    info: (message) => consoleLike.log(message),
    warn: (message) => consoleLike.warn(message),
    error: (message) => consoleLike.error(message),
  };
}
