/**
 * Coordination MCP tools (`agent_*`) mapped 1:1 through the declarative
 * operation catalog to broker methods over the host bridge.
 *
 * Bounded waits (`agent_wait`, `agent_ask`, `agent_inbox --wait`,
 * `agent_channel read --wait`) always send an explicit capped `timeoutMs` and
 * map expiry to a structured `timed_out` tool error; cancellation aborts the
 * bridge fetch and maps to `cancelled`.
 */
import type { BridgeClient } from './bridge-client.ts';
import {
  BROKER_METHOD_BINDINGS,
  type McpToolSpec,
  type ToolActionSpec,
  toolSpecFor,
  toolsForFamily,
} from './operations.ts';
import { isPlainRecord, McpToolError, type McpToolHandler } from './protocol.ts';

export const DEFAULT_WAIT_TIMEOUT_MS = 25_000;
export const MAX_WAIT_TIMEOUT_MS = 60_000;
const WAIT_HTTP_GRACE_MS = 1_500;

export interface AgentToolOptions {
  readonly bridge: BridgeClient;
  readonly defaultWaitTimeoutMs?: number;
  readonly maxWaitTimeoutMs?: number;
}

export interface RegisteredAgentTool {
  readonly spec: McpToolSpec;
  readonly handler: McpToolHandler;
}

function pick(
  args: Record<string, unknown>,
  keys: readonly string[],
  exclude?: ReadonlySet<string>,
): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  for (const key of keys) {
    if (exclude?.has(key) === true) continue;
    if (!Object.hasOwn(args, key) || args[key] === undefined) continue;
    params[key] = args[key];
  }
  return params;
}

function waitTimeout(args: Record<string, unknown>, fallback: number, max: number): number {
  const raw = args['timeoutMs'];
  if (raw === undefined) return Math.min(fallback, max);
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
    throw new McpToolError('INVALID_PARAMS', 'timeoutMs must be a non-negative integer');
  }
  return Math.min(raw, max);
}

function timedOut(message: string): McpToolError {
  return new McpToolError('timed_out', message, {
    nextStep:
      'Inspect agent_status/agent_inbox, then end your turn (rely on wakeup) or make one new bounded wait.',
  });
}

function assertWaitResult(result: unknown, timeoutMs: number): unknown {
  if (result === null) throw timedOut(`wait timed out after ${timeoutMs}ms`);
  if (isPlainRecord(result) && result['settled'] === false) {
    throw timedOut(`wait timed out after ${timeoutMs}ms`);
  }
  return result;
}

function messageIdOf(result: unknown): string {
  if (isPlainRecord(result) && typeof result['id'] === 'string' && result['id'] !== '') {
    return result['id'];
  }
  throw new McpToolError('BRIDGE_PROTOCOL_ERROR', 'messages.send did not return a message id');
}

function nonEmptyArg(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new McpToolError('INVALID_PARAMS', `${key} must be a non-empty string`);
  }
  return value;
}

function channelAddressOf(args: Record<string, unknown>): string {
  const channel = nonEmptyArg(args, 'channel').trim();
  return channel.startsWith('channel:') ? channel : `channel:${channel}`;
}

function actionSpecFor(spec: McpToolSpec, args: Record<string, unknown>): ToolActionSpec | undefined {
  if (spec.actionParam === undefined) return undefined;
  const raw = args[spec.actionParam];
  const action = typeof raw === 'string' ? raw : spec.defaultAction;
  return spec.actions?.find((branch) => branch.action === action);
}

function createBrokerHandler(options: AgentToolOptions, spec: McpToolSpec): McpToolHandler {
  return async (args, context) => {
    const branch = actionSpecFor(spec, args);
    const binding = BROKER_METHOD_BINDINGS.find(
      (candidate) =>
        candidate.tool === spec.name &&
        (spec.actionParam === undefined || candidate.action === branch?.action),
    );
    const method = branch?.method ?? binding?.method;
    if (method === undefined) {
      throw new McpToolError('INVALID_PARAMS', `invalid ${spec.actionParam ?? 'action'} for ${spec.name}`);
    }
    const keys = branch !== undefined ? branch.allowed : spec.params.map((param) => param.name);
    const exclude = spec.actionParam !== undefined ? new Set([spec.actionParam]) : undefined;
    const params = pick(args, keys, exclude);
    return options.bridge.callAgent(method, params, { signal: context.signal });
  };
}

function createWaitHandler(options: AgentToolOptions, spec: McpToolSpec): McpToolHandler {
  return async (args, context) => {
    const max = options.maxWaitTimeoutMs ?? MAX_WAIT_TIMEOUT_MS;
    const fallback = options.defaultWaitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
    const timeoutMs = waitTimeout(args, fallback, max);
    const params = {
      ...pick(
        args,
        spec.params.map((param) => param.name),
        new Set(['timeoutMs']),
      ),
      timeoutMs,
    };
    const result = await options.bridge.callAgent('wait', params, {
      signal: context.signal,
      timeoutMs: timeoutMs + WAIT_HTTP_GRACE_MS,
    });
    return assertWaitResult(result, timeoutMs);
  };
}

