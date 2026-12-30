/**
 * Session-scoped agent dispatch for the loopback MCP bridge.
 *
 * Authenticates a bridge token to a session, resolves that session's own
 * coordination actor/lease, and invokes broker methods through the same
 * authority + method registry checks. Request arguments can never select an
 * actor, scope, or claim set; actor override keys are rejected before dispatch.
 */

import { createCtx } from '@dirijen/platform';
import { isRecord } from '@dirijen/protocol';
import type { SessionActorLease } from '../participant/shared.ts';
import { normalizeRecipeSlug } from '../recipes/guidance.ts';
import type { CoordService } from '../service.ts';
import { CoordError } from '../types.ts';
import {
  type AgentDispatchInput,
  type AgentDispatchPort,
  MCP_BRIDGE_DEFAULT_WAIT_TIMEOUT_MS,
  MCP_BRIDGE_MAX_WAIT_TIMEOUT_MS,
  type McpToolError,
  type McpToolResult,
} from './contracts.ts';

const METHOD_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9][A-Za-z0-9_-]*)*$/;
const MAX_METHOD_LENGTH = 128;
const MAX_MESSAGE_LENGTH = 2_000;
const MAX_OVERRIDE_DEPTH = 64;

const FORBIDDEN_ACTOR_KEYS: ReadonlySet<string> = new Set([
  'actor',
  'actorid',
  'actorclaims',
  'claims',
  'callerclaims',
  'auth',
  'authorization',
  'token',
  'leasetoken',
]);

export const WAIT_METHODS: ReadonlySet<string> = new Set(['wait', 'messages.wait']);

export function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '');
}

/**
 * Find the first actor/claims/token override key anywhere in a JSON-like
 * params value. Returns the original key spelling for the error message.
 */
