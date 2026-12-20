/**
 * Valibot-backed structural guards and decoders for persisted rows.
 *
 * Persisted rows are untrusted input shaped like our own types: a torn write,
 * a hand-edited file, or a row from an older schema must be skipped loudly (by
 * the caller) rather than cast into the store and poison later reads. The
 * schemas cover every required field and every present optional field of the
 * protocol records they guard.
 */

import {
  AGENT_EVENT_TYPES,
  ATTENTION_KINDS,
  ATTENTION_OPTION_KINDS,
  ATTENTION_OUTCOMES,
  HARNESS_STATES,
  isRecord,
  type PendingAttention,
  type RecallSource,
  type Session,
  type StreamItem,
  TOOL_KINDS,
} from '@dirijen/protocol';
import * as v from 'valibot';

const finiteNumber = v.pipe(v.number(), v.finite());
const stringArray = v.array(v.string());
const permissionModeSchema = v.looseObject({
  id: v.string(),
  name: v.exactOptional(v.string()),
  detail: v.exactOptional(v.string()),
});
const effortLevelSchema = v.looseObject({
  id: v.string(),
  name: v.exactOptional(v.string()),
});
const modelSchema = v.looseObject({
  id: v.string(),
  name: v.exactOptional(v.string()),
  default: v.exactOptional(v.boolean()),
  contextWindow: v.exactOptional(finiteNumber),
});
const commandSchema = v.looseObject({
  name: v.string(),
  description: v.string(),
  input: v.exactOptional(
    v.looseObject({
      hint: v.exactOptional(v.string()),
    }),
  ),
});
const configOptionSchema = v.looseObject({
  id: v.string(),
  name: v.string(),
  category: v.exactOptional(v.picklist(['mode', 'model', 'thought', 'speed', 'other'])),
  type: v.picklist(['select', 'boolean', 'text']),
  current: v.union([v.string(), v.boolean()]),
  choices: v.exactOptional(
    v.array(
      v.looseObject({
        value: v.string(),
        name: v.string(),
        detail: v.exactOptional(v.string()),
      }),
    ),
  ),
});
const usageFields = {
  inputTokens: v.exactOptional(finiteNumber),
  outputTokens: v.exactOptional(finiteNumber),
  cachedInputTokens: v.exactOptional(finiteNumber),
  cacheWriteTokens: v.exactOptional(finiteNumber),
  reasoningTokens: v.exactOptional(finiteNumber),
  costUsd: v.exactOptional(finiteNumber),
  contextTokens: v.exactOptional(finiteNumber),
  contextWindow: v.exactOptional(finiteNumber),
};
const usageSchema = v.looseObject(usageFields);
const quotaWindowFields = {
  status: v.picklist(['allowed', 'warning', 'rejected']),
  limitType: v.exactOptional(v.string()),
  windowSeconds: v.exactOptional(finiteNumber),
  usedPercent: v.exactOptional(finiteNumber),
  resetsAt: v.exactOptional(finiteNumber),
  disabled: v.exactOptional(v.boolean()),
};
const quotaWindowSchema = v.looseObject(quotaWindowFields);
const mcpServerSpecSchema = v.looseObject({
  name: v.string(),
  transport: v.picklist(['stdio', 'http', 'sse']),
  command: v.exactOptional(v.string()),
  args: v.exactOptional(stringArray),
  env: v.exactOptional(
    v.array(
      v.looseObject({
        name: v.string(),
        value: v.string(),
      }),
    ),
  ),
  url: v.exactOptional(v.string()),
});
const mcpServerStatusSchema = v.looseObject({
  name: v.string(),
  status: v.picklist(['connected', 'connecting', 'failed', 'needs_auth', 'disabled', 'configured']),
  source: v.picklist(['runtime', 'config', 'session']),
  transport: v.exactOptional(v.picklist(['stdio', 'http', 'sse'])),
  target: v.exactOptional(v.string()),
  scope: v.exactOptional(v.string()),
  tools: v.exactOptional(stringArray),
  error: v.exactOptional(v.string()),
});
const attentionOptionSchema = v.looseObject({
  id: v.string(),
  label: v.string(),
  severity: v.exactOptional(v.picklist(['normal', 'dangerous'])),
  kind: v.picklist(ATTENTION_OPTION_KINDS),
  detail: v.exactOptional(v.string()),
});
const questionSchema = v.looseObject({
  id: v.string(),
  prompt: v.string(),
  options: v.exactOptional(
    v.array(
      v.looseObject({
        id: v.string(),
        label: v.string(),
        detail: v.exactOptional(v.string()),
      }),
    ),
  ),
  multi: v.exactOptional(v.boolean()),
  header: v.exactOptional(v.string()),
});
const attentionRequestSchema = v.looseObject({
  id: v.string(),
  sessionId: v.string(),
  generation: finiteNumber,
  kind: v.picklist(ATTENTION_KINDS),
  title: v.string(),
  detail: v.exactOptional(v.string()),
  options: v.exactOptional(v.array(attentionOptionSchema)),
  questions: v.exactOptional(v.array(questionSchema)),
  schema: v.exactOptional(v.unknown()),
  url: v.exactOptional(v.string()),
  createdAt: finiteNumber,
  expiresAt: v.exactOptional(finiteNumber),
  canDefer: v.boolean(),
  behaviour: v.exactOptional(v.picklist(['blocking', 'turn-ending'])),
  meta: v.exactOptional(
    v.looseObject({
      tool: v.exactOptional(v.string()),
      command: v.exactOptional(v.string()),
      path: v.exactOptional(v.string()),
    }),
  ),
  native: v.exactOptional(v.unknown()),
});
const attentionOutcomeSchema = v.variant('type', [
  v.looseObject({ type: v.literal('selected'), optionId: v.string() }),
  v.looseObject({
    type: v.literal('answers'),
    values: v.record(v.string(), v.union([v.string(), stringArray])),
  }),
  v.looseObject({
    type: v.literal('submitted'),
    values: v.record(v.string(), v.unknown()),
  }),
  v.looseObject({ type: v.literal('approved'), input: v.exactOptional(v.unknown()) }),
  v.looseObject({ type: v.literal('rejected') }),
  v.looseObject({ type: v.literal('cancelled') }),
  v.looseObject({ type: v.literal('timed_out') }),
  v.looseObject({ type: v.literal('deferred') }),
]);
const pendingAttentionSchema = v.looseObject({
  request: attentionRequestSchema,
  phase: v.picklist(['pending', 'answered', 'expired']),
  outcome: v.exactOptional(attentionOutcomeSchema),
  answeredAt: v.exactOptional(finiteNumber),
  answeredBy: v.exactOptional(v.string()),
});