function createAskHandler(options: AgentToolOptions): McpToolHandler {
  return async (args, context) => {
    const kind = args['kind'] === 'escalation' ? 'escalation' : 'question';
    const to = typeof args['to'] === 'string' && args['to'].trim() !== '' ? args['to'] : 'parent';
    const body = nonEmptyArg(args, 'body');
    const sendParams: Record<string, unknown> = {
      to,
      kind,
      body,
      ...pick(args, ['options', 'threadId']),
    };
    const message = await options.bridge.callAgent('messages.send', sendParams, {
      signal: context.signal,
    });
    if (args['noWait'] === true) return { message };
    const max = options.maxWaitTimeoutMs ?? MAX_WAIT_TIMEOUT_MS;
    const fallback = options.defaultWaitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
    const timeoutMs = waitTimeout(args, fallback, max);
    const sentMessageId = messageIdOf(message);
    const answer = await options.bridge.callAgent(
      'messages.wait',
      { kind: ['answer'], replyToId: sentMessageId, timeoutMs },
      { signal: context.signal, timeoutMs: timeoutMs + WAIT_HTTP_GRACE_MS },
    );
    if (answer === null) {
      throw timedOut(
        `no answer arrived within ${timeoutMs}ms (question messageId: ${sentMessageId ?? 'unknown'})`,
      );
    }
    return { message, answer };
  };
}

function createInboxHandler(options: AgentToolOptions): McpToolHandler {
  return async (args, context) => {
    const spec = toolSpecFor('agent_inbox');
    const keys = spec?.params.map((param) => param.name) ?? Object.keys(args);
    if (args['wait'] === true) {
      const max = options.maxWaitTimeoutMs ?? MAX_WAIT_TIMEOUT_MS;
      const fallback = options.defaultWaitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
      const timeoutMs = waitTimeout(args, fallback, max);
      const waitParams = {
        ...pick(args, keys, new Set(['wait', 'timeoutMs', 'status', 'limit', 'markDelivered'])),
        timeoutMs,
      };
      const result = await options.bridge.callAgent('messages.wait', waitParams, {
        signal: context.signal,
        timeoutMs: timeoutMs + WAIT_HTTP_GRACE_MS,
      });
      return assertWaitResult(result, timeoutMs);
    }
    const params = pick(args, keys, new Set(['wait', 'timeoutMs']));
    return options.bridge.callAgent('messages.inbox', params, { signal: context.signal });
  };
}

function channelPost(
  options: AgentToolOptions,
  args: Record<string, unknown>,
  context: { readonly signal: AbortSignal },
): Promise<unknown> {
  const body = nonEmptyArg(args, 'body');
  const kind = typeof args['kind'] === 'string' ? args['kind'] : 'notice';
  const params: Record<string, unknown> = {
    to: channelAddressOf(args),
    kind,
    body,
    wake: false,
    ...pick(args, ['threadId', 'meta']),
  };
  return options.bridge.callAgent('messages.send', params, { signal: context.signal });
}

async function channelRead(
  options: AgentToolOptions,
  args: Record<string, unknown>,
  context: { readonly signal: AbortSignal },
): Promise<unknown> {
  const to = channelAddressOf(args);
  if (args['wait'] === true) {
    const max = options.maxWaitTimeoutMs ?? MAX_WAIT_TIMEOUT_MS;
    const fallback = options.defaultWaitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
    const timeoutMs = waitTimeout(args, fallback, max);
    const waitParams = { to, ...pick(args, ['afterSeq', 'threadId']), timeoutMs };
    const result = await options.bridge.callAgent('messages.wait', waitParams, {
      signal: context.signal,
      timeoutMs: timeoutMs + WAIT_HTTP_GRACE_MS,
    });
    return assertWaitResult(result, timeoutMs);
  }
  const params = { to, ...pick(args, ['afterSeq', 'limit', 'threadId']) };
  return options.bridge.callAgent('messages.inbox', params, { signal: context.signal });
}

function createChannelHandler(options: AgentToolOptions): McpToolHandler {
  return async (args, context) => {
    const action = args['action'];
    if (action === 'post') return channelPost(options, args, context);
    if (action === 'read') return channelRead(options, args, context);
    throw new McpToolError('INVALID_PARAMS', "agent_channel requires action 'post' or 'read'");
  };
}

function handlerFor(options: AgentToolOptions, spec: McpToolSpec): McpToolHandler {
  if (spec.name === 'agent_ask') return createAskHandler(options);
  if (spec.name === 'agent_inbox') return createInboxHandler(options);
  if (spec.name === 'agent_channel') return createChannelHandler(options);
  if (spec.name === 'agent_wait') return createWaitHandler(options, spec);
  return createBrokerHandler(options, spec);
}

/** Build all coordination tools (excluding the local `agent_guide` tool). */
export function createAgentTools(options: AgentToolOptions): readonly RegisteredAgentTool[] {
  return toolsForFamily('agent')
    .filter((spec) => spec.name !== 'agent_guide')
    .map((spec) => ({ spec, handler: handlerFor(options, spec) }));
}