export function findActorOverrideKey(value: unknown, depth = 0): string | undefined {
  if (depth > MAX_OVERRIDE_DEPTH) return '<max-depth>';
  if (Array.isArray(value)) {
    for (const item of value) {
      const nested = findActorOverrideKey(item, depth + 1);
      if (nested !== undefined) return nested;
    }
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_ACTOR_KEYS.has(normalizeKey(key))) return key;
    const nested = findActorOverrideKey(value[key], depth + 1);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

export type ValidatedAgentRequest =
  | {
      readonly ok: true;
      readonly method: string;
      readonly params: Record<string, unknown>;
    }
  | { readonly ok: false; readonly error: McpToolError };

/** Validate method/params shape and reject actor-override keys. */
export function validateAgentRequest(input: {
  readonly method: unknown;
  readonly params: unknown;
}): ValidatedAgentRequest {
  if (typeof input.method !== 'string') {
    return {
      ok: false,
      error: {
        code: 'INVALID_STATE',
        message: "'method' must be a string",
        nextStep: 'Pass a coordination broker method name (for example "state.put").',
      },
    };
  }
  const method = input.method.trim();
  if (method === '' || method.length > MAX_METHOD_LENGTH || !METHOD_NAME_RE.test(method)) {
    return {
      ok: false,
      error: {
        code: 'INVALID_STATE',
        message: "'method' must be a non-empty dotted method name",
        nextStep: 'Use a supported coordination method name or call agent_guide to discover tools.',
      },
    };
  }
  let params: Record<string, unknown>;
  if (input.params === undefined) {
    params = {};
  } else if (isRecord(input.params)) {
    params = input.params;
  } else {
    return {
      ok: false,
      error: {
        code: 'INVALID_STATE',
        message: "'params' must be an object",
        nextStep: 'Send tool parameters as a JSON object.',
      },
    };
  }
  const override = findActorOverrideKey(params);
  if (override !== undefined) {
    const label = override === '<max-depth>' ? 'nested parameters (too deep)' : `key '${override}'`;
    return {
      ok: false,
      error: {
        code: 'UNAUTHORISED',
        message: `actor override is not allowed: ${label}`,
        nextStep:
          'Remove actor/claims/token fields from tool arguments; actor identity and authority come from the session token.',
      },
    };
  }
  return { ok: true, method, params };
}

export interface BoundedWaitOptions {
  readonly defaultWaitTimeoutMs?: number;
  readonly maxWaitTimeoutMs?: number;
}

export type NormalizedWaitParams =
  | {
      readonly ok: true;
      readonly params: Record<string, unknown>;
      /** Present only for wait methods. */
      readonly timeoutMs?: number;
    }
  | { readonly ok: false; readonly error: McpToolError };

function normalizeWaitPolicy(opts: BoundedWaitOptions): {
  readonly defaultWaitTimeoutMs: number;
  readonly maxWaitTimeoutMs: number;
} {
  const rawMax = opts.maxWaitTimeoutMs ?? MCP_BRIDGE_MAX_WAIT_TIMEOUT_MS;
  const maxWaitTimeoutMs =
    typeof rawMax === 'number' && Number.isFinite(rawMax) && rawMax >= 0
      ? rawMax
      : MCP_BRIDGE_MAX_WAIT_TIMEOUT_MS;
  const rawDefault = opts.defaultWaitTimeoutMs ?? MCP_BRIDGE_DEFAULT_WAIT_TIMEOUT_MS;
  const defaultWaitTimeoutMs =
    typeof rawDefault === 'number' && Number.isFinite(rawDefault) && rawDefault >= 0
      ? Math.min(rawDefault, maxWaitTimeoutMs)
      : Math.min(MCP_BRIDGE_DEFAULT_WAIT_TIMEOUT_MS, maxWaitTimeoutMs);
  return { defaultWaitTimeoutMs, maxWaitTimeoutMs };
}

/**
 * Apply bounded wait timeouts to `wait` / `messages.wait` params. Explicit
 * values are preserved up to the configured max; absent values get the
 * configured default so a bridge call can never hang forever. Negative and
 * non-finite values are rejected.
 */
export function resolveWaitTimeoutParams(
  method: string,
  params: Record<string, unknown>,
  opts: BoundedWaitOptions = {},
): NormalizedWaitParams {
  if (!WAIT_METHODS.has(method)) {
    return { ok: true, params };
  }
  const { defaultWaitTimeoutMs, maxWaitTimeoutMs } = normalizeWaitPolicy(opts);
  const raw = params['timeoutMs'];
  if (raw === undefined) {
    return {
      ok: true,
      params: { ...params, timeoutMs: defaultWaitTimeoutMs },
      timeoutMs: defaultWaitTimeoutMs,
    };
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return {
      ok: false,
      error: {
        code: 'INVALID_STATE',
        message: "'timeoutMs' must be a finite number",
        nextStep: 'Pass timeoutMs as a non-negative number of milliseconds.',
      },
    };
  }
  if (raw < 0) {
    return {
      ok: false,
      error: {
        code: 'INVALID_STATE',
        message: "'timeoutMs' must be non-negative",
        nextStep: 'Use 0 for an immediate check or a positive millisecond timeout.',
      },
    };
  }
  const timeoutMs = Math.min(raw, maxWaitTimeoutMs);
  return {
    ok: true,
    params: { ...params, timeoutMs },
    timeoutMs,
  };
}

/** Remove stack-trace lines and token-shaped secrets from an error message. */
export function sanitizeErrorMessage(message: string, maxLength = MAX_MESSAGE_LENGTH): string {
  const withoutStacks = message
    .split('\n')
    .filter((line) => !/^\s+at\s+/.test(line))
    .join('\n')
    .trim();
  const redacted = withoutStacks.replace(/\bdrj_(?:mcp|coord|agent)_[A-Za-z0-9_-]{8,}\b/g, '[redacted]');
  if (redacted.length <= maxLength) return redacted;
  return `${redacted.slice(0, maxLength)}...`;
}

function readOptionalString(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) return undefined;
  const raw = value[key];
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed.length > 500) return undefined;
  return sanitizeErrorMessage(trimmed, 500);
}

export interface ErrorMappingContext {
  readonly method?: string;
  readonly params?: Readonly<Record<string, unknown>>;
  /** Recipe skill URI when the actor belongs to a recipe-typed run. */
  readonly recipeSkillUri?: string;
  readonly includeUnknownMessage?: boolean;
  readonly fallbackCode?: string;
  readonly fallbackMessage?: string;
}

type HintFields = Pick<McpToolError, 'nextStep' | 'requiredTool' | 'skillUri'>;

