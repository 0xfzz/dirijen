/**
 * Loopback host-bridge HTTP client for `dirijen mcp`.
 *
 * All network access lives here: env gating, bearer auth (never echoed), JSON
 * envelope decoding, bounded deadlines, and coordination/plugin/skill dispatch.
 * Injectable `fetch` keeps unit tests hermetic.
 */
import { platformFetch } from '@dirijen/platform';
import { FORBIDDEN_OVERRIDE_KEYS } from './operations.ts';
import { isPlainRecord, McpToolError, toToolErrorPayload } from './protocol.ts';

export interface BridgeEnv {
  readonly DIRIJEN_SESSION_ID?: string | undefined;
  readonly DIRIJEN_STATE_DIR?: string | undefined;
  readonly DIRIJEN_MCP_BRIDGE_URL?: string | undefined;
  readonly DIRIJEN_MCP_TOKEN?: string | undefined;
  readonly [key: string]: string | undefined;
}

export interface McpSessionConfig {
  readonly sessionId: string;
  readonly stateDir: string;
  readonly bridgeUrl?: string;
  readonly bridgeToken?: string;
}

export interface McpEnvGateFailure {
  readonly ok: false;
  readonly code: 'SESSION_ENV_MISSING';
  readonly message: string;
  readonly missing: readonly string[];
}

export type McpEnvGate = { readonly ok: true; readonly config: McpSessionConfig } | McpEnvGateFailure;

function trimmed(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const next = value.trim();
  return next === '' ? undefined : next;
}

/** Fail-closed session gate: both session id and state dir are required. */
export function evaluateMcpEnv(env: Readonly<Record<string, string | undefined>>): McpEnvGate {
  const sessionId = trimmed(env['DIRIJEN_SESSION_ID']);
  const stateDir = trimmed(env['DIRIJEN_STATE_DIR']);
  const bridgeUrl = trimmed(env['DIRIJEN_MCP_BRIDGE_URL']);
  const bridgeToken = trimmed(env['DIRIJEN_MCP_TOKEN']);
  const missing: string[] = [];
  if (sessionId === undefined) missing.push('DIRIJEN_SESSION_ID');
  if (stateDir === undefined) missing.push('DIRIJEN_STATE_DIR');
  if (missing.length > 0 || sessionId === undefined || stateDir === undefined) {
    return {
      ok: false,
      code: 'SESSION_ENV_MISSING',
      message:
        `dirijen mcp requires session environment (${missing.join(', ')}); ` +
        'it is attached only to Dirijen-launched sessions and exposes no tools when invoked directly.',
      missing,
    };
  }
  return {
    ok: true,
    config: {
      sessionId,
      stateDir,
      ...(bridgeUrl !== undefined ? { bridgeUrl } : {}),
      ...(bridgeToken !== undefined ? { bridgeToken } : {}),
    },
  };
}

export interface BridgeFetchInit {
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly signal: AbortSignal;
}

export interface BridgeFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  text(): Promise<string>;
}

export type BridgeFetch = (url: string, init: BridgeFetchInit) => Promise<BridgeFetchResponse>;

export interface BridgeCallOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface SkillBridgeRequest {
  readonly action: 'list' | 'get' | 'read';
  readonly name?: string;
  readonly uri?: string;
  readonly context?: Record<string, unknown>;
}

export interface PluginBridgeRequest {
  readonly action: 'guide' | 'execute';
  readonly plugin?: string;
  readonly tool?: string;
  readonly args?: Record<string, unknown>;
}

export interface BridgeClient {
  readonly configured: boolean;
  readonly unavailableReason?: string;
  health(options?: BridgeCallOptions): Promise<boolean>;
  callAgent(
    method: string,
    params: Readonly<Record<string, unknown>>,
    options?: BridgeCallOptions,
  ): Promise<unknown>;
  callSkills(request: SkillBridgeRequest, options?: BridgeCallOptions): Promise<unknown>;
  callPlugin(request: PluginBridgeRequest, options?: BridgeCallOptions): Promise<unknown>;
}

export interface BridgeClientFromEnvOptions {
  readonly fetch?: BridgeFetch;
  readonly defaultTimeoutMs?: number;
  readonly maxTimeoutMs?: number;
}

const DEFAULT_BRIDGE_TIMEOUT_MS = 30_000;
const MAX_BRIDGE_TIMEOUT_MS = 130_000;

function parseBridgeBaseUrl(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    return raw.replace(/\/+$/, '');
  } catch {
    return undefined;
  }
}

function sanitizeErrorText(text: string, token: string | undefined): string {
  if (token === undefined || token === '') return text;
  return text.replaceAll(token, '[redacted]').replaceAll(`Bearer ${token}`, 'Bearer [redacted]');
}

