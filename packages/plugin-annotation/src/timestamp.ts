import type { TimestampFormatterPort } from './ports.ts';

/**
 * Default timestamp formatter adapter for annotation serialization. Kept
 * behind `TimestampFormatterPort` so callers/tests can inject deterministic
 * formatting without touching the ambient `Date` global in domain helpers.
 */
export const defaultTimestampFormatter: TimestampFormatterPort = {
  toIsoString(timestamp) {
    return new Date(timestamp).toISOString();
  },
  toFileStamp(timestamp) {
    return new Date(timestamp).toISOString().replace(/[:.]/g, '-');
  },
};
