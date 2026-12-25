/**
 * Response/error decoding helpers for the client HTTP transport.
 */
import { WireDecodeError, type WireDecoder } from './wire-decode.ts';
import { WireError } from './wire-error.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function wireFailure(value: unknown): WireError | undefined {
  if (!isRecord(value)) return undefined;
  const error = value['error'];
  if (!isRecord(error)) return undefined;
  const code = error['code'];
  const message = error['message'];
  const hint = error['hint'];
  if (typeof code !== 'string' || typeof message !== 'string') return undefined;
  if (hint !== undefined && typeof hint !== 'string') return undefined;
  return new WireError(0, code, message, hint);
}

function validate<T>(decoder: WireDecoder<T>, value: unknown, status: number): T {
  try {
    return decoder(value);
  } catch (error) {
    if (error instanceof WireDecodeError) {
      throw new WireError(status, 'INVALID_RESPONSE', error.message);
    }
    throw error;
  }
}

/** Decode an already-read body with a mandatory runtime decoder. */
export function decodeResponse<T>(
  res: Response,
  text: string,
  asText: boolean,
  decoder: WireDecoder<T>,
): { data: T; headers: Headers } {
  // A failure is the wire's error shape in every case, so decode it before
  // deciding how to return a success.
  if (!res.ok) {
    let failure: unknown = null;
    if (text !== '') {
      try {
        failure = JSON.parse(text);
      } catch {
        failure = text;
      }
    }
    const shaped = wireFailure(failure);
    if (shaped !== undefined) {
      throw new WireError(res.status, shaped.code, shaped.message, shaped.hint);
    }
    throw new WireError(res.status, 'INTERNAL', typeof failure === 'string' ? failure : res.statusText);
  }

  if (res.status === 204 || res.status === 205) {
    return { data: validate(decoder, undefined, res.status), headers: res.headers };
  }
  if (asText) {
    return { data: validate(decoder, text, res.status), headers: res.headers };
  }
  if (text === '') {
    return { data: validate(decoder, undefined, res.status), headers: res.headers };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new WireError(res.status, 'INVALID_RESPONSE', 'successful response was not valid JSON');
  }
  return { data: validate(decoder, parsed, res.status), headers: res.headers };
}