const sessionRecordSchema = v.looseObject({
  id: v.string(),
  adapterId: v.string(),
  parentSessionId: v.nullable(v.string()),
  cwd: v.string(),
  title: v.exactOptional(v.string()),
  state: v.picklist(HARNESS_STATES),
  nativeId: v.nullable(v.string()),
  adopted: v.exactOptional(v.literal(true)),
  forkFrom: v.nullable(v.string()),
  mcpServers: v.exactOptional(v.array(mcpServerSpecSchema)),
  mcpStatus: v.exactOptional(v.array(mcpServerStatusSchema)),
  commands: v.array(commandSchema),
  model: v.exactOptional(v.string()),
  activeModel: v.exactOptional(v.string()),
  permissionMode: v.exactOptional(v.string()),
  availableModes: v.array(permissionModeSchema),
  modeCurrent: v.exactOptional(v.string()),
  effort: v.exactOptional(v.string()),
  activeEffort: v.exactOptional(v.string()),
  availableEfforts: v.array(effortLevelSchema),
  usage: v.exactOptional(usageSchema),
  quota: v.exactOptional(v.array(quotaWindowSchema)),
  createdAt: finiteNumber,
  updatedAt: finiteNumber,
  lastSeq: finiteNumber,
  pendingAttention: stringArray,
  generation: finiteNumber,
  error: v.exactOptional(v.string()),
  preAuthorized: v.boolean(),
  onNoAnswer: v.picklist(['deny', 'cancel', 'defer', 'allow_once']),
  preAuthorize: v.nullable(
    v.looseObject({
      allow: stringArray,
      deny: stringArray,
    }),
  ),
  configOptions: v.exactOptional(v.array(configOptionSchema)),
  suggestions: v.exactOptional(stringArray),
});

