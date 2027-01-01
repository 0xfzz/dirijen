/**
 * T-06 reusable loopback HTTP bridge for `dirijen mcp`.
 *
 * Binds 127.0.0.1 on an ephemeral port, authenticates per-session bearer
 * tokens (plain tokens and SHA-256 hashes held in host memory only; tokens
 * retained solely so repeated `issueToken(sessionId)` calls are idempotent),
 * and dispatches coordination, skill-context, and optional plugin-tool
 * requests through injectable ports.
 * It never mounts on the public `/api/*` web surface and never logs tokens.
 */

import {
  type LoopbackHttpRequest,
  type LoopbackHttpResponse,
  randomToken,
  sha256Hex,
  startLoopbackHttpServer,
} from '@dirijen/platform';
import { isRecord } from '@dirijen/protocol';
import { isSkillName, parseSkillResourceUri } from '@dirijen/runtime';
import type { CoordService } from '../service.ts';
import {
  createCoordAgentDispatcher,
  mapErrorToMcp,
  resolveWaitTimeoutParams,
  sanitizeErrorMessage,
  validateAgentRequest,
} from './agent-dispatch.ts';
import {
  type AgentDispatchPort,
  MCP_BRIDGE_DEFAULT_MAX_BODY_BYTES,
  MCP_BRIDGE_ROUTES,
  type McpBridge,
  type McpToolError,
  type McpToolResult,
  type PluginDispatchPort,
  type SkillContextPort,
} from './contracts.ts';
import { createSkillContext, normalizeSkillRenderHints } from './skill-context.ts';

export interface StartMcpBridgeOptions {
  readonly service: CoordService;
  readonly skillContext?: SkillContextPort;
  readonly pluginDispatch?: PluginDispatchPort;
  readonly agentDispatch?: AgentDispatchPort;
  /** Max request body bytes; default 256 KiB, larger bodies get HTTP 413. */
  readonly maxBodyBytes?: number;
  readonly defaultWaitTimeoutMs?: number;
  readonly maxWaitTimeoutMs?: number;
  readonly now?: () => number;
  readonly resolveSessionCwd?: (sessionId: string) => Promise<string | undefined> | string | undefined;
  readonly resolveSessionWorkspaceId?: (
    sessionId: string,
  ) => Promise<string | undefined> | string | undefined;
  /** Dynamic list of skill names hidden from MCP discovery and `skill_load`. */
  readonly disabledSkills?: () => readonly string[];
  /** Diagnostics sink; never receives tokens or stack traces. */
  readonly onError?: (message: string) => void;
}

interface TokenEntry {
  readonly token: string;
  readonly hash: string;
}

interface BridgeRuntime {
  readonly skillContext: SkillContextPort;
  readonly agentDispatch: AgentDispatchPort;
  readonly pluginDispatch?: PluginDispatchPort;
  readonly maxBodyBytes: number;
  readonly waitPolicy: {
    readonly defaultWaitTimeoutMs?: number;
    readonly maxWaitTimeoutMs?: number;
  };
  readonly resolvePluginCwd: (sessionId: string) => Promise<string | undefined>;
  readonly resolvePluginWorkspaceId: (sessionId: string) => Promise<string | undefined>;
  readonly authenticate: (header: string | null) => string | null;
  readonly onError?: (message: string) => void;
}

const SECRET_TOKEN_RE = /\bdrj_(?:mcp|coord|agent)_[A-Za-z0-9_-]{8,}\b/g;

function redactSecretTokens(text: string): string {
  return text.replace(SECRET_TOKEN_RE, '[redacted]');
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return diff === 0;
}

/** Extract a single Bearer token from an Authorization header (null if malformed). */
export function parseBearerToken(header: string | null): string | null {
  if (header === null) return null;
  const trimmed = header.trim();
  const match = /^Bearer\s+([A-Za-z0-9._~+/=-]+)$/i.exec(trimmed);
  if (match === null) return null;
  const token = match[1];
  if (token === undefined || token === '') return null;
  return token;
}

