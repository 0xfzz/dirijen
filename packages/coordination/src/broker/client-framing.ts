/**
 * Pure NDJSON broker response line decoding split from `client.ts` so the
 * framing rules can be model-checked without `node:net`.
 */
import type { CoordEvent, CoordMessage } from '../types.ts';
import { parseCoordErrorCode } from '../validation/index.ts';
import type { CoordResponseFrame } from './types.ts';

export type ParsedResponse =
  | { readonly kind: 'skip' }
  | { readonly kind: 'done'; readonly frame: CoordResponseFrame }
  | { readonly kind: 'invalid'; readonly reason: string };

/** Interpret one NDJSON response line for request `id`. */
export function parseResponseLine(line: string, id: string): ParsedResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { kind: 'invalid', reason: 'broker returned invalid JSON response' };
  }
  const record =
    typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  const errFrame = (): CoordResponseFrame => ({
    id,
    kind: 'err',
    code: parseCoordErrorCode(record['code']) ?? 'INVALID_STATE',
    message: typeof record['message'] === 'string' ? record['message'] : '',
  });
  if (record['id'] === '' && record['kind'] === 'err') return { kind: 'done', frame: errFrame() };
  if (record['id'] !== id) return { kind: 'skip' };
  const kind = record['kind'];
  if (kind === 'ok') return { kind: 'done', frame: { id, kind: 'ok', result: record['result'] } };
  if (kind === 'err') return { kind: 'done', frame: errFrame() };
  if (kind === 'event') {
    return { kind: 'done', frame: { id, kind: 'event', data: record['data'] as CoordEvent | CoordMessage } };
  }
  return { kind: 'invalid', reason: 'broker returned an unknown response frame' };
}