const toolLocationSchema = v.looseObject({
  path: v.string(),
  line: v.exactOptional(finiteNumber),
});
const planStepSchema = v.looseObject({
  id: v.exactOptional(v.string()),
  title: v.string(),
  status: v.exactOptional(v.picklist(['pending', 'in_progress', 'completed'])),
  detail: v.exactOptional(v.string()),
});
const rawEventSchema = v.looseObject({
  type: v.literal('raw'),
  transport: v.string(),
  payload: v.unknown(),
});

const agentEventSchemas = [
  v.looseObject({
    type: v.literal('session.started'),
    sessionId: v.string(),
    cwd: v.exactOptional(v.string()),
    model: v.exactOptional(v.string()),
    availableModels: v.exactOptional(v.array(modelSchema)),
    modes: v.exactOptional(
      v.looseObject({
        current: v.exactOptional(v.string()),
        available: v.array(permissionModeSchema),
      }),
    ),
    native: v.exactOptional(v.unknown()),
  }),
  v.looseObject({ type: v.literal('turn.started'), turnId: v.exactOptional(v.string()) }),
  v.looseObject({ type: v.literal('text.delta'), text: v.string(), agentId: v.exactOptional(v.string()) }),
  v.looseObject({
    type: v.literal('thinking.delta'),
    text: v.string(),
    agentId: v.exactOptional(v.string()),
  }),
  v.looseObject({
    type: v.literal('tool.call'),
    id: v.string(),
    name: v.string(),
    input: v.exactOptional(v.unknown()),
    title: v.exactOptional(v.string()),
    kind: v.exactOptional(v.picklist(TOOL_KINDS)),
    locations: v.exactOptional(v.array(toolLocationSchema)),
    agentId: v.exactOptional(v.string()),
  }),
  v.looseObject({
    type: v.literal('tool.progress'),
    id: v.string(),
    output: v.string(),
    stream: v.exactOptional(v.picklist(['stdout', 'stderr'])),
    agentId: v.exactOptional(v.string()),
  }),
  v.looseObject({
    type: v.literal('tool.result'),
    id: v.string(),
    status: v.picklist(['ok', 'failed', 'declined']),
    result: v.exactOptional(v.unknown()),
    title: v.exactOptional(v.string()),
    name: v.exactOptional(v.string()),
    input: v.exactOptional(v.unknown()),
    kind: v.exactOptional(v.picklist(TOOL_KINDS)),
    locations: v.exactOptional(v.array(toolLocationSchema)),
    agentId: v.exactOptional(v.string()),
  }),
  v.looseObject({
    type: v.literal('diff'),
    toolId: v.exactOptional(v.string()),
    path: v.string(),
    change: v.exactOptional(v.picklist(['create', 'edit', 'delete', 'move'])),
    unified: v.exactOptional(v.string()),
    agentId: v.exactOptional(v.string()),
  }),
  v.looseObject({
    type: v.literal('subagent.started'),
    agentId: v.string(),
    parentToolId: v.exactOptional(v.string()),
    title: v.exactOptional(v.string()),
  }),
  v.looseObject({
    type: v.literal('subagent.finished'),
    agentId: v.string(),
    status: v.picklist(['ok', 'failed', 'cancelled']),
  }),
  v.looseObject({
    type: v.literal('plan'),
    id: v.exactOptional(v.string()),
    steps: v.array(planStepSchema),
    title: v.exactOptional(v.string()),
  }),
  v.looseObject({ type: v.literal('commands'), commands: v.array(commandSchema) }),
  v.looseObject({
    type: v.literal('session.info'),
    sessionId: v.exactOptional(v.string()),
    title: v.exactOptional(v.string()),
  }),
  v.looseObject({ type: v.literal('config'), options: v.array(configOptionSchema) }),
  v.looseObject({ type: v.literal('mcp.servers'), servers: v.array(mcpServerStatusSchema) }),
  v.looseObject({ type: v.literal('suggestions'), items: stringArray }),
  v.looseObject({
    type: v.literal('task.started'),
    taskId: v.string(),
    title: v.exactOptional(v.string()),
    kind: v.exactOptional(v.picklist(['shell', 'agent', 'monitor', 'other'])),
    agentId: v.exactOptional(v.string()),
  }),
  v.looseObject({
    type: v.literal('task.updated'),
    taskId: v.string(),
    title: v.exactOptional(v.string()),
    output: v.exactOptional(v.string()),
  }),
  v.looseObject({
    type: v.literal('task.finished'),
    taskId: v.string(),
    status: v.picklist(['ok', 'failed', 'cancelled']),
  }),
  v.looseObject({
    type: v.literal('compaction'),
    status: v.picklist(['started', 'completed', 'failed']),
    tokensBefore: v.exactOptional(finiteNumber),
    tokensAfter: v.exactOptional(finiteNumber),
  }),
  v.looseObject({ type: v.literal('permission.request'), request: attentionRequestSchema }),
  v.looseObject({ type: v.literal('usage'), ...usageFields }),
  v.looseObject({
    type: v.literal('state'),
    state: v.picklist(HARNESS_STATES),
    reason: v.exactOptional(v.string()),
  }),
  v.looseObject({
    type: v.literal('turn.completed'),
    stopReason: v.string(),
    usage: v.exactOptional(usageSchema),
    structured: v.exactOptional(v.unknown()),
  }),
  v.looseObject({
    type: v.literal('error'),
    message: v.string(),
    code: v.exactOptional(v.string()),
    fatal: v.exactOptional(v.boolean()),
    failureClass: v.exactOptional(
      v.picklist([
        'usage_limit',
        'rate_limit',
        'auth',
        'provider_error',
        'transport_error',
        'harness_crash',
        'unknown',
      ]),
    ),
  }),
  v.looseObject({
    type: v.literal('notice'),
    level: v.picklist(['info', 'warning']),
    message: v.string(),
    code: v.exactOptional(v.string()),
  }),
  v.looseObject({
    type: v.literal('retry'),
    attempt: finiteNumber,
    maxAttempts: v.exactOptional(finiteNumber),
    delayMs: v.exactOptional(finiteNumber),
    reason: v.string(),
    willRetry: v.boolean(),
  }),
  v.looseObject({ type: v.literal('quota'), ...quotaWindowFields }),
  rawEventSchema,
];

