/**
 * Valibot schemas for persisted protocol records (session rows, attention
 * records, stream items, agent/runtime events). Kept separate from the decode/
 * parse facade so every schema stays readable and the public surface lives in
 * `store-validators.ts`.
 */

import {
  type AdapterSource,
  type AgentEventType,
  ATTENTION_KINDS,
  ATTENTION_OPTION_KINDS,
  type AttentionOutcomeType,
  HARNESS_STATES,
  ON_NO_ANSWER_VALUES,
  type RecallSource,
  type RuntimeEventType,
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
const ADAPTER_SOURCES = [
  'builtin',
  'cli',
  'workspace',
  'user',
  'npm',
  'plugin',
] as const satisfies readonly AdapterSource[];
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
const attentionOutcomeSchemas = {
  selected: v.looseObject({ type: v.literal('selected'), optionId: v.string() }),
  answers: v.looseObject({
    type: v.literal('answers'),
    values: v.record(v.string(), v.union([v.string(), stringArray])),
  }),
  submitted: v.looseObject({
    type: v.literal('submitted'),
    values: v.record(v.string(), v.unknown()),
  }),
  approved: v.looseObject({ type: v.literal('approved'), input: v.exactOptional(v.unknown()) }),
  rejected: v.looseObject({ type: v.literal('rejected') }),
  cancelled: v.looseObject({ type: v.literal('cancelled') }),
  timed_out: v.looseObject({ type: v.literal('timed_out') }),
  deferred: v.looseObject({ type: v.literal('deferred') }),
} satisfies Record<AttentionOutcomeType, unknown>;
const attentionOutcomeSchemasList = Object.values(attentionOutcomeSchemas);
const attentionOutcomeSchema = v.union(attentionOutcomeSchemasList);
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
  availableEfforts: v.exactOptional(v.array(effortLevelSchema)),
  usage: v.exactOptional(usageSchema),
  quota: v.exactOptional(v.array(quotaWindowSchema)),
  createdAt: finiteNumber,
  updatedAt: finiteNumber,
  lastSeq: finiteNumber,
  pendingAttention: stringArray,
  generation: finiteNumber,
  error: v.exactOptional(v.string()),
  preAuthorized: v.boolean(),
  onNoAnswer: v.picklist(ON_NO_ANSWER_VALUES),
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

import { toolActivityInputSchema } from './store-activity-schemas.ts';

const rawEventSchema = v.looseObject({
  type: v.literal('raw'),
  transport: v.string(),
  payload: v.unknown(),
});

const agentEventSchemaByType = {
  'session.started': v.looseObject({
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
  'turn.started': v.looseObject({ type: v.literal('turn.started'), turnId: v.exactOptional(v.string()) }),
  'text.delta': v.looseObject({
    type: v.literal('text.delta'),
    text: v.string(),
    agentId: v.exactOptional(v.string()),
  }),
  'thinking.delta': v.looseObject({
    type: v.literal('thinking.delta'),
    text: v.string(),
    agentId: v.exactOptional(v.string()),
  }),
  'tool.call': v.looseObject({
    type: v.literal('tool.call'),
    id: v.string(),
    name: v.string(),
    input: v.exactOptional(v.unknown()),
    title: v.exactOptional(v.string()),
    kind: v.exactOptional(v.picklist(TOOL_KINDS)),
    locations: v.exactOptional(v.array(toolLocationSchema)),
    activity: v.exactOptional(toolActivityInputSchema),
    agentId: v.exactOptional(v.string()),
  }),
  'tool.progress': v.looseObject({
    type: v.literal('tool.progress'),
    id: v.string(),
    output: v.string(),
    stream: v.exactOptional(v.picklist(['stdout', 'stderr'])),
    agentId: v.exactOptional(v.string()),
  }),
  'tool.result': v.looseObject({
    type: v.literal('tool.result'),
    id: v.string(),
    status: v.picklist(['ok', 'failed', 'declined']),
    result: v.exactOptional(v.unknown()),
    title: v.exactOptional(v.string()),
    name: v.exactOptional(v.string()),
    input: v.exactOptional(v.unknown()),
    kind: v.exactOptional(v.picklist(TOOL_KINDS)),
    locations: v.exactOptional(v.array(toolLocationSchema)),
    activity: v.exactOptional(toolActivityInputSchema),
    agentId: v.exactOptional(v.string()),
  }),
  diff: v.looseObject({
    type: v.literal('diff'),
    toolId: v.exactOptional(v.string()),
    path: v.string(),
    change: v.exactOptional(v.picklist(['create', 'edit', 'delete', 'move'])),
    unified: v.exactOptional(v.string()),
    agentId: v.exactOptional(v.string()),
  }),
  'subagent.started': v.looseObject({
    type: v.literal('subagent.started'),
    agentId: v.string(),
    parentToolId: v.exactOptional(v.string()),
    title: v.exactOptional(v.string()),
  }),
  'subagent.finished': v.looseObject({
    type: v.literal('subagent.finished'),
    agentId: v.string(),
    status: v.picklist(['ok', 'failed', 'cancelled']),
  }),
  plan: v.looseObject({
    type: v.literal('plan'),
    id: v.exactOptional(v.string()),
    steps: v.array(planStepSchema),
    title: v.exactOptional(v.string()),
  }),
  commands: v.looseObject({ type: v.literal('commands'), commands: v.array(commandSchema) }),
  'session.info': v.looseObject({
    type: v.literal('session.info'),
    sessionId: v.exactOptional(v.string()),
    title: v.exactOptional(v.string()),
  }),
  config: v.looseObject({ type: v.literal('config'), options: v.array(configOptionSchema) }),
  'mcp.servers': v.looseObject({ type: v.literal('mcp.servers'), servers: v.array(mcpServerStatusSchema) }),
  suggestions: v.looseObject({ type: v.literal('suggestions'), items: stringArray }),
  'task.started': v.looseObject({
    type: v.literal('task.started'),
    taskId: v.string(),
    title: v.exactOptional(v.string()),
    kind: v.exactOptional(v.picklist(['shell', 'agent', 'monitor', 'other'])),
    agentId: v.exactOptional(v.string()),
  }),
  'task.updated': v.looseObject({
    type: v.literal('task.updated'),
    taskId: v.string(),
    title: v.exactOptional(v.string()),
    output: v.exactOptional(v.string()),
  }),
  'task.finished': v.looseObject({
    type: v.literal('task.finished'),
    taskId: v.string(),
    status: v.picklist(['ok', 'failed', 'cancelled']),
  }),
  compaction: v.looseObject({
    type: v.literal('compaction'),
    status: v.picklist(['started', 'completed', 'failed']),
    tokensBefore: v.exactOptional(finiteNumber),
    tokensAfter: v.exactOptional(finiteNumber),
  }),
  'permission.request': v.looseObject({
    type: v.literal('permission.request'),
    request: attentionRequestSchema,
  }),
  usage: v.looseObject({ type: v.literal('usage'), ...usageFields }),
  state: v.looseObject({
    type: v.literal('state'),
    state: v.picklist(HARNESS_STATES),
    reason: v.exactOptional(v.string()),
  }),
  'turn.completed': v.looseObject({
    type: v.literal('turn.completed'),
    stopReason: v.string(),
    usage: v.exactOptional(usageSchema),
    structured: v.exactOptional(v.unknown()),
  }),
  error: v.looseObject({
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
  notice: v.looseObject({
    type: v.literal('notice'),
    level: v.picklist(['info', 'warning']),
    message: v.string(),
    code: v.exactOptional(v.string()),
  }),
  retry: v.looseObject({
    type: v.literal('retry'),
    attempt: finiteNumber,
    maxAttempts: v.exactOptional(finiteNumber),
    delayMs: v.exactOptional(finiteNumber),
    reason: v.string(),
    willRetry: v.boolean(),
  }),
  quota: v.looseObject({ type: v.literal('quota'), ...quotaWindowFields }),
  raw: rawEventSchema,
} satisfies Record<AgentEventType, unknown>;
const agentEventSchemas = Object.values(agentEventSchemaByType) as v.GenericSchema[];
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

const runtimeEventSchemaByType = {
  'session.created': v.looseObject({
    type: v.literal('session.created'),
    sessionId: v.string(),
    adapterId: v.string(),
    parentSessionId: v.nullable(v.string()),
    cwd: v.string(),
  }),
  'session.state': v.looseObject({
    type: v.literal('session.state'),
    sessionId: v.string(),
    state: v.picklist(HARNESS_STATES),
  }),
  'session.closed': v.looseObject({ type: v.literal('session.closed'), sessionId: v.string() }),
  'prompt.submitted': v.looseObject({
    type: v.literal('prompt.submitted'),
    sessionId: v.string(),
    turnId: v.string(),
    text: v.string(),
    model: v.exactOptional(v.string()),
    effort: v.exactOptional(v.string()),
    clientRequestId: v.exactOptional(v.string()),
  }),
  'prompt.queued': v.looseObject({
    type: v.literal('prompt.queued'),
    sessionId: v.string(),
    text: v.string(),
    position: finiteNumber,
    clientRequestId: v.exactOptional(v.string()),
  }),
  'prompt.dropped': v.looseObject({
    type: v.literal('prompt.dropped'),
    sessionId: v.string(),
    text: v.string(),
    reason: v.string(),
    clientRequestId: v.exactOptional(v.string()),
  }),
  'steer.sent': v.looseObject({
    type: v.literal('steer.sent'),
    sessionId: v.string(),
    turnId: v.string(),
    text: v.string(),
    clientRequestId: v.exactOptional(v.string()),
  }),
  'session.rolledBack': v.looseObject({
    type: v.literal('session.rolledBack'),
    sessionId: v.string(),
    turnId: v.string(),
  }),
  'session.model': v.looseObject({
    type: v.literal('session.model'),
    sessionId: v.string(),
    model: v.nullable(v.string()),
  }),
  'session.mode': v.looseObject({
    type: v.literal('session.mode'),
    sessionId: v.string(),
    permissionMode: v.nullable(v.string()),
  }),
  'session.effort': v.looseObject({
    type: v.literal('session.effort'),
    sessionId: v.string(),
    effort: v.nullable(v.string()),
  }),
  'session.commands': v.looseObject({
    type: v.literal('session.commands'),
    sessionId: v.string(),
    commands: v.array(commandSchema),
  }),
  'session.mcpServers': v.looseObject({
    type: v.literal('session.mcpServers'),
    sessionId: v.string(),
    servers: v.array(mcpServerStatusSchema),
  }),
  'session.config': v.looseObject({
    type: v.literal('session.config'),
    sessionId: v.string(),
    key: v.string(),
    value: v.union([v.string(), v.boolean()]),
  }),
  'session.deleted': v.looseObject({ type: v.literal('session.deleted'), sessionId: v.string() }),
  'attention.answered': v.looseObject({
    type: v.literal('attention.answered'),
    sessionId: v.string(),
    requestId: v.string(),
    outcome: attentionOutcomeSchema,
    by: v.string(),
  }),
  'attention.expired': v.looseObject({
    type: v.literal('attention.expired'),
    sessionId: v.string(),
    requestId: v.string(),
  }),
  'stream.lagged': v.looseObject({
    type: v.literal('stream.lagged'),
    fromSeq: finiteNumber,
    toSeq: finiteNumber,
    missed: finiteNumber,
  }),
  'adapter.registered': v.looseObject({
    type: v.literal('adapter.registered'),
    adapterId: v.string(),
    source: v.picklist(ADAPTER_SOURCES),
  }),
  'adapter.unregistered': v.looseObject({ type: v.literal('adapter.unregistered'), adapterId: v.string() }),
  'adapter.probed': v.looseObject({
    type: v.literal('adapter.probed'),
    adapterId: v.string(),
    probe: probeResultSchema,
  }),
  'recall.applied': v.looseObject({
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
  'recall.skipped': v.looseObject({
    type: v.literal('recall.skipped'),
    sessionId: v.string(),
    turnId: v.string(),
    query: v.exactOptional(v.string()),
    reason: v.string(),
    latencyMs: v.exactOptional(finiteNumber),
  }),
} satisfies Record<RuntimeEventType, unknown>;
const runtimeEventSchemas = Object.values(runtimeEventSchemaByType) as v.GenericSchema[];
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

export { pendingAttentionSchema, sessionRecordSchema, streamItemSchema };
