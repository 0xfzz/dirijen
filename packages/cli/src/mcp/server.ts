/**
 * Reusable MCP JSON-RPC server core + newline-delimited stdio session runner.
 *
 * Supports initialize, ping, tools/list, tools/call, resources/list,
 * resources/read, skills/list, skills/get, cancellation notifications, bounded
 * output, structured `isError` tool payloads, and strict skill resource
 * containment. No secrets, stacks, or host paths are echoed in errors.
 */
import { APP_VERSION } from '@dirijen/platform/config';
import { parseSkillResourceUri } from '@dirijen/runtime';
import { buildInputSchema, type McpToolSpec, toolSpecFor, validateToolArguments } from './operations.ts';
import {
  DEFAULT_PROTOCOL_VERSION,
  formatTextToolResult,
  isPlainRecord,
  JSON_RPC_INTERNAL_ERROR,
  JSON_RPC_INVALID_PARAMS,
  JSON_RPC_INVALID_REQUEST,
  JSON_RPC_METHOD_NOT_FOUND,
  type JsonRpcId,
  type JsonRpcRequest,
  jsonRpcError,
  jsonRpcResult,
  MAX_TOOL_OUTPUT_BYTES,
  type McpToolContext,
  McpToolError,
  type McpToolHandler,
  type ParsedRpcMessage,
  parseJsonRpcLine,
  requestIdKey,
  SKILLS_CACHE_SCOPE,
  SKILLS_EXTENSION_ID,
  SKILLS_RESULT_TTL_MS,
  serializeRpcMessage,
  toolErrorResult,
  toToolErrorPayload,
} from './protocol.ts';
import { type SkillsService, skillGetResult, skillListResult } from './skills.ts';

export const DEFAULT_MCP_MAX_FRAME_BYTES = 1024 * 1024;
export const DEFAULT_MCP_MAX_CONCURRENT_REQUESTS = 8;
export const DEFAULT_MCP_MAX_PENDING_REQUESTS = 32;

export interface RegisteredMcpTool {
  readonly spec: McpToolSpec;
  readonly handler: McpToolHandler;
}

export type ToolDescriptionResolver = (
  context: McpToolContext,
) => Promise<ReadonlyMap<string, string>> | ReadonlyMap<string, string>;

export interface McpServerOptions {
  readonly serverName?: string;
  readonly serverVersion?: string;
  readonly tools: readonly RegisteredMcpTool[];
  readonly skills?: SkillsService;
  /** Optional per-request dynamic descriptions overlaid during `tools/list`. */
  readonly resolveToolDescriptions?: ToolDescriptionResolver;
  /** Explicit capabilities override (legacy recall alias uses tool-only). */
  readonly capabilities?: Readonly<Record<string, unknown>>;
  readonly maxOutputBytes?: number;
  /** Maximum UTF-8 bytes accepted in one JSON-RPC frame. Default 1 MiB. */
  readonly maxFrameBytes?: number;
  readonly onClose?: () => Promise<void> | void;
}

