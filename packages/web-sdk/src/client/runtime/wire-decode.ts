import * as v from 'valibot';

/** Runtime decoder for one wire value. Every typed transport call must supply one. */
export type WireDecoder<T> = (value: unknown) => T;

/** Error thrown by a wire decoder; the transport wraps it as `INVALID_RESPONSE`. */
export class WireDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WireDecodeError';
  }
}

/** Build a decoder from a Valibot schema. */
export function schemaDecoder<TSchema extends v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>>(
  schema: TSchema,
): WireDecoder<v.InferOutput<TSchema>> {
  return (value: unknown): v.InferOutput<TSchema> => {
    const parsed = v.safeParse(schema, value);
    if (!parsed.success) {
      const detail = parsed.issues
        .slice(0, 4)
        .map((issue) => {
          const path = issue.path?.map((item) => String(item.key)).join('.');
          return path ? `${path}: ${issue.message}` : issue.message;
        })
        .join('; ');
      throw new WireDecodeError(detail || 'response did not match its schema');
    }
    return parsed.output;
  };
}

/** Pass through alreadygeneric JSON as `unknown`; callers must inspect it. */
export const decodeUnknown: WireDecoder<unknown> = (value: unknown): unknown => value;

/** Decode a plain-text success body. */
export const decodeText: WireDecoder<string> = (value: unknown): string => {
  if (typeof value !== 'string') {
    throw new WireDecodeError('expected a text response body');
  }
  return value;
};

/** Decode an explicitly body-less endpoint (204/205, or a documented empty success). */
export const decodeVoid: WireDecoder<void> = (value: unknown): void => {
  if (value === undefined || value === null) return;
  throw new WireDecodeError('expected an empty response body');
};
