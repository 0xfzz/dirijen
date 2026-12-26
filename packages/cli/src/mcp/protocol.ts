/**
 * JSON-RPC 2.0 / MCP framing, structured tool errors, and bounded output.
 *
 * Transport-agnostic and free of I/O: the stdio runner in `server.ts` composes
 * these helpers with injected streams and tool handlers.
 */
import { errorMessage } from '@dirijen/protocol';

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  readonly id: JsonRpcId;
  readonly method: string;
  readonly params?: unknown;
}

export interface JsonRpcNotification {
  readonly method: string;
  readonly params?: unknown;
}

export type ParsedRpcMessage =
  | { readonly kind: 'parse_error'; readonly response: Record<string, unknown> }
  | { readonly kind: 'notification'; readonly notification: JsonRpcNotification }
  | { readonly kind: 'request'; readonly request: JsonRpcRequest };

export const JSON_RPC_PARSE_ERROR = -32700;
export const JSON_RPC_INVALID_REQUEST = -32600;
export const JSON_RPC_METHOD_NOT_FOUND = -32601;
export const JSON_RPC_INVALID_PARAMS = -32602;
export const JSON_RPC_INTERNAL_ERROR = -32603;

export const DEFAULT_PROTOCOL_VERSION = '2024-11-05';
export const SKILLS_EXTENSION_ID = 'io.modelcontextprotocol/skills';
export const SKILLS_RESULT_TTL_MS = 300_000;
export const SKILLS_CACHE_SCOPE = 'public';
export const MAX_TOOL_OUTPUT_BYTES = 256 * 1024;
const MAX_ERROR_MESSAGE_CHARS = 4096;

export interface McpToolContext {
  readonly signal: AbortSignal;
}

export type McpToolHandler = (args: Record<string, unknown>, context: McpToolContext) => Promise<unknown>;

export interface McpToolErrorPayload {
  readonly code: string;
  readonly message: string;
  readonly nextStep?: string;
  readonly requiredTool?: string;
  readonly skillUri?: string;
}

export interface McpToolErrorExtra {
  readonly nextStep?: string;
  readonly requiredTool?: string;
  readonly skillUri?: string;
}

/** Structured, agent-actionable tool failure (serialized inside `isError: true`). */
export class McpToolError extends Error {
  readonly code: string;
  readonly nextStep?: string;
  readonly requiredTool?: string;
  readonly skillUri?: string;

  constructor(code: string, message: string, extra: McpToolErrorExtra = {}) {
    super(message);
    this.name = 'McpToolError';
    this.code = code;
    if (extra.nextStep !== undefined) this.nextStep = extra.nextStep;
    if (extra.requiredTool !== undefined) this.requiredTool = extra.requiredTool;
    if (extra.skillUri !== undefined) this.skillUri = extra.skillUri;
  }

  toPayload(): McpToolErrorPayload {
    return {
      code: this.code,
      message: this.message,
      ...(this.nextStep !== undefined ? { nextStep: this.nextStep } : {}),
      ...(this.requiredTool !== undefined ? { requiredTool: this.requiredTool } : {}),
      ...(this.skillUri !== undefined ? { skillUri: this.skillUri } : {}),
    };
  }
}