export interface McpServer {
  readonly serverName: string;
  readonly toolNames: readonly string[];
  handleMessage(
    raw: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<Record<string, unknown> | null>;
  handleLine(raw: string, options?: { readonly signal?: AbortSignal }): Promise<string | null>;
  handleParsedRequest(request: JsonRpcRequest, context: McpToolContext): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

interface ServerInternals {
  readonly serverName: string;
  readonly serverVersion: string;
  readonly tools: ReadonlyMap<string, RegisteredMcpTool>;
  readonly toolOrder: readonly RegisteredMcpTool[];
  readonly skills: SkillsService | undefined;
  readonly resolveToolDescriptions: ToolDescriptionResolver | undefined;
  readonly capabilities: Readonly<Record<string, unknown>>;
  readonly maxOutputBytes: number;
  readonly maxFrameBytes: number;
  readonly onClose: (() => Promise<void> | void) | undefined;
}

function positiveBound(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.floor(value));
}

function nonNegativeBound(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

function frameLimitError(maxFrameBytes: number): Record<string, unknown> {
  return jsonRpcError(null, JSON_RPC_INVALID_REQUEST, `JSON-RPC frame exceeds ${maxFrameBytes} UTF-8 bytes`);
}

function concurrencyLimitError(id: JsonRpcId, maxPendingRequests: number): Record<string, unknown> {
  return jsonRpcError(
    id,
    JSON_RPC_INVALID_REQUEST,
    `request queue exceeds ${maxPendingRequests} pending requests`,
  );
}

function buildCapabilities(
  options: McpServerOptions,
  skills: SkillsService | undefined,
): Readonly<Record<string, unknown>> {
  if (options.capabilities !== undefined) return options.capabilities;
  if (skills === undefined) return { tools: {} };
  return {
    tools: {},
    resources: {},
    extensions: {
      [SKILLS_EXTENSION_ID]: { directoryRead: false },
    },
  };
}

function normalizeArgs(raw: unknown): Record<string, unknown> {
  if (raw === undefined) return {};
  if (isPlainRecord(raw)) return raw;
  throw new McpToolError('INVALID_PARAMS', 'tools/call arguments must be a JSON object');
}

function toolErrorResponse(
  error: unknown,
  maxOutputBytes: number,
  fallbackCode: string,
): Record<string, unknown> {
  return toolErrorResult(toToolErrorPayload(error, fallbackCode), maxOutputBytes);
}

async function callTool(
  internals: ServerInternals,
  params: unknown,
  context: McpToolContext,
): Promise<Record<string, unknown>> {
  const record = isPlainRecord(params) ? params : {};
  const name = typeof record['name'] === 'string' ? record['name'] : '';
  const tool = internals.tools.get(name);
  if (tool === undefined) {
    return toolErrorResult(
      { code: 'UNKNOWN_TOOL', message: `unknown tool '${name}'` },
      internals.maxOutputBytes,
    );
  }
  try {
    const args = normalizeArgs(record['arguments']);
    const validation = validateToolArguments(name, args);
    if (!validation.ok) throw new McpToolError(validation.code, validation.message);
    const result = await tool.handler(args, context);
    return formatTextToolResult(JSON.stringify(result ?? null, null, 2), false, internals.maxOutputBytes);
  } catch (error) {
    return toolErrorResponse(error, internals.maxOutputBytes, 'INVALID_PARAMS');
  }
}

function stringParam(params: unknown, key: string): string | undefined {
  if (!isPlainRecord(params)) return undefined;
  const value = params[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function rpcErrorFrom(error: unknown, id: JsonRpcId, fallbackMessage: string): Record<string, unknown> {
  const payload = toToolErrorPayload(error, 'INTERNAL_ERROR');
  return jsonRpcError(
    id,
    JSON_RPC_INTERNAL_ERROR,
    payload.code === 'INTERNAL_ERROR' ? fallbackMessage : `${payload.code}: ${payload.message}`,
  );
}

async function handleSkillsList(internals: ServerInternals, id: JsonRpcId): Promise<Record<string, unknown>> {
  if (internals.skills === undefined) {
    return jsonRpcError(id, JSON_RPC_METHOD_NOT_FOUND, 'method not found: skills/list');
  }
  try {
    const entries = await internals.skills.listEntries();
    return jsonRpcResult(id, skillListResult(entries));
  } catch (error) {
    return rpcErrorFrom(error, id, 'skills/list failed');
  }
}

async function handleSkillsGet(
  internals: ServerInternals,
  id: JsonRpcId,
  params: unknown,
): Promise<Record<string, unknown>> {
  if (internals.skills === undefined) {
    return jsonRpcError(id, JSON_RPC_METHOD_NOT_FOUND, 'method not found: skills/get');
  }
  const uri = stringParam(params, 'uri');
  const name = stringParam(params, 'name');
  if (uri === undefined && name === undefined) {
    return jsonRpcError(id, JSON_RPC_INVALID_PARAMS, "skills/get requires 'uri' or 'name'");
  }
  try {
    const entry = await internals.skills.getEntry(uri ?? name ?? '');
    if (entry === undefined) {
      return jsonRpcError(id, JSON_RPC_INVALID_PARAMS, 'unknown skill');
    }
    return jsonRpcResult(id, skillGetResult(entry));
  } catch (error) {
    return rpcErrorFrom(error, id, 'skills/get failed');
  }
}

async function handleResourcesList(
  internals: ServerInternals,
  id: JsonRpcId,
): Promise<Record<string, unknown>> {
  if (internals.skills === undefined) {
    return jsonRpcResult(id, { resources: [] });
  }
  try {
    const descriptors = await internals.skills.resourceDescriptors();
    return jsonRpcResult(id, {
      resources: descriptors.map((descriptor) => ({
        uri: descriptor.uri,
        name: descriptor.path,
        mimeType: descriptor.mimeType,
      })),
    });
  } catch (error) {
    return rpcErrorFrom(error, id, 'resources/list failed');
  }
}

async function handleResourcesRead(
  internals: ServerInternals,
  id: JsonRpcId,
  params: unknown,
): Promise<Record<string, unknown>> {
  const uri = stringParam(params, 'uri');
  if (uri === undefined) {
    return jsonRpcError(id, JSON_RPC_INVALID_PARAMS, "resources/read requires 'uri'");
  }
  if (parseSkillResourceUri(uri) === null) {
    return jsonRpcError(id, JSON_RPC_INVALID_PARAMS, 'invalid skill resource URI');
  }
  if (internals.skills === undefined) {
    return jsonRpcError(id, JSON_RPC_INVALID_PARAMS, 'unknown skill resource');
  }
  try {
    const resource = await internals.skills.readResource(uri);
    if (resource === undefined) {
      return jsonRpcError(id, JSON_RPC_INVALID_PARAMS, `unknown skill resource '${uri}'`);
    }
    return jsonRpcResult(id, {
      resultType: 'complete',
      contents: [{ uri: resource.uri, mimeType: 'text/markdown', text: resource.content }],
      ttlMs: SKILLS_RESULT_TTL_MS,
      cacheScope: resource.name.startsWith('dirijen-recipe-') ? 'private' : SKILLS_CACHE_SCOPE,
    });
  } catch (error) {
    return rpcErrorFrom(error, id, 'resources/read failed');
  }
}

async function dispatchRequest(
  internals: ServerInternals,
  request: JsonRpcRequest,
  context: McpToolContext,
): Promise<Record<string, unknown>> {
  const { id, method, params } = request;
  if (method === 'initialize') {
    const requestedVersion =
      isPlainRecord(params) && typeof params['protocolVersion'] === 'string'
        ? params['protocolVersion']
        : DEFAULT_PROTOCOL_VERSION;
    return jsonRpcResult(id, {
      protocolVersion: requestedVersion,
      capabilities: internals.capabilities,
      serverInfo: { name: internals.serverName, version: internals.serverVersion },
    });
  }
  if (method === 'ping') return jsonRpcResult(id, {});
  if (method === 'tools/list') {
    let overrides: ReadonlyMap<string, string> | undefined;
    if (internals.resolveToolDescriptions !== undefined) {
      try {
        overrides = await internals.resolveToolDescriptions(context);
      } catch {
        overrides = undefined;
      }
    }
    return jsonRpcResult(id, {
      tools: internals.toolOrder.map((tool) => ({
        name: tool.spec.name,
        description: overrides?.get(tool.spec.name) ?? tool.spec.description,
        inputSchema: buildInputSchema(tool.spec),
      })),
    });
  }
  if (method === 'tools/call') return jsonRpcResult(id, await callTool(internals, params, context));
  if (method === 'resources/list') return handleResourcesList(internals, id);
  if (method === 'resources/read') return handleResourcesRead(internals, id, params);
  if (method === 'skills/list') return handleSkillsList(internals, id);
  if (method === 'skills/get') return handleSkillsGet(internals, id, params);
  return jsonRpcError(id, JSON_RPC_METHOD_NOT_FOUND, `method not found: ${method}`);
}

function buildInternals(options: McpServerOptions): ServerInternals {
  const tools = new Map<string, RegisteredMcpTool>();
  for (const tool of options.tools) {
    if (tools.has(tool.spec.name)) {
      throw new Error(`duplicate MCP tool '${tool.spec.name}'`);
    }
    tools.set(tool.spec.name, tool);
  }
  const skills = options.skills;
  return {
    serverName: options.serverName ?? 'dirijen',
    serverVersion: options.serverVersion ?? APP_VERSION,
    tools,
    toolOrder: [...options.tools],
    skills,
    resolveToolDescriptions: options.resolveToolDescriptions,
    capabilities: buildCapabilities(options, skills),
    maxOutputBytes: options.maxOutputBytes ?? MAX_TOOL_OUTPUT_BYTES,
    maxFrameBytes: positiveBound(options.maxFrameBytes, DEFAULT_MCP_MAX_FRAME_BYTES),
    onClose: options.onClose,
  };
}

export function createMcpServer(options: McpServerOptions): McpServer {
  const internals = buildInternals(options);
  let closePromise: Promise<void> | null = null;

  const handleRequest = async (
    request: JsonRpcRequest,
    context: McpToolContext,
  ): Promise<Record<string, unknown>> => {
    try {
      return await dispatchRequest(internals, request, context);
    } catch {
      return jsonRpcError(request.id, JSON_RPC_INTERNAL_ERROR, 'internal error');
    }
  };

  const handleMessage = async (
    raw: string,
    messageOptions: { readonly signal?: AbortSignal } = {},
  ): Promise<Record<string, unknown> | null> => {
    if (new TextEncoder().encode(raw).length > internals.maxFrameBytes) {
      return frameLimitError(internals.maxFrameBytes);
    }
    const parsed: ParsedRpcMessage = parseJsonRpcLine(raw);
    if (parsed.kind === 'parse_error') return parsed.response;
    if (parsed.kind === 'notification') return null;
    const signal = messageOptions.signal ?? new AbortController().signal;
    return handleRequest(parsed.request, { signal });
  };

  return {
    serverName: internals.serverName,
    toolNames: internals.toolOrder.map((tool) => tool.spec.name),
    handleMessage,
    async handleLine(raw, lineOptions = {}) {
      const response = await handleMessage(raw, lineOptions);
      return response === null ? null : serializeRpcMessage(response);
    },
    handleParsedRequest: handleRequest,
    close() {
      closePromise ??= Promise.resolve(internals.onClose?.()).then(() => undefined);
      return closePromise;
    },
  };
}

export interface StdioStreams {
  readonly input?: NodeJS.ReadableStream;
  readonly output?: NodeJS.WritableStream;
}

export interface RunStdioOptions {
  readonly signal?: AbortSignal;
  readonly streams?: StdioStreams;
  /** Maximum UTF-8 bytes in one input frame. Default 1 MiB. */
  readonly maxFrameBytes?: number;
  /** Maximum concurrently executing requests. Default 8. */
  readonly maxConcurrentRequests?: number;
  /** Maximum queued requests behind active execution. Default 32. */
  readonly maxPendingRequests?: number;
}

function linkAbort(parent: AbortSignal | undefined, target: AbortController): () => void {
  if (parent === undefined) return () => undefined;
  if (parent.aborted) {
    target.abort();
    return () => undefined;
  }
  const listener = (): void => target.abort();
  parent.addEventListener('abort', listener, { once: true });
  return () => parent.removeEventListener('abort', listener);
}

function cancelPending(pending: ReadonlyMap<string, AbortController>, params: unknown): void {
  if (!isPlainRecord(params) || !Object.hasOwn(params, 'requestId')) return;
  const raw = params['requestId'];
  if (typeof raw !== 'string' && typeof raw !== 'number' && raw !== null) return;
  const controller = pending.get(requestIdKey(raw));
  if (controller !== undefined) controller.abort('cancelled');
}

type StdioFrame =
  | { readonly kind: 'line'; readonly line: string }
  | { readonly kind: 'error'; readonly response: Record<string, unknown> };

interface StdioFrameBuffer {
  buffer: string;
  discardingOversizedFrame: boolean;
}

function continueAfterOversizedFrame(state: StdioFrameBuffer, text: string): string {
  if (!state.discardingOversizedFrame) return text;
  const newline = text.indexOf('\n');
  if (newline < 0) return '';
  state.discardingOversizedFrame = false;
  return text.slice(newline + 1);
}

function takeCompleteStdioFrames(state: StdioFrameBuffer, maxFrameBytes: number): StdioFrame[] {
  const encoder = new TextEncoder();
  const frames: StdioFrame[] = [];
  for (;;) {
    const newline = state.buffer.indexOf('\n');
    if (newline < 0) break;
    const rawLine = state.buffer.slice(0, newline);
    state.buffer = state.buffer.slice(newline + 1);
    if (encoder.encode(rawLine).length > maxFrameBytes) {
      frames.push({ kind: 'error', response: frameLimitError(maxFrameBytes) });
      continue;
    }
    frames.push({ kind: 'line', line: rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine });
  }
  return frames;
}

function takeBufferedStdioFrames(
  state: StdioFrameBuffer,
  chunkText: string,
  maxFrameBytes: number,
): StdioFrame[] {
  const text = continueAfterOversizedFrame(state, chunkText);
  if (state.discardingOversizedFrame) return [];
  state.buffer += text;
  const frames = takeCompleteStdioFrames(state, maxFrameBytes);
  if (new TextEncoder().encode(state.buffer).length > maxFrameBytes) {
    state.buffer = '';
    state.discardingOversizedFrame = true;
    frames.push({ kind: 'error', response: frameLimitError(maxFrameBytes) });
  }
  return frames;
}

function takeFinalStdioFrame(state: StdioFrameBuffer, maxFrameBytes: number): StdioFrame | null {
  if (state.discardingOversizedFrame || state.buffer === '') return null;
  if (new TextEncoder().encode(state.buffer).length > maxFrameBytes) {
    return { kind: 'error', response: frameLimitError(maxFrameBytes) };
  }
  return {
    kind: 'line',
    line: state.buffer.endsWith('\r') ? state.buffer.slice(0, -1) : state.buffer,
  };
}

async function* readStdioFrames(
  input: NodeJS.ReadableStream | AsyncIterable<Uint8Array | string>,
  maxFrameBytes: number,
): AsyncGenerator<StdioFrame> {
  const decoder = new TextDecoder();
  const state: StdioFrameBuffer = { buffer: '', discardingOversizedFrame: false };
  for await (const chunk of input as AsyncIterable<Uint8Array | string>) {
    const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    for (const frame of takeBufferedStdioFrames(state, text, maxFrameBytes)) yield frame;
  }
  state.buffer += decoder.decode();
  const finalFrame = takeFinalStdioFrame(state, maxFrameBytes);
  if (finalFrame !== null) yield finalFrame;
}

interface ScheduledRequest {
  readonly request: JsonRpcRequest;
  readonly controller: AbortController;
  readonly key: string;
  readonly unlinkRequestRoot: () => void;
}

interface RequestLoad {
  readonly activeRequests: number;
  readonly queuedRequests: number;
  readonly maxConcurrentRequests: number;
  readonly maxPendingRequests: number;
}

type RequestAdmission =
  | { readonly kind: 'admitted'; readonly scheduled: ScheduledRequest }
  | { readonly kind: 'overloaded'; readonly response: Record<string, unknown> };

/** Admit only work within the configured active and queued bounds; unlink rejected listeners. */
function admitStdioRequest(
  request: JsonRpcRequest,
  rootSignal: AbortSignal,
  load: RequestLoad,
): RequestAdmission {
  const controller = new AbortController();
  const scheduled: ScheduledRequest = {
    request,
    controller,
    key: requestIdKey(request.id),
    unlinkRequestRoot: linkAbort(rootSignal, controller),
  };
  if (load.activeRequests >= load.maxConcurrentRequests && load.queuedRequests >= load.maxPendingRequests) {
    scheduled.unlinkRequestRoot();
    return {
      kind: 'overloaded',
      response: concurrencyLimitError(request.id, load.maxPendingRequests),
    };
  }
  return { kind: 'admitted', scheduled };
}

/** Run newline-delimited JSON-RPC over streams with MCP cancellation support. */
export async function runMcpStdio(server: McpServer, options: RunStdioOptions = {}): Promise<void> {
  const input = options.streams?.input ?? process.stdin;
  const output = options.streams?.output ?? process.stdout;
  const maxFrameBytes = positiveBound(options.maxFrameBytes, DEFAULT_MCP_MAX_FRAME_BYTES);
  const maxConcurrentRequests = positiveBound(
    options.maxConcurrentRequests,
    DEFAULT_MCP_MAX_CONCURRENT_REQUESTS,
  );
  const maxPendingRequests = nonNegativeBound(options.maxPendingRequests, DEFAULT_MCP_MAX_PENDING_REQUESTS);
  const root = new AbortController();
  const unlinkRoot = linkAbort(options.signal, root);
  const pending = new Map<string, AbortController>();
  const queued: ScheduledRequest[] = [];
  const inflight = new Set<Promise<void>>();
  let activeRequests = 0;
  let stopping = false;
  const write = (response: Record<string, unknown>): void => {
    try {
      output.write(`${serializeRpcMessage(response)}\n`);
    } catch {
      // Output closed; nothing else to deliver.
    }
  };

  const settleScheduled = (scheduled: ScheduledRequest): void => {
    scheduled.unlinkRequestRoot();
    if (pending.get(scheduled.key) === scheduled.controller) pending.delete(scheduled.key);
  };
  const drainQueued = (): void => {
    if (stopping) return;
    while (activeRequests < maxConcurrentRequests && queued.length > 0) {
      const scheduled = queued.shift();
      if (scheduled === undefined) return;
      activeRequests += 1;
      const runTask = async (): Promise<void> => {
        try {
          if (scheduled.controller.signal.aborted) return;
          const response = await server.handleParsedRequest(scheduled.request, {
            signal: scheduled.controller.signal,
          });
          write(response);
        } catch {
          write(jsonRpcError(scheduled.request.id, JSON_RPC_INTERNAL_ERROR, 'internal error'));
        } finally {
          settleScheduled(scheduled);
        }
      };
      const task = runTask();
      inflight.add(task);
      void task.then(
        () => {
          inflight.delete(task);
          activeRequests -= 1;
          drainQueued();
        },
        () => {
          inflight.delete(task);
          activeRequests -= 1;
          drainQueued();
        },
      );
    }
  };

  try {
    for await (const frame of readStdioFrames(input, maxFrameBytes)) {
      if (frame.kind === 'error') {
        write(frame.response);
        continue;
      }
      const line = frame.line;
      if (line.trim() === '') continue;
      const parsed = parseJsonRpcLine(line);
      if (parsed.kind === 'parse_error') {
        write(parsed.response);
        continue;
      }
      if (parsed.kind === 'notification') {
        if (parsed.notification.method === 'notifications/cancelled') {
          cancelPending(pending, parsed.notification.params);
        }
        continue;
      }
      const admission = admitStdioRequest(parsed.request, root.signal, {
        activeRequests,
        queuedRequests: queued.length,
        maxConcurrentRequests,
        maxPendingRequests,
      });
      if (admission.kind === 'overloaded') {
        write(admission.response);
        continue;
      }
      const scheduled = admission.scheduled;
      pending.set(scheduled.key, scheduled.controller);
      queued.push(scheduled);
      drainQueued();
    }
  } finally {
    stopping = true;
    root.abort('shutdown');
    for (const controller of pending.values()) controller.abort('shutdown');
    for (const scheduled of queued) settleScheduled(scheduled);
    queued.length = 0;
    await Promise.allSettled([...inflight]);
    unlinkRoot();
    await server.close();
  }
}

// Re-exported for tests/embedding hosts that size output limits explicitly.
// Keep the direct spec lookup available for composition helpers.
export { MAX_TOOL_OUTPUT_BYTES, SKILLS_CACHE_SCOPE, SKILLS_RESULT_TTL_MS, toolSpecFor };