const agentEventSchema = v.union(agentEventSchemas);

const recallScopeSchema = v.picklist(['cwd', 'workspace', 'repo', 'all']);
const recallSourceSchema = v.custom<RecallSource>(
  (value) =>
    typeof value === 'string' &&
    (value === 'dirijen-log' || (value.startsWith('native:') && value.length > 'native:'.length)),
  'invalid recall source',
);
const viewPointerSchema = v.looseObject({
  sessionId: v.string(),
  view: v.literal('full'),
  startLine: finiteNumber,
  endLine: finiteNumber,
  projectionHeadSeq: v.exactOptional(finiteNumber),
  source: v.exactOptional(recallSourceSchema),
  seqRange: v.exactOptional(
    v.looseObject({
      start: finiteNumber,
      end: finiteNumber,
    }),
  ),
  blockIds: v.exactOptional(stringArray),
});
const recallReferenceSchema = v.looseObject({
  sessionId: v.string(),
  title: v.exactOptional(v.string()),
  adapterId: v.string(),
  updatedAt: finiteNumber,
  view: v.picklist(['full', 'brief', 'adaptive', 'transposed']),
  pointers: v.array(viewPointerSchema),
  tokens: finiteNumber,
  digestHash: v.string(),
  truncated: v.boolean(),
  source: recallSourceSchema,
});
const authStateSchema = v.variant('state', [
  v.looseObject({
    state: v.literal('authenticated'),
    mode: v.picklist(['api-key', 'oauth-personal', 'cloud', 'none']),
    account: v.exactOptional(v.string()),
    provider: v.exactOptional(v.string()),
  }),
  v.looseObject({ state: v.literal('unauthenticated'), reason: v.string() }),
  v.looseObject({ state: v.literal('unknown') }),
]);
const probeResultSchema = v.variant('installed', [
  v.looseObject({ installed: v.literal(false), reason: v.string() }),
  v.looseObject({
    installed: v.literal(true),
    binary: v.string(),
    version: v.string(),
    auth: authStateSchema,
  }),
]);