function jsonResponse(status: number, payload: unknown): LoopbackHttpResponse {
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  };
  let body: string;
  try {
    body = JSON.stringify(payload);
  } catch {
    return {
      status: 500,
      headers,
      body: JSON.stringify({
        ok: false,
        error: { code: 'INVALID_STATE', message: 'failed to serialize bridge response' },
      }),
    };
  }
  return { status, headers, body: redactSecretTokens(body) };
}

function toolFailure(error: McpToolError, status = 200): LoopbackHttpResponse {
  return jsonResponse(status, { ok: false, error });
}

function badJsonBody(): LoopbackHttpResponse {
  return toolFailure({ code: 'INVALID_STATE', message: 'invalid JSON body' }, 400);
}

function bodyTooLarge(limit: number): LoopbackHttpResponse {
  return toolFailure(
    {
      code: 'PAYLOAD_TOO_LARGE',
      message: `request body exceeds ${limit} bytes`,
      nextStep: 'Reduce the request payload size and retry.',
    },
    413,
  );
}

type JsonBodyResult =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly response: LoopbackHttpResponse };

async function readJsonObjectBody(
  request: LoopbackHttpRequest,
  maxBodyBytes: number,
): Promise<JsonBodyResult> {
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBodyBytes) {
      return { ok: false, response: bodyTooLarge(maxBodyBytes) };
    }
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for await (const chunk of request.body) {
      total += chunk.byteLength;
      if (total > maxBodyBytes) return { ok: false, response: bodyTooLarge(maxBodyBytes) };
      chunks.push(chunk);
    }
  } catch {
    return { ok: false, response: badJsonBody() };
  }
  if (total === 0) return { ok: false, response: badJsonBody() };
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(combined));
  } catch {
    return { ok: false, response: badJsonBody() };
  }
  return isRecord(parsed) ? { ok: true, value: parsed } : { ok: false, response: badJsonBody() };
}