function abortReason(signal: AbortSignal): 'cancelled' | 'timed_out' {
  return signal.reason === 'timed_out' ? 'timed_out' : 'cancelled';
}

interface Deadline {
  readonly signal: AbortSignal;
  readonly reason: () => 'cancelled' | 'timed_out' | null;
  readonly cleanup: () => void;
}

function createDeadline(parent: AbortSignal | undefined, timeoutMs: number): Deadline {
  const controller = new AbortController();
  let reason: 'cancelled' | 'timed_out' | null = null;
  const abortWith = (next: 'cancelled' | 'timed_out'): void => {
    if (reason !== null) return;
    reason = next;
    controller.abort(next);
  };
  if (parent?.aborted === true) abortWith('cancelled');
  const onParentAbort = (): void => abortWith('cancelled');
  parent?.addEventListener('abort', onParentAbort, { once: true });
  const delay = Math.max(1, Math.min(timeoutMs, MAX_BRIDGE_TIMEOUT_MS));
  const timer = setTimeout(() => abortWith('timed_out'), delay);
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as { unref: () => void }).unref();
  }
  return {
    signal: controller.signal,
    reason: () => reason,
    cleanup: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onParentAbort);
    },
  };
}

function abortError(code: 'cancelled' | 'timed_out'): McpToolError {
  if (code === 'timed_out') {
    return new McpToolError('timed_out', 'bounded bridge wait expired before a response arrived', {
      nextStep:
        'Inspect agent_status/agent_inbox, then either end your turn (rely on wakeup) or make one new bounded wait.',
    });
  }
  return new McpToolError('cancelled', 'the request was cancelled before completion');
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError(abortReason(signal)));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError(abortReason(signal)));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function envelopeError(value: unknown, token: string | undefined): McpToolError | null {
  if (!isPlainRecord(value) || typeof value['ok'] !== 'boolean') {
    return new McpToolError('BRIDGE_PROTOCOL_ERROR', 'bridge returned an invalid JSON envelope');
  }
  if (value['ok'] === true) return null;
  const rawError = value['error'];
  if (!isPlainRecord(rawError)) {
    return new McpToolError('BRIDGE_PROTOCOL_ERROR', 'bridge returned an error without details');
  }
  const rawCode = typeof rawError['code'] === 'string' ? rawError['code'] : 'BRIDGE_ERROR';
  const code = rawCode === 'TIMEOUT' ? 'timed_out' : rawCode === 'CANCELLED' ? 'cancelled' : rawCode;
  const payload = toToolErrorPayload(
    {
      code,
      message: typeof rawError['message'] === 'string' ? rawError['message'] : 'bridge request failed',
      ...(typeof rawError['nextStep'] === 'string' ? { nextStep: rawError['nextStep'] } : {}),
      ...(typeof rawError['requiredTool'] === 'string' ? { requiredTool: rawError['requiredTool'] } : {}),
      ...(typeof rawError['skillUri'] === 'string' ? { skillUri: rawError['skillUri'] } : {}),
    },
    'BRIDGE_ERROR',
  );
  const nextStep =
    payload.nextStep !== undefined
      ? sanitizeErrorText(payload.nextStep, token)
      : payload.code === 'timed_out'
        ? 'Inspect agent_status/agent_inbox, then end your turn (rely on wakeup) or make one new bounded wait.'
        : undefined;
  return new McpToolError(payload.code, sanitizeErrorText(payload.message, token), {
    ...(nextStep !== undefined ? { nextStep } : {}),
    ...(payload.requiredTool !== undefined ? { requiredTool: payload.requiredTool } : {}),
    ...(payload.skillUri !== undefined ? { skillUri: payload.skillUri } : {}),
  });
}

function httpStatusError(status: number, statusText: string, token: string | undefined): McpToolError {
  if (status === 401) {
    return new McpToolError('UNAUTHORISED', 'bridge rejected the session token');
  }
  if (status === 413) {
    return new McpToolError('PAYLOAD_TOO_LARGE', 'bridge request exceeded the size limit');
  }
  return new McpToolError(
    'BRIDGE_HTTP_ERROR',
    sanitizeErrorText(`bridge HTTP ${status}${statusText ? ` ${statusText}` : ''}`, token),
  );
}

function parseEnvelopeText(text: string, token: string | undefined): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new McpToolError('BRIDGE_PROTOCOL_ERROR', 'bridge returned non-JSON response');
  }
  const failure = envelopeError(parsed, token);
  if (failure !== null) throw failure;
  return isPlainRecord(parsed) ? parsed['result'] : undefined;
}

async function readBridgeText(response: BridgeFetchResponse, deadline: Deadline): Promise<string> {
  try {
    return await raceAbort(response.text(), deadline.signal);
  } catch (error) {
    const reason = deadline.reason();
    if (reason !== null) throw abortError(reason);
    throw error;
  }
}