function shortMessage(message: string): string {
  const trimmed = message.trim();
  if (trimmed.length <= MAX_ERROR_MESSAGE_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_ERROR_MESSAGE_CHARS)}…`;
}

function optionalErrorText(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

function payloadFromRecord(record: Record<string, unknown>): McpToolErrorPayload | null {
  const code = record['code'];
  if (typeof code !== 'string' || code.trim() === '') return null;
  const rawMessage = record['message'];
  const message = typeof rawMessage === 'string' ? rawMessage : String(record);
  const nextStep = optionalErrorText(record, 'nextStep');
  const requiredTool = optionalErrorText(record, 'requiredTool');
  const skillUri = optionalErrorText(record, 'skillUri');
  return {
    code: code.trim(),
    message: shortMessage(message),
    ...(nextStep !== undefined ? { nextStep: shortMessage(nextStep) } : {}),
    ...(requiredTool !== undefined ? { requiredTool } : {}),
    ...(skillUri !== undefined ? { skillUri } : {}),
  };
}

/** Convert any thrown value to the stable `{code,message,...}` payload (no stacks). */
export function toToolErrorPayload(error: unknown, fallbackCode = 'INVALID_PARAMS'): McpToolErrorPayload {
  if (error instanceof McpToolError) return error.toPayload();
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const payload = payloadFromRecord(error as Record<string, unknown>);
    if (payload !== null) return payload;
  }
  return { code: fallbackCode, message: shortMessage(errorMessage(error)) };
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseJsonRpcLine(raw: string): ParsedRpcMessage {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      kind: 'parse_error',
      response: jsonRpcError(null, JSON_RPC_PARSE_ERROR, 'parse error'),
    };
  }
  if (Array.isArray(parsed)) {
    // Legacy recall-MCP compatibility: arrays have no request id and are ignored.
    return { kind: 'notification', notification: { method: '' } };
  }
  if (!isPlainRecord(parsed)) {
    return {
      kind: 'parse_error',
      response: jsonRpcError(null, JSON_RPC_PARSE_ERROR, 'parse error'),
    };
  }
  const method = typeof parsed['method'] === 'string' ? parsed['method'] : '';
  if (!Object.hasOwn(parsed, 'id') || parsed['id'] === undefined) {
    return {
      kind: 'notification',
      notification: {
        method,
        ...(Object.hasOwn(parsed, 'params') ? { params: parsed['params'] } : {}),
      },
    };
  }
  const rawId = parsed['id'];
  const id: JsonRpcId =
    typeof rawId === 'string' || typeof rawId === 'number' || rawId === null ? rawId : null;
  return {
    kind: 'request',
    request: {
      id,
      method,
      ...(Object.hasOwn(parsed, 'params') ? { params: parsed['params'] } : {}),
    },
  };
}

export function jsonRpcResult(id: JsonRpcId, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id, result };
}

export function jsonRpcError(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown,
): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

export function serializeRpcMessage(message: Record<string, unknown>): string {
  return JSON.stringify(message);
}

export function requestIdKey(id: JsonRpcId): string {
  if (id === null) return 'null';
  return `${typeof id}:${String(id)}`;
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

function sliceUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  if (utf8Length(text) <= maxBytes) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (utf8Length(text.slice(0, mid)) <= maxBytes) low = mid;
    else high = mid - 1;
  }
  let end = low;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1;
  return text.slice(0, Math.max(0, end));
}

/** Bound tool output in UTF-8 bytes, preserving valid text and appending a notice. */
export function boundOutputText(text: string, maxBytes = MAX_TOOL_OUTPUT_BYTES): string {
  const totalBytes = utf8Length(text);
  if (totalBytes <= maxBytes) return text;
  const full = `\n...[output truncated: ${totalBytes} bytes, limit ${maxBytes} bytes]`;
  const markers = [full, '\n...[truncated]', '…'];
  const chosen = markers.find((marker) => utf8Length(marker) <= maxBytes) ?? '';
  const suffix = chosen === '' ? sliceUtf8('…', maxBytes) : chosen;
  const budget = Math.max(0, maxBytes - utf8Length(suffix));
  return `${sliceUtf8(text, budget)}${suffix}`;
}

export function formatTextToolResult(
  text: string,
  isError: boolean,
  maxBytes = MAX_TOOL_OUTPUT_BYTES,
): Record<string, unknown> {
  return {
    content: [{ type: 'text', text: boundOutputText(text, maxBytes) }],
    ...(isError ? { isError: true } : {}),
  };
}

export function toolErrorResult(
  payload: McpToolErrorPayload,
  maxBytes = MAX_TOOL_OUTPUT_BYTES,
): Record<string, unknown> {
  return formatTextToolResult(JSON.stringify(payload), true, maxBytes);
}

export function jsonToolResult(value: unknown, maxBytes = MAX_TOOL_OUTPUT_BYTES): Record<string, unknown> {
  return formatTextToolResult(JSON.stringify(value, null, 2), false, maxBytes);
}