const STATIC_HINTS: Readonly<Record<string, HintFields>> = {
  UNAUTHORISED: {
    nextStep:
      'This session actor lacks authority for that operation. Ask the coordinator to perform it, or use a tool permitted for your role.',
  },
  INVALID_STATE: {
    nextStep:
      'Check the current run/participant state with agent_status or agent_inbox, then retry with a valid state transition.',
  },
  TIMEOUT: {
    nextStep:
      'No matching coordination event arrived before the wait deadline. Inspect agent_status/agent_inbox, then continue or end your turn and rely on wakeups.',
    requiredTool: 'agent_inbox',
  },
  CANCELLED: {
    nextStep: 'The request was cancelled before completion; retry if the result is still needed.',
  },
  PLUGINS_UNAVAILABLE: {
    nextStep:
      'Plugin tools are only available in a host that enables plugins; continue without plugin tools.',
  },
  SKILL_NOT_FOUND: {
    nextStep: 'Call skills list to discover available builtin and recipe skill names/URIs.',
    requiredTool: 'skill_load',
  },
  MODEL_REQUIRED: {
    nextStep:
      'End your turn and tell the person to fill the agent catalog (Settings → Agent Catalog) and mention a ready profile with @spawn:<profileId>. Coordinators cannot pick a model themselves.',
    requiredTool: 'agent_catalog',
  },
  MODEL_NOT_FOUND: {
    nextStep:
      'End your turn and tell the person to fill the agent catalog (Settings → Agent Catalog) with a ready profile; do not substitute another model.',
    requiredTool: 'agent_catalog',
  },
  MODEL_NOT_CATALOGED: {
    nextStep:
      'End your turn and tell the person to fill the agent catalog (Settings → Agent Catalog); coordinators cannot spawn uncataloged models.',
    requiredTool: 'agent_catalog',
  },
  CATALOG_NO_MATCH: {
    nextStep:
      'End your turn and tell the person to fill the agent catalog (Settings → Agent Catalog) and mention a ready profile with @spawn:<profileId>.',
    requiredTool: 'agent_catalog',
  },
  MAX_DEPTH_EXCEEDED: {
    nextStep:
      'This run reached its delegation depth. Reuse an existing peer or ask the coordinator to spawn at a shallower depth.',
  },
  CAP_EXCEEDED: {
    nextStep:
      'Inspect agent_status for active participants/slots, wait for a settled participant, or reduce the requested scope.',
    requiredTool: 'agent_status',
  },
  COST_TIER_EXCEEDED: {
    nextStep:
      'End your turn and tell the person to adjust the catalog profile or explicitly authorize a higher cost tier; never pick a more expensive model yourself.',
    requiredTool: 'agent_catalog',
  },
  PARTICIPANT_NOT_FOUND: {
    nextStep: 'List participants with agent_status and retry with a valid id, name, or address.',
    requiredTool: 'agent_status',
  },
  MESSAGE_NOT_FOUND: {
    nextStep: 'Fetch the inbox with agent_inbox and retry with a valid messageId.',
    requiredTool: 'agent_inbox',
  },
  WORKTREE_UNAVAILABLE: {
    nextStep:
      'This participant has no isolated worktree; skip workspace.diff/integrate or spawn with an isolated/readonly workspace.',
    requiredTool: 'agent_status',
  },
  WORKTREE_CONFLICT: {
    nextStep:
      'Inspect the diff with agent_diff, resolve conflicts, or integrate with strategy "discard" when appropriate.',
    requiredTool: 'agent_diff',
  },
  COMMIT_REJECTED: {
    nextStep:
      'Nothing was committed. Report the reason to the person; fix a failing hook in the worktree and retry, but never bypass hooks or signing.',
    requiredTool: 'agent_diff',
  },
  TARGET_IN_OTHER_RUN: {
    nextStep:
      'That session or participant belongs to another run. Use an id in your own run or attach a fresh session.',
    requiredTool: 'agent_status',
  },
  VERSION_CONFLICT: {
    nextStep:
      'Re-read the current state with agent_state({action:"get"}) and retry with the latest expectedVersion.',
    requiredTool: 'agent_state',
  },
  ACTIVE_RECIPE_RUN: {
    nextStep:
      'The session already has an active coordination run with a different recipe. Close it or wait for live workers and pending asks to finish before switching recipes.',
    requiredTool: 'agent_status',
  },
  LEASE_REVOKED: {
    nextStep:
      'The actor lease was revoked. Resume/re-prompt the participant or start a fresh coordination session.',
  },
};

