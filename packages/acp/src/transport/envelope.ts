/**
 * Runtime validation for incoming ACP JSON-RPC 2.0 envelopes.
 *
 * Child stdout and programmatic handler/settle inputs are untrusted: a foreign
 * process can emit null, arrays, diagnostics, or an envelope with wrong field
 * types. Validate before narrowing to `RpcMessage` so malformed frames are
 * dropped instead of throwing on `message.id` / `message.method`.
 */
import * as v from 'valibot';
import type { RpcMessage } from './protocol.ts';

const rpcIdSchema = v.union([v.string(), v.pipe(v.number(), v.finite())]);
const rpcParamsSchema = v.union([v.record(v.string(), v.unknown()), v.array(v.unknown())]);
const rpcErrorSchema = v.looseObject({
  code: v.pipe(v.number(), v.finite(), v.integer()),
  message: v.string(),
  data: v.exactOptional(v.unknown()),
});

const hasKey = (value: object, key: string): boolean => Object.hasOwn(value, key);

export const rpcRequestSchema = v.pipe(
  v.looseObject({
    jsonrpc: v.literal('2.0'),
    id: rpcIdSchema,
    method: v.string(),
    params: v.exactOptional(rpcParamsSchema),
  }),
  v.check(
    (value) => !hasKey(value, 'result') && !hasKey(value, 'error'),
    'a JSON-RPC request cannot carry result or error',
  ),
);

export const rpcNotificationSchema = v.pipe(
  v.looseObject({
    jsonrpc: v.literal('2.0'),
    method: v.string(),
    params: v.exactOptional(rpcParamsSchema),
  }),
  v.check(
    (value) => !hasKey(value, 'id') && !hasKey(value, 'result') && !hasKey(value, 'error'),
    'a JSON-RPC notification cannot carry id, result, or error',
  ),
);

export const rpcSuccessResponseSchema = v.pipe(
  v.looseObject({
    jsonrpc: v.literal('2.0'),
    id: rpcIdSchema,
    result: v.exactOptional(v.unknown()),
  }),
  v.check(
    (value) =>
      hasKey(value, 'result') &&
      !hasKey(value, 'method') &&
      !hasKey(value, 'params') &&
      !hasKey(value, 'error'),
    'a JSON-RPC success response must carry result only',
  ),
);

export const rpcErrorResponseSchema = v.pipe(
  v.looseObject({
    jsonrpc: v.literal('2.0'),
    id: rpcIdSchema,
    error: rpcErrorSchema,
  }),
  v.check(
    (value) => !hasKey(value, 'method') && !hasKey(value, 'params') && !hasKey(value, 'result'),
    'a JSON-RPC error response must carry error only',
  ),
);

export const rpcResponseSchema = v.union([rpcSuccessResponseSchema, rpcErrorResponseSchema]);

export const rpcMessageSchema = v.union([rpcRequestSchema, rpcNotificationSchema, rpcResponseSchema]);

/** Decode one parsed JSON value as a JSON-RPC envelope; malformed values yield undefined. */
export function decodeRpcEnvelope(value: unknown): RpcMessage | undefined {
  const parsed = v.safeParse(rpcMessageSchema, value);
  return parsed.success ? parsed.output : undefined;
}

/** Parse and decode one ACP stdout line; malformed JSON or envelopes yield undefined. */
export function decodeRpcMessage(line: string): RpcMessage | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  return decodeRpcEnvelope(parsed);
}

/** Validate an incoming response envelope before settling a pending request. */
export function decodeRpcResponse(value: unknown): RpcMessage | undefined {
  const parsed = v.safeParse(rpcResponseSchema, value);
  return parsed.success ? parsed.output : undefined;
}
