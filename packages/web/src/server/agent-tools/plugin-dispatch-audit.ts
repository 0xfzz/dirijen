/**
 * Audit redaction, error sanitization, and result serialization helpers for the
 * plugin agent-tool dispatcher.
 */
import { errorMessage, isRecord } from '@dirijen/protocol';
import { AGENT_TOOL_MAX_RESULT_BYTES, HookVetoError, HttpError } from '@dirijen/web-sdk/server';
import type {
  ExecuteTask,
  PluginAgentToolDispatcherDeps,
  PluginAgentToolError,
  PluginExecuteFailure,
} from './plugin-dispatch-types.ts';

const SENSITIVE_KEY_RE =
  /(?:token|secret|password|passwd|authorization|cookie|api[-_]?key|credential|private[-_]?key)/i;
const SAFE_ERROR_CODE_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const MAX_AUDIT_STRING = 160;
const MAX_ERROR_STRING = 512;
const REDACTED = '[REDACTED]';

const textEncoder = new TextEncoder();

const stripControlChars = (value: string): string => {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    out += code < 0x20 || code === 0x7f ? ' ' : char;
  }
  return out;
};

const redactSecrets = (value: string): string =>
  value
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, `$1${REDACTED}`)
    .replace(
      /(["']?(?:token|secret|password|passwd|api[_-]?key|authorization)["']?\s*[=:]\s*["']?)[^\s,;&"'}]+/gi,
      `$1${REDACTED}`,
    );

const truncateWithEllipsis = (value: string, maxLength: number): string =>
  value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`;

const redactString = (value: string): string =>
  truncateWithEllipsis(redactSecrets(stripControlChars(value).trim()), MAX_AUDIT_STRING);

export const sanitizeErrorText = (value: string): string =>
  truncateWithEllipsis(redactSecrets(stripControlChars(value).replace(/\s+/g, ' ').trim()), MAX_ERROR_STRING);

const redactAuditArray = (items: readonly unknown[], depth: number, seen: Set<object>): unknown[] => {
  seen.add(items);
  const out = items.slice(0, 20).map((item) => redactAuditValueAt(item, depth + 1, seen));
  if (items.length > 20) out.push('[truncated]');
  seen.delete(items);
  return out;
};

const redactAuditRecord = (
  record: Record<string, unknown>,
  depth: number,
  seen: Set<object>,
): Record<string, unknown> => {
  seen.add(record);
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record).slice(0, 50)) {
    const safeValue = SENSITIVE_KEY_RE.test(key) ? REDACTED : redactAuditValueAt(item, depth + 1, seen);
    Object.defineProperty(out, key, {
      value: safeValue,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  seen.delete(record);
  return out;
};

const redactAuditValueAt = (value: unknown, depth: number, seen: Set<object>): unknown => {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : '[non-finite]';
  if (typeof value === 'string') return redactString(value);
  if (value === undefined) return null;
  if (typeof value !== 'object') return '[unsupported]';
  if (depth >= 5) return '[truncated]';
  if (seen.has(value)) return '[cyclic]';
  if (Array.isArray(value)) return redactAuditArray(value, depth, seen);
  if (isRecord(value)) return redactAuditRecord(value, depth, seen);
  return '[unsupported]';
};

export const redactAuditValue = (value: unknown): unknown => redactAuditValueAt(value, 0, new Set<object>());

export const sanitizeBeforeHookError = (error: unknown): PluginAgentToolError => {
  if (error instanceof HookVetoError) {
    return {
      code: 'AGENT_TOOL_VETOED',
      message: sanitizeErrorText(error.reason === '' ? 'agent tool vetoed by hook' : error.reason),
    };
  }
  return {
    code: 'AGENT_TOOL_HOOK_FAILED',
    message: sanitizeErrorText(errorMessage(error) || 'agent tool beforeExecute hook failed'),
  };
};

export const sanitizeToolError = (error: unknown): PluginAgentToolError => {
  if (error instanceof HookVetoError) {
    return {
      code: 'AGENT_TOOL_VETOED',
      message: sanitizeErrorText(error.reason === '' ? 'agent tool vetoed by hook' : error.reason),
    };
  }
  let code = 'AGENT_TOOL_FAILED';
  if (error instanceof HttpError) {
    if (SAFE_ERROR_CODE_RE.test(error.code)) code = error.code;
  } else if (isRecord(error)) {
    const rawCode = error['code'];
    if (typeof rawCode === 'string' && SAFE_ERROR_CODE_RE.test(rawCode)) code = rawCode;
  }
  const message = sanitizeErrorText(errorMessage(error) || 'agent tool execution failed');
  return { code, message: message === '' ? 'agent tool execution failed' : message };
};

export interface ErrorResponseContext {
  readonly pluginId?: string;
  readonly toolName?: string;
  readonly canonicalId?: string;
  readonly callId?: string;
}

export const errorResponse = (
  error: PluginAgentToolError,
  context: ErrorResponseContext = {},
): PluginExecuteFailure => ({
  ok: false,
  error,
  ...(context.pluginId !== undefined ? { pluginId: context.pluginId } : {}),
  ...(context.toolName !== undefined ? { toolName: context.toolName } : {}),
  ...(context.canonicalId !== undefined ? { canonicalId: context.canonicalId } : {}),
  ...(context.callId !== undefined ? { callId: context.callId } : {}),
});

export const taskErrorResponse = (task: ExecuteTask, error: PluginAgentToolError): PluginExecuteFailure =>
  errorResponse(error, {
    pluginId: task.pluginId,
    toolName: task.toolName,
    canonicalId: task.canonicalId,
    callId: task.callId,
  });

export const serializeToolResult = (
  value: unknown,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: PluginAgentToolError } => {
  let json: string | undefined;
  try {
    json = JSON.stringify(value === undefined ? null : value);
  } catch {
    return {
      ok: false,
      error: {
        code: 'AGENT_TOOL_INVALID_RESULT',
        message: 'agent tool result is not JSON-serializable',
      },
    };
  }
  if (json === undefined) {
    return {
      ok: false,
      error: {
        code: 'AGENT_TOOL_INVALID_RESULT',
        message: 'agent tool result must be JSON-serializable',
      },
    };
  }
  if (textEncoder.encode(json).byteLength > AGENT_TOOL_MAX_RESULT_BYTES) {
    return {
      ok: false,
      error: {
        code: 'AGENT_TOOL_RESULT_TOO_LARGE',
        message: `agent tool result exceeds ${AGENT_TOOL_MAX_RESULT_BYTES} bytes`,
      },
    };
  }
  try {
    const parsed: unknown = JSON.parse(json);
    return { ok: true, value: parsed };
  } catch {
    return {
      ok: false,
      error: {
        code: 'AGENT_TOOL_INVALID_RESULT',
        message: 'agent tool result could not be serialized',
      },
    };
  }
};

export interface AuditInput {
  readonly pluginId?: string;
  readonly toolName?: string;
  readonly canonicalId?: string;
  readonly sessionId?: string;
  readonly callId?: string;
  readonly args?: unknown;
  readonly ok: boolean;
  readonly errorCode?: string;
  readonly durationMs?: number;
  readonly message: string;
}

const appendDefined = (target: Record<string, unknown>, key: string, value: unknown): void => {
  if (value !== undefined) target[key] = value;
};

const buildAuditData = (input: AuditInput): Record<string, unknown> => {
  const data: Record<string, unknown> = {
    phase: input.ok ? 'completed' : 'failed',
    ok: input.ok,
  };
  appendDefined(data, 'pluginId', input.pluginId);
  appendDefined(data, 'toolName', input.toolName);
  appendDefined(data, 'canonicalId', input.canonicalId);
  appendDefined(data, 'sessionId', input.sessionId);
  appendDefined(data, 'callId', input.callId);
  if (input.args !== undefined) data['args'] = redactAuditValue(input.args);
  appendDefined(data, 'errorCode', input.errorCode);
  appendDefined(data, 'durationMs', input.durationMs);
  return data;
};

export const createAuditWriter = (
  deps: Pick<PluginAgentToolDispatcherDeps, 'logBuffer' | 'events'>,
): ((input: AuditInput) => void) => {
  return (input) => {
    const data = buildAuditData(input);
    deps.logBuffer.push({
      level: input.ok ? 'info' : 'warn',
      source: 'web',
      message: input.message,
      data,
    });
    if (input.pluginId !== undefined) {
      deps.events.publish(input.pluginId, 'plugin.agentTool', data, {
        ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      });
    }
  };
};