const RECIPE_SKILL_HINT_CODES = new Set(['INVALID_STATE', 'TIMEOUT', 'TARGET_IN_OTHER_RUN']);

function genericHint(code: string, message: string, ctx: ErrorMappingContext): HintFields | undefined {
  let fields: HintFields | undefined = STATIC_HINTS[code];
  if (code === 'INVALID_STATE' && message.startsWith('unknown method')) {
    fields = {
      nextStep: 'Check the coordination method name or discover available operations with agent_guide.',
    };
  }
  if (fields === undefined) return undefined;
  return RECIPE_SKILL_HINT_CODES.has(code) && ctx.recipeSkillUri !== undefined
    ? { ...fields, skillUri: ctx.recipeSkillUri }
    : fields;
}

function hintForError(error: unknown, code: string, message: string, ctx: ErrorMappingContext): HintFields {
  const structuredNextStep = readOptionalString(error, 'nextStep');
  const structuredRequiredTool = readOptionalString(error, 'requiredTool');
  const structuredSkillUri = readOptionalString(error, 'skillUri');
  const fallback = genericHint(code, message, ctx) ?? {};
  const nextStep = structuredNextStep ?? fallback.nextStep;
  const requiredTool = structuredRequiredTool ?? fallback.requiredTool;
  const skillUri = structuredSkillUri ?? fallback.skillUri;
  return {
    ...(nextStep !== undefined ? { nextStep } : {}),
    ...(requiredTool !== undefined ? { requiredTool } : {}),
    ...(skillUri !== undefined ? { skillUri } : {}),
  };
}

/** Map coordination/dispatch errors to the stable MCP tool error payload. */
export function mapErrorToMcp(error: unknown, ctx: ErrorMappingContext = {}): McpToolError {
  if (error instanceof CoordError) {
    const message = sanitizeErrorMessage(error.message);
    return {
      code: error.code,
      message,
      ...hintForError(error, error.code, message, ctx),
    };
  }
  if (
    isRecord(error) &&
    typeof error['code'] === 'string' &&
    error['code'].trim() !== '' &&
    typeof error['message'] === 'string'
  ) {
    const code = error['code'].trim().slice(0, 80);
    const message = sanitizeErrorMessage(error['message']);
    return {
      code,
      message,
      ...hintForError(error, code, message, ctx),
    };
  }
  const fallbackCode = ctx.fallbackCode ?? 'INVALID_STATE';
  const message =
    ctx.includeUnknownMessage === true && error instanceof Error
      ? sanitizeErrorMessage(error.message)
      : (ctx.fallbackMessage ?? 'coordination method failed');
  return {
    code: fallbackCode,
    message,
    ...hintForError(undefined, fallbackCode, message, ctx),
  };
}

function failure(error: McpToolError): McpToolResult<unknown> {
  return { ok: false, error };
}

function waitTimedOut(method: string, result: unknown): boolean {
  if (method === 'messages.wait') return result === null;
  if (method === 'wait' && isRecord(result)) return result['settled'] === false;
  return false;
}

function recipeSkillUriFor(service: CoordService, actor: SessionActorLease): string | undefined {
  const run = service.store.getRun(actor.participant.rootId);
  if (run === null) return undefined;
  const metaRecipe = run.meta?.['recipe'];
  let candidate: string | undefined;
  if (typeof metaRecipe === 'string' && metaRecipe.trim() !== '') {
    candidate = metaRecipe.trim();
  } else if (typeof run.kind === 'string' && run.kind.trim() !== '') {
    const kind = run.kind.trim();
    const bare = kind.startsWith('dirijen-recipe-') ? kind.slice('dirijen-recipe-'.length) : kind;
    if (service.recipes.guidanceFor(bare) !== undefined) candidate = kind;
  }
  if (candidate === undefined) return undefined;
  const bare = candidate.startsWith('dirijen-recipe-')
    ? candidate.slice('dirijen-recipe-'.length)
    : candidate;
  const normalized = normalizeRecipeSlug(bare);
  if (normalized === undefined) return undefined;
  return `skill://dirijen/dirijen-recipe-${normalized}/SKILL.md`;
}