const runtimeEventSchemas = [
  v.looseObject({
    type: v.literal('session.created'),
    sessionId: v.string(),
    adapterId: v.string(),
    parentSessionId: v.nullable(v.string()),
    cwd: v.string(),
  }),
  v.looseObject({
    type: v.literal('session.state'),
    sessionId: v.string(),
    state: v.picklist(HARNESS_STATES),
  }),
  v.looseObject({ type: v.literal('session.closed'), sessionId: v.string() }),
  v.looseObject({
    type: v.literal('prompt.submitted'),
    sessionId: v.string(),
    turnId: v.string(),
    text: v.string(),
    model: v.exactOptional(v.string()),
    effort: v.exactOptional(v.string()),
    clientRequestId: v.exactOptional(v.string()),
  }),
  v.looseObject({
    type: v.literal('prompt.queued'),
    sessionId: v.string(),
    text: v.string(),
    position: finiteNumber,
    clientRequestId: v.exactOptional(v.string()),
  }),
  v.looseObject({
    type: v.literal('steer.sent'),
    sessionId: v.string(),
    turnId: v.string(),
    text: v.string(),
    clientRequestId: v.exactOptional(v.string()),
  }),
  v.looseObject({
    type: v.literal('session.rolledBack'),
    sessionId: v.string(),
    turnId: v.string(),
  }),
  v.looseObject({
    type: v.literal('session.model'),
    sessionId: v.string(),
    model: v.nullable(v.string()),
  }),
  v.looseObject({
    type: v.literal('session.mode'),
    sessionId: v.string(),
    permissionMode: v.nullable(v.string()),
  }),
  v.looseObject({
    type: v.literal('session.effort'),
    sessionId: v.string(),
    effort: v.nullable(v.string()),
  }),
  v.looseObject({
    type: v.literal('session.commands'),
    sessionId: v.string(),
    commands: v.array(commandSchema),
  }),
  v.looseObject({
    type: v.literal('session.mcpServers'),
    sessionId: v.string(),
    servers: v.array(mcpServerStatusSchema),
  }),
  v.looseObject({
    type: v.literal('session.config'),
    sessionId: v.string(),
    key: v.string(),
    value: v.union([v.string(), v.boolean()]),
  }),
  v.looseObject({ type: v.literal('session.deleted'), sessionId: v.string() }),
  v.looseObject({
    type: v.literal('attention.answered'),
    sessionId: v.string(),
    requestId: v.string(),
    outcome: attentionOutcomeSchema,
    by: v.string(),
  }),
  v.looseObject({
    type: v.literal('attention.expired'),
    sessionId: v.string(),
    requestId: v.string(),
  }),
  v.looseObject({
    type: v.literal('stream.lagged'),
    fromSeq: finiteNumber,
    toSeq: finiteNumber,
    missed: finiteNumber,
  }),
  v.looseObject({
    type: v.literal('adapter.registered'),
    adapterId: v.string(),
    source: v.picklist(['builtin', 'cli', 'workspace', 'user', 'npm', 'plugin']),
  }),
  v.looseObject({ type: v.literal('adapter.unregistered'), adapterId: v.string() }),
  v.looseObject({
    type: v.literal('adapter.probed'),
    adapterId: v.string(),
    probe: probeResultSchema,
  }),
  v.looseObject({
    type: v.literal('recall.applied'),
    sessionId: v.string(),
    turnId: v.string(),
    query: v.string(),
    scope: recallScopeSchema,
    references: v.array(recallReferenceSchema),
    latencyMs: finiteNumber,
    redactionCount: finiteNumber,
    injected: v.exactOptional(v.boolean()),
    context: v.exactOptional(v.string()),
  }),
  v.looseObject({
    type: v.literal('recall.skipped'),
    sessionId: v.string(),
    turnId: v.string(),
    query: v.exactOptional(v.string()),
    reason: v.string(),
    latencyMs: v.exactOptional(finiteNumber),
  }),
];