function safeLabel(value: string, maxLength = 80): string {
  const trimmed = value.trim();
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength)}...` : trimmed;
}

function normalizeMaxBodyBytes(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw) || raw <= 0) {
    return MCP_BRIDGE_DEFAULT_MAX_BODY_BYTES;
  }
  return Math.max(1, Math.floor(raw));
}

function createBridgeAuth(): {
  issueToken(sessionId: string): string;
  revokeSession(sessionId: string): void;
  revokeAll(): void;
  authenticate(header: string | null): string | null;
} {
  const tokensBySession = new Map<string, TokenEntry>();
  const sessionByTokenHash = new Map<string, string>();
  const issueToken = (sessionId: string): string => {
    if (typeof sessionId !== 'string' || sessionId.trim() === '') {
      throw new Error('sessionId is required');
    }
    const existing = tokensBySession.get(sessionId);
    if (existing !== undefined) return existing.token;
    const token = `drj_mcp_${randomToken(24)}`;
    const hash = sha256Hex(token);
    tokensBySession.set(sessionId, { token, hash });
    sessionByTokenHash.set(hash, sessionId);
    return token;
  };
  return {
    issueToken,
    revokeSession(sessionId) {
      const existing = tokensBySession.get(sessionId);
      if (existing === undefined) return;
      tokensBySession.delete(sessionId);
      sessionByTokenHash.delete(existing.hash);
    },
    revokeAll() {
      tokensBySession.clear();
      sessionByTokenHash.clear();
    },
    authenticate(header) {
      const token = parseBearerToken(header);
      if (token === null) return null;
      const digest = sha256Hex(token);
      let matched: string | null = null;
      for (const [hash, sessionId] of sessionByTokenHash) {
        if (constantTimeEqualHex(digest, hash)) matched = sessionId;
      }
      return matched;
    },
  };
}

async function runTool(action: () => Promise<McpToolResult<unknown>>): Promise<LoopbackHttpResponse> {
  try {
    return jsonResponse(200, await action());
  } catch (error) {
    return toolFailure(
      mapErrorToMcp(error, {
        fallbackCode: 'INVALID_STATE',
        fallbackMessage: 'bridge tool request failed',
      }),
    );
  }
}

async function handleAgent(
  runtime: BridgeRuntime,
  sessionId: string,
  request: LoopbackHttpRequest,
): Promise<LoopbackHttpResponse> {
  const parsed = await readJsonObjectBody(request, runtime.maxBodyBytes);
  if (!parsed.ok) return parsed.response;
  const validated = validateAgentRequest({
    method: parsed.value['method'],
    params: parsed.value['params'],
  });
  if (!validated.ok) return toolFailure(validated.error);
  const bounded = resolveWaitTimeoutParams(validated.method, validated.params, runtime.waitPolicy);
  if (!bounded.ok) return toolFailure(bounded.error);
  return runTool(() =>
    runtime.agentDispatch.dispatch({
      sessionId,
      method: validated.method,
      params: bounded.params,
      signal: request.signal,
    }),
  );
}

function skillNotFoundResult(name: string): McpToolResult<unknown> {
  return {
    ok: false,
    error: {
      code: 'SKILL_NOT_FOUND',
      message: `unknown skill '${safeLabel(name)}'`,
      nextStep: 'Call skills list to discover available builtin and recipe skill names.',
      requiredTool: 'skill_load',
    },
  };
}

function resourceNotFoundResult(uri: string): McpToolResult<unknown> {
  return {
    ok: false,
    error: {
      code: 'SKILL_NOT_FOUND',
      message: `unknown skill resource '${safeLabel(uri)}'`,
      nextStep: 'Call skills list to discover available skill names and resources.',
      requiredTool: 'skill_load',
    },
  };
}

function skillReadUriFailure(resourceUri: string): LoopbackHttpResponse {
  const prefix = 'skill://dirijen/';
  const rest = resourceUri.startsWith(prefix) ? resourceUri.slice(prefix.length) : '';
  const slash = rest.indexOf('/');
  const candidateName = slash > 0 ? rest.slice(0, slash) : '';
  const looksLikeUnknownName =
    candidateName !== '' &&
    !isSkillName(candidateName) &&
    !rest.includes('..') &&
    !rest.includes('%') &&
    !rest.includes('\\');
  return looksLikeUnknownName
    ? toolFailure({
        code: 'SKILL_NOT_FOUND',
        message: `unknown skill resource '${safeLabel(resourceUri)}'`,
        nextStep: 'Call skills list to discover available skill names and resources.',
        requiredTool: 'skill_load',
      })
    : toolFailure({
        code: 'INVALID_STATE',
        message: 'invalid skill resource URI',
        nextStep:
          'Use a contained skill URI such as skill://dirijen/<name>/SKILL.md or references/<file>.md.',
      });
}

async function handleSkillsAction(
  runtime: BridgeRuntime,
  sessionId: string,
  action: 'list' | 'get' | 'read',
  body: Record<string, unknown>,
): Promise<LoopbackHttpResponse> {
  const rawContext = body['context'];
  if (rawContext !== undefined && !isRecord(rawContext)) {
    return toolFailure({
      code: 'INVALID_STATE',
      message: "'context' must be an object",
      nextStep: 'Omit context or pass a JSON object of rendering hints.',
    });
  }
  const hints = normalizeSkillRenderHints(rawContext);
  if (action === 'list') {
    return runTool(async () => ({
      ok: true,
      result: await runtime.skillContext.list(sessionId, hints),
    }));
  }
  if (action === 'get') {
    const name = body['name'];
    if (typeof name !== 'string' || name.trim() === '') {
      return toolFailure({
        code: 'INVALID_STATE',
        message: "'name' is required for get",
        nextStep: 'Pass a skill name from the skills list.',
      });
    }
    const skillName = name.trim();
    return runTool(async () => {
      const rendered = await runtime.skillContext.get(sessionId, skillName, hints);
      return rendered === undefined ? skillNotFoundResult(skillName) : { ok: true, result: rendered };
    });
  }
  const uri = body['uri'];
  if (typeof uri !== 'string' || uri.trim() === '') {
    return toolFailure({
      code: 'INVALID_STATE',
      message: "'uri' is required for read",
      nextStep: 'Use a skill://dirijen/<name>/SKILL.md URI from the skills list.',
    });
  }
  const resourceUri = uri.trim();
  if (parseSkillResourceUri(resourceUri) === null) return skillReadUriFailure(resourceUri);
  return runTool(async () => {
    const resource = await runtime.skillContext.read(sessionId, resourceUri, hints);
    return resource === undefined ? resourceNotFoundResult(resourceUri) : { ok: true, result: resource };
  });
}

async function handleSkills(
  runtime: BridgeRuntime,
  sessionId: string,
  request: LoopbackHttpRequest,
): Promise<LoopbackHttpResponse> {
  const parsed = await readJsonObjectBody(request, runtime.maxBodyBytes);
  if (!parsed.ok) return parsed.response;
  const action = parsed.value['action'];
  if (action !== 'list' && action !== 'get' && action !== 'read') {
    return toolFailure({
      code: 'INVALID_STATE',
      message: "action must be 'list', 'get', or 'read'",
      nextStep: 'Use skills {action:"list"} to discover available skills.',
    });
  }
  return handleSkillsAction(runtime, sessionId, action, parsed.value);
}

function pluginFailureFrom(response: unknown): McpToolResult<unknown> | null {
  if (!isRecord(response) || response['ok'] !== false) return null;
  const rawError = response['error'];
  if (!isRecord(rawError)) {
    return {
      ok: false,
      error: {
        code: 'PLUGIN_TOOL_FAILED',
        message: 'plugin tool failed',
        nextStep: 'Call plugin_guide({}) to inspect active plugin tools and retry with valid arguments.',
      },
    };
  }
  return {
    ok: false,
    error: mapErrorToMcp(rawError, {
      includeUnknownMessage: true,
      fallbackCode: 'PLUGIN_TOOL_FAILED',
      fallbackMessage: 'plugin tool failed',
    }),
  };
}

function pluginEnvelope(response: unknown): McpToolResult<unknown> {
  return pluginFailureFrom(response) ?? { ok: true, result: response };
}

interface ExecutePluginInput {
  readonly pluginDispatch: PluginDispatchPort;
  readonly sessionId: string;
  readonly body: Record<string, unknown>;
  readonly plugin: string | undefined;
  readonly workspaceId: string | undefined;
  readonly cwd: string | undefined;
  readonly signal: AbortSignal;
}
async function executePluginTool(input: ExecutePluginInput): Promise<LoopbackHttpResponse> {
  const { pluginDispatch, sessionId, body, plugin, workspaceId, cwd, signal } = input;
  const rawTool = body['tool'];
  if (typeof rawTool !== 'string' || rawTool.trim() === '') {
    return toolFailure({
      code: 'INVALID_STATE',
      message: "'tool' is required for execute",
      nextStep: 'Call plugin_guide({}) for plugins explicitly mentioned in this prompt.',
    });
  }
  const bodyArgs = body['args'];
  if (bodyArgs !== undefined && !isRecord(bodyArgs)) {
    return toolFailure({
      code: 'INVALID_STATE',
      message: "'args' must be an object",
      nextStep: 'Pass plugin tool arguments as a JSON object.',
    });
  }
  const tool = rawTool.trim();
  const args = bodyArgs !== undefined ? { ...bodyArgs } : undefined;
  return runTool(async () => {
    try {
      const response = await pluginDispatch.execute({
        ...(plugin !== undefined ? { plugin } : {}),
        tool,
        ...(args !== undefined ? { args } : {}),
        sessionId,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        ...(cwd !== undefined ? { cwd } : {}),
        signal,
      });
      return pluginEnvelope(response);
    } catch (error) {
      return {
        ok: false,
        error: mapErrorToMcp(error, {
          includeUnknownMessage: true,
          fallbackCode: 'INVALID_STATE',
          fallbackMessage: 'plugin tool failed',
        }),
      };
    }
  });
}

async function handlePlugin(
  runtime: BridgeRuntime,
  sessionId: string,
  request: LoopbackHttpRequest,
): Promise<LoopbackHttpResponse> {
  const parsed = await readJsonObjectBody(request, runtime.maxBodyBytes);
  if (!parsed.ok) return parsed.response;
  const body = parsed.value;
  const action = body['action'];
  if (action !== 'guide' && action !== 'execute') {
    return toolFailure({
      code: 'INVALID_STATE',
      message: "action must be 'guide' or 'execute'",
      nextStep: 'Use plugin_guide({}) to list plugins explicitly mentioned in this session.',
    });
  }
  const rawPlugin = body['plugin'];
  if (rawPlugin !== undefined && (typeof rawPlugin !== 'string' || rawPlugin.trim() === '')) {
    return toolFailure({
      code: 'INVALID_STATE',
      message: "'plugin' must be a non-empty string",
      nextStep: 'Omit plugin to list mentioned plugins, or pass an explicitly mentioned plugin id.',
    });
  }
  const plugin = typeof rawPlugin === 'string' ? rawPlugin.trim() : undefined;
  const pluginDispatch = runtime.pluginDispatch;
  if (pluginDispatch === undefined) {
    return toolFailure({
      code: 'PLUGINS_UNAVAILABLE',
      message: 'plugin tools are not available in this host',
      nextStep: 'Continue with coordination/recall tools; plugin tools require a host with plugins enabled.',
    });
  }
  const cwd = await runtime.resolvePluginCwd(sessionId);
  if (action === 'guide') {
    return runTool(async () => {
      const response = await pluginDispatch.guide({
        ...(plugin !== undefined ? { plugin } : {}),
        sessionId,
        ...(cwd !== undefined ? { cwd } : {}),
      });
      return pluginEnvelope(response);
    });
  }
  const workspaceId = await runtime.resolvePluginWorkspaceId(sessionId);
  return executePluginTool({
    pluginDispatch,
    sessionId,
    body,
    plugin,
    workspaceId,
    cwd,
    signal: request.signal,
  });
}

function routeFor(method: string, pathname: string): 'health' | 'agent' | 'skills' | 'plugin' | null {
  if (method === 'GET' && pathname === MCP_BRIDGE_ROUTES.health) return 'health';
  if (method !== 'POST') return null;
  if (pathname === MCP_BRIDGE_ROUTES.agent) return 'agent';
  if (pathname === MCP_BRIDGE_ROUTES.skills) return 'skills';
  if (pathname === MCP_BRIDGE_ROUTES.plugin) return 'plugin';
  return null;
}

async function handleBridgeRequest(
  runtime: BridgeRuntime,
  request: LoopbackHttpRequest,
): Promise<LoopbackHttpResponse> {
  const route = routeFor(request.method, new URL(request.url).pathname);
  if (route === 'health') return jsonResponse(200, { ok: true });
  if (route === null) return toolFailure({ code: 'NOT_FOUND', message: 'not found' }, 404);
  const sessionId = runtime.authenticate(request.headers.get('authorization'));
  if (sessionId === null) {
    return toolFailure({ code: 'UNAUTHORISED', message: 'invalid or missing bearer token' }, 401);
  }
  try {
    switch (route) {
      case 'agent':
        return await handleAgent(runtime, sessionId, request);
      case 'skills':
        return await handleSkills(runtime, sessionId, request);
      case 'plugin':
        return await handlePlugin(runtime, sessionId, request);
    }
  } catch (error) {
    runtime.onError?.(sanitizeErrorMessage(error instanceof Error ? error.message : 'bridge error'));
    return toolFailure({
      code: 'INVALID_STATE',
      message: 'bridge request failed',
      nextStep: 'Retry the request; if it persists, inspect host diagnostics.',
    });
  }
}

export function startMcpBridge(options: StartMcpBridgeOptions): Promise<McpBridge> {
  const { service } = options;
  const skillContext =
    options.skillContext ??
    createSkillContext({
      service,
      ...(options.disabledSkills !== undefined ? { disabledSkills: options.disabledSkills } : {}),
    });
  const agentDispatch =
    options.agentDispatch ??
    createCoordAgentDispatcher({
      service,
      ...(options.now !== undefined ? { now: options.now } : {}),
      ...(options.defaultWaitTimeoutMs !== undefined
        ? { defaultWaitTimeoutMs: options.defaultWaitTimeoutMs }
        : {}),
      ...(options.maxWaitTimeoutMs !== undefined ? { maxWaitTimeoutMs: options.maxWaitTimeoutMs } : {}),
      ...(options.resolveSessionCwd !== undefined ? { resolveSessionCwd: options.resolveSessionCwd } : {}),
      ...(options.onError !== undefined ? { onError: options.onError } : {}),
    });
  const auth = createBridgeAuth();
  const resolveOptString = async (
    resolver: ((sessionId: string) => Promise<string | undefined> | string | undefined) | undefined,
    sessionId: string,
    fallback?: () => string | undefined,
  ): Promise<string | undefined> => {
    if (resolver !== undefined) {
      try {
        const resolved = await resolver(sessionId);
        if (typeof resolved === 'string' && resolved !== '') return resolved;
      } catch {
        // Optional host lookup failed; use fallback when provided.
      }
    }
    return fallback?.();
  };
  const resolvePluginCwd = (sessionId: string) =>
    resolveOptString(
      options.resolveSessionCwd,
      sessionId,
      () => service.store.getParticipantBySessionId(sessionId)?.cwd,
    );
  const resolvePluginWorkspaceId = (sessionId: string) =>
    resolveOptString(options.resolveSessionWorkspaceId, sessionId);
  const runtime: BridgeRuntime = {
    skillContext,
    agentDispatch,
    ...(options.pluginDispatch !== undefined ? { pluginDispatch: options.pluginDispatch } : {}),
    maxBodyBytes: normalizeMaxBodyBytes(options.maxBodyBytes),
    waitPolicy: {
      ...(options.defaultWaitTimeoutMs !== undefined
        ? { defaultWaitTimeoutMs: options.defaultWaitTimeoutMs }
        : {}),
      ...(options.maxWaitTimeoutMs !== undefined ? { maxWaitTimeoutMs: options.maxWaitTimeoutMs } : {}),
    },
    resolvePluginCwd,
    resolvePluginWorkspaceId,
    authenticate: auth.authenticate,
    ...(options.onError !== undefined ? { onError: options.onError } : {}),
  };
  const handler = (request: LoopbackHttpRequest): Promise<LoopbackHttpResponse> =>
    handleBridgeRequest(runtime, request);

  return startLoopbackHttpServer({ host: '127.0.0.1', port: 0, handler }).then((server) => {
    let closed = false;
    return {
      url: server.url,
      host: server.host,
      port: server.port,
      skillContext,
      issueToken: auth.issueToken,
      revokeSession: auth.revokeSession,
      revokeAll: auth.revokeAll,
      close(): Promise<void> {
        if (closed) return server.close();
        closed = true;
        auth.revokeAll();
        return server.close();
      },
    };
  });
}