export interface CoordAgentDispatcherOptions extends BoundedWaitOptions {
  readonly service: CoordService;
  readonly now?: () => number;
  /** Optional host session-cwd resolver for freshly ensured origin runs. */
  readonly resolveSessionCwd?: (sessionId: string) => Promise<string | undefined> | string | undefined;
  /** Non-throwing diagnostics sink; never receives tokens or stack traces. */
  readonly onError?: (message: string) => void;
}

function defaultNow(): number {
  return createCtx().clock.now();
}

interface AbortBundle {
  readonly controller: AbortController;
  readonly cause: () => 'timeout' | 'cancelled' | null;
  readonly aborted: () => boolean;
  readonly cleanup: () => void;
}

function createDispatchAbort(signal: AbortSignal | undefined, timeoutMs: number | undefined): AbortBundle {
  const controller = new AbortController();
  let abortCause: 'timeout' | 'cancelled' | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onExternalAbort = (): void => {
    if (controller.signal.aborted) return;
    abortCause = 'cancelled';
    controller.abort();
  };
  if (signal !== undefined) signal.addEventListener('abort', onExternalAbort, { once: true });
  // Give the broker's own `timeoutMs` timer a small grace margin so immediate
  // checks (`timeoutMs: 0`) and near-deadline settlements return cleanly
  // instead of being raced by the bridge abort controller.
  if (timeoutMs !== undefined) {
    const BRIDGE_WAIT_GRACE_MS = 250;
    timer = setTimeout(() => {
      if (controller.signal.aborted) return;
      abortCause = 'timeout';
      controller.abort();
    }, timeoutMs + BRIDGE_WAIT_GRACE_MS);
  }
  return {
    controller,
    cause: () => abortCause,
    aborted: () => signal?.aborted === true,
    cleanup: () => {
      if (timer !== undefined) clearTimeout(timer);
      if (signal !== undefined) signal.removeEventListener('abort', onExternalAbort);
    },
  };
}

function cancelledResult(errorContext: ErrorMappingContext): McpToolResult<unknown> {
  return failure({
    code: 'CANCELLED',
    message: 'request cancelled',
    ...hintForError(undefined, 'CANCELLED', 'request cancelled', errorContext),
  });
}

function timeoutResult(
  timeoutMs: number | undefined,
  errorContext: ErrorMappingContext,
): McpToolResult<unknown> {
  const message = `coordination wait timed out after ${timeoutMs ?? 0}ms`;
  return failure({
    code: 'TIMEOUT',
    message,
    ...hintForError(undefined, 'TIMEOUT', message, errorContext),
  });
}

async function resolveActorLease(
  service: CoordService,
  options: CoordAgentDispatcherOptions,
  sessionId: string,
): Promise<
  | { readonly ok: true; readonly result: SessionActorLease }
  | { readonly ok: false; readonly error: McpToolError }
> {
  try {
    const resolvedCwd =
      options.resolveSessionCwd === undefined ? undefined : await options.resolveSessionCwd(sessionId);
    return {
      ok: true,
      result: await service.sessionActorLease(sessionId, {
        ...(resolvedCwd !== undefined && resolvedCwd !== '' ? { cwd: resolvedCwd } : {}),
        allowWorkingSession: true,
      }),
    };
  } catch (error) {
    return { ok: false, error: mapErrorToMcp(error, {}) };
  }
}

interface BrokerInvocation {
  readonly service: CoordService;
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly actor: SessionActorLease;
  readonly now: () => number;
  readonly signal: AbortSignal;
  readonly errorContext: ErrorMappingContext;
}