const runtimeEventSchema = v.union(runtimeEventSchemas);

const streamItemSchema = v.union([
  v.looseObject({
    stream: v.literal('agent'),
    seq: finiteNumber,
    at: finiteNumber,
    sessionId: v.string(),
    adapterId: v.string(),
    parentSessionId: v.nullable(v.string()),
    turnId: v.exactOptional(v.string()),
    event: agentEventSchema,
  }),
  v.looseObject({
    stream: v.literal('runtime'),
    seq: finiteNumber,
    at: finiteNumber,
    sessionId: v.nullable(v.string()),
    event: runtimeEventSchema,
  }),
]);

export function isSessionRecord(value: unknown): value is Session {
  return v.safeParse(sessionRecordSchema, value).success;
}

export function isStreamItemRecord(value: unknown): value is StreamItem {
  return v.safeParse(streamItemSchema, value).success;
}

export function isPendingAttentionRecord(value: unknown): value is PendingAttention {
  return v.safeParse(pendingAttentionSchema, value).success;
}

/**
 * Decode a persisted session, supplying defaults for fields added after older
 * records were written. Returns undefined when the resulting record still
 * fails the complete Session schema.
 */
export function decodeSessionRecord(value: unknown): Session | undefined {
  if (!isRecord(value)) return undefined;
  const candidate: Record<string, unknown> = { ...value };
  delete candidate['handoffFrom'];
  const fill = (key: string, fallback: unknown): void => {
    if (candidate[key] === undefined) candidate[key] = fallback;
  };
  fill('parentSessionId', null);
  fill('nativeId', null);
  fill('forkFrom', null);
  fill('commands', []);
  fill('availableModes', []);
  fill('availableEfforts', []);
  fill('lastSeq', 0);
  fill('pendingAttention', []);
  fill('generation', 0);
  fill('preAuthorized', false);
  fill('onNoAnswer', 'deny');
  fill('preAuthorize', null);
  const parsed = v.safeParse(sessionRecordSchema, candidate);
  return parsed.success ? parsed.output : undefined;
}

/** Decode a persisted attention record, defaulting fields added after older records. */
export function decodePendingAttentionRecord(value: unknown): PendingAttention | undefined {
  if (!isRecord(value)) return undefined;
  const request = value['request'];
  const candidate: Record<string, unknown> = { ...value };
  if (isRecord(request) && request['canDefer'] === undefined) {
    candidate['request'] = { ...request, canDefer: false };
  }
  const parsed = v.safeParse(pendingAttentionSchema, candidate);
  return parsed.success ? parsed.output : undefined;
}

/** Decode a persisted stream item, defaulting agent lineage on legacy log rows. */
export function decodeStreamItemRecord(value: unknown): StreamItem | undefined {
  if (!isRecord(value)) return undefined;
  const candidate: Record<string, unknown> =
    value['stream'] === 'agent' && value['parentSessionId'] === undefined
      ? { ...value, parentSessionId: null }
      : value;
  const parsed = v.safeParse(streamItemSchema, candidate);
  return parsed.success ? parsed.output : undefined;
}

// Keep the literals aligned with the protocol union at compile time.
const _eventTypeCoverage = AGENT_EVENT_TYPES satisfies readonly string[];
void _eventTypeCoverage;
const _outcomeTypeCoverage = ATTENTION_OUTCOMES satisfies readonly string[];
void _outcomeTypeCoverage;