function mapRequestError(error: unknown, deadline: Deadline, token: string): McpToolError {
  if (error instanceof McpToolError) return error;
  const reason = deadline.reason();
  if (reason !== null) return abortError(reason);
  const payload = toToolErrorPayload(error, 'BRIDGE_UNAVAILABLE');
  return new McpToolError(
    payload.code === 'INVALID_PARAMS' ? 'BRIDGE_UNAVAILABLE' : payload.code,
    sanitizeErrorText(payload.message, token),
    {
      nextStep: 'Check that the Dirijen host bridge is running and the session token is valid.',
    },
  );
}

export function createBridgeClientFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  options: BridgeClientFromEnvOptions = {},
): BridgeClient {
  const rawUrl = trimmed(env['DIRIJEN_MCP_BRIDGE_URL']);
  const token = trimmed(env['DIRIJEN_MCP_TOKEN']);
  const baseUrl = parseBridgeBaseUrl(rawUrl);
  let unavailableReason: string | undefined;
  if (rawUrl === undefined) unavailableReason = 'coordination bridge is not configured for this session';
  else if (baseUrl === undefined) unavailableReason = 'DIRIJEN_MCP_BRIDGE_URL is not a valid http(s) URL';
  else if (token === undefined) unavailableReason = 'DIRIJEN_MCP_TOKEN is missing';
  const configured = unavailableReason === undefined && baseUrl !== undefined && token !== undefined;
  const fetchImpl: BridgeFetch =
    options.fetch ??
    ((url, init) =>
      platformFetch(url, {
        method: init.method,
        headers: { ...init.headers },
        ...(init.body !== undefined ? { body: init.body } : {}),
        signal: init.signal,
      }));
  const defaultTimeout = options.defaultTimeoutMs ?? DEFAULT_BRIDGE_TIMEOUT_MS;
  const maxTimeout = Math.min(options.maxTimeoutMs ?? MAX_BRIDGE_TIMEOUT_MS, MAX_BRIDGE_TIMEOUT_MS);

  const requireConfigured = (code: string): { baseUrl: string; token: string } => {
    if (!configured || baseUrl === undefined || token === undefined) {
      throw new McpToolError(code, unavailableReason ?? 'coordination bridge is unavailable', {
        nextStep:
          'Run this tool inside a Dirijen-launched session with the host bridge attached; recall-only hosts expose recall and skills only.',
      });
    }
    return { baseUrl, token };
  };

  const requestJson = async (
    path: string,
    method: 'GET' | 'POST',
    body: unknown,
    callOptions: BridgeCallOptions | undefined,
    unavailableCode: string,
  ): Promise<unknown> => {
    const conn = requireConfigured(unavailableCode);
    const timeoutMs = Math.max(1, Math.min(callOptions?.timeoutMs ?? defaultTimeout, maxTimeout));
    const deadline = createDeadline(callOptions?.signal, timeoutMs);
    const headers: Record<string, string> = {
      authorization: `Bearer ${conn.token}`,
      accept: 'application/json',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    };
    const init: BridgeFetchInit = {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: deadline.signal,
    };
    try {
      const response = await raceAbort(fetchImpl(`${conn.baseUrl}${path}`, init), deadline.signal);
      if (!response.ok) throw httpStatusError(response.status, response.statusText, conn.token);
      const text = await readBridgeText(response, deadline);
      return parseEnvelopeText(text, conn.token);
    } catch (error) {
      throw mapRequestError(error, deadline, conn.token);
    } finally {
      deadline.cleanup();
    }
  };

  return {
    configured,
    ...(unavailableReason !== undefined ? { unavailableReason } : {}),
    async health(options) {
      if (!configured || baseUrl === undefined) return false;
      try {
        await requestJson('/health', 'GET', undefined, options, 'BRIDGE_UNAVAILABLE');
        return true;
      } catch (error) {
        void error;
        return false;
      }
    },
    async callAgent(method, params, callOptions) {
      for (const key of FORBIDDEN_OVERRIDE_KEYS) {
        if (Object.hasOwn(params, key)) {
          throw new McpToolError(
            'FORBIDDEN_OVERRIDE',
            `tool argument '${key}' cannot override actor identity, authority, or tokens`,
          );
        }
      }
      return requestJson('/v1/agent', 'POST', { method, params }, callOptions, 'BRIDGE_UNAVAILABLE');
    },
    callSkills(request, callOptions) {
      return requestJson('/v1/skills', 'POST', request, callOptions, 'SKILLS_UNAVAILABLE');
    },
    callPlugin(request, callOptions) {
      return requestJson('/v1/plugin', 'POST', request, callOptions, 'PLUGINS_UNAVAILABLE');
    },
  };
}