async function invokeBrokerMethod(input: BrokerInvocation): Promise<McpToolResult<unknown>> {
  const { service, method, params, actor, now, signal, errorContext } = input;
  const claims = await service.authority.verify(actor.token);
  if (claims === null) {
    return failure(
      mapErrorToMcp(new CoordError('UNAUTHORISED', 'invalid, expired, or revoked lease token'), errorContext),
    );
  }
  const def = service.methods.get(method);
  if (def === undefined) {
    return failure(
      mapErrorToMcp(new CoordError('INVALID_STATE', `unknown method '${method}'`), errorContext),
    );
  }
  if (def.scope !== null) service.authority.authorize(claims, { scope: def.scope });
  const result = await def.handle(params, claims, { service, now, signal });
  return { ok: true, result };
}

function finalizeDispatchResult(
  result: McpToolResult<unknown>,
  input: {
    readonly aborted: () => boolean;
    readonly cause: () => 'timeout' | 'cancelled' | null;
    readonly method: string;
    readonly timeoutMs: number | undefined;
    readonly errorContext: ErrorMappingContext;
  },
): McpToolResult<unknown> {
  if (input.cause() === 'cancelled' || input.aborted()) return cancelledResult(input.errorContext);
  if (!result.ok) return result;
  if (input.timeoutMs !== undefined && waitTimedOut(input.method, result.result)) {
    return timeoutResult(input.timeoutMs, input.errorContext);
  }
  return result;
}

function mapDispatchError(
  error: unknown,
  input: {
    readonly aborted: () => boolean;
    readonly cause: () => 'timeout' | 'cancelled' | null;
    readonly method: string;
    readonly timeoutMs: number | undefined;
    readonly errorContext: ErrorMappingContext;
    readonly report: (message: string) => void;
  },
): McpToolResult<unknown> {
  if (input.cause() === 'timeout') return timeoutResult(input.timeoutMs, input.errorContext);
  if (input.cause() === 'cancelled' || input.aborted()) return cancelledResult(input.errorContext);
  const mapped = mapErrorToMcp(error, input.errorContext);
  if (mapped.code === 'INVALID_STATE' && mapped.message === 'coordination method failed') {
    input.report(`agent dispatch failed for method '${input.method}'`);
  }
  return failure(mapped);
}

export function createCoordAgentDispatcher(opts: CoordAgentDispatcherOptions): AgentDispatchPort {
  const { service } = opts;
  const now = opts.now ?? defaultNow;
  const waitPolicy: BoundedWaitOptions = {
    ...(opts.defaultWaitTimeoutMs !== undefined ? { defaultWaitTimeoutMs: opts.defaultWaitTimeoutMs } : {}),
    ...(opts.maxWaitTimeoutMs !== undefined ? { maxWaitTimeoutMs: opts.maxWaitTimeoutMs } : {}),
  };

  const report = (message: string): void => {
    try {
      opts.onError?.(sanitizeErrorMessage(message));
    } catch {
      // Diagnostics must never break dispatch.
    }
  };

  return {
    async dispatch(input: AgentDispatchInput): Promise<McpToolResult<unknown>> {
      const validated = validateAgentRequest({ method: input.method, params: input.params });
      if (!validated.ok) return failure(validated.error);
      const bounded = resolveWaitTimeoutParams(validated.method, validated.params, waitPolicy);
      if (!bounded.ok) return failure(bounded.error);
      if (input.signal?.aborted === true) return cancelledResult({});

      const actor = await resolveActorLease(service, opts, input.sessionId);
      if (!actor.ok) return actor;

      const recipeSkillUri = recipeSkillUriFor(service, actor.result);
      const errorContext: ErrorMappingContext = {
        method: validated.method,
        params: bounded.params,
        ...(recipeSkillUri !== undefined ? { recipeSkillUri } : {}),
      };
      const timeoutMs = bounded.timeoutMs;
      const abort = createDispatchAbort(input.signal, timeoutMs);
      const outcome = {
        aborted: abort.aborted,
        cause: abort.cause,
        method: validated.method,
        timeoutMs,
        errorContext,
      };
      try {
        const result = await invokeBrokerMethod({
          service,
          method: validated.method,
          params: bounded.params,
          actor: actor.result,
          now,
          signal: abort.controller.signal,
          errorContext,
        });
        return finalizeDispatchResult(result, outcome);
      } catch (error) {
        return mapDispatchError(error, { ...outcome, report });
      } finally {
        abort.cleanup();
      }
    },
  };
}
