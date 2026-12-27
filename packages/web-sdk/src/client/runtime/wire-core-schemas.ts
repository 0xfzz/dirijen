import * as v from 'valibot';
import type { LogSource, MessageCoordinationTarget } from '../../contracts/index.ts';
import { schemaDecoder } from './wire-decode.ts';
import {
  attentionKindSchema,
  attentionOptionKindSchema,
  autoSettleSchema,
  boolean,
  costTierSchema,
  effortLevelSchema,
  failureClassSchema,
  num,
  onNoAnswerSchema,
  permissionModeSchema,
  recallScopeSchema,
  recallSourceSchema,
  recordUnknown,
  sessionStateSchema,
  str,
  strArray,
  toolKindSchema,
  toolOperationSchema,
  toolStatusSchema,
  unknownArray,
  viewKindSchema,
  workspaceModeSchema,
} from './wire-primitives.ts';
import {
  authStatusResponseSchema,
  authTokenResponseSchema,
  fsDirsResponseSchema,
  fsFilesResponseSchema,
  paneSchema,
  subworkspaceSchema,
  uploadedAttachmentSchema,
  workspaceSchema,
} from './wire-ui-schemas.ts';

export { effortLevelSchema, permissionModeSchema };

export const usageSchema = v.object({
  inputTokens: v.exactOptional(num),
  outputTokens: v.exactOptional(num),
  cachedInputTokens: v.exactOptional(num),
  cacheWriteTokens: v.exactOptional(num),
  reasoningTokens: v.exactOptional(num),
  costUsd: v.exactOptional(num),
  contextTokens: v.exactOptional(num),
  contextWindow: v.exactOptional(num),
});

export const quotaWindowSchema = v.object({
  status: v.picklist(['allowed', 'warning', 'rejected']),
  limitType: v.exactOptional(str),
  windowSeconds: v.exactOptional(num),
  usedPercent: v.exactOptional(num),
  resetsAt: v.exactOptional(num),
  disabled: v.exactOptional(boolean),
});

export const modelSchema = v.object({
  id: str,
  name: v.exactOptional(str),
  default: v.exactOptional(boolean),
  contextWindow: v.exactOptional(num),
});

export const configOptionSchema = v.object({
  id: str,
  name: str,
  category: v.exactOptional(v.picklist(['mode', 'model', 'thought', 'speed', 'other'])),
  type: v.picklist(['select', 'boolean', 'text']),
  current: v.union([str, boolean]),
  choices: v.exactOptional(
    v.array(
      v.object({
        value: str,
        name: str,
        detail: v.exactOptional(str),
      }),
    ),
  ),
});

export const commandSchema = v.object({
  name: str,
  description: str,
  input: v.exactOptional(v.object({ hint: v.exactOptional(str) })),
});

export const mcpServerSpecSchema = v.object({
  name: str,
  transport: v.picklist(['stdio', 'http', 'sse']),
  command: v.exactOptional(str),
  args: v.exactOptional(strArray),
  env: v.exactOptional(v.array(v.object({ name: str, value: str }))),
  url: v.exactOptional(str),
});

export const mcpServerStatusSchema = v.object({
  name: str,
  status: v.picklist(['connected', 'connecting', 'failed', 'needs_auth', 'disabled', 'configured']),
  source: v.picklist(['runtime', 'config', 'session']),
  transport: v.exactOptional(v.picklist(['stdio', 'http', 'sse'])),
  target: v.exactOptional(str),
  scope: v.exactOptional(str),
  tools: v.exactOptional(strArray),
  error: v.exactOptional(str),
});

const attentionOptionSchema = v.object({
  id: str,
  label: str,
  severity: v.exactOptional(v.picklist(['normal', 'dangerous'])),
  kind: attentionOptionKindSchema,
  detail: v.exactOptional(str),
});

const questionSchema = v.object({
  id: str,
  prompt: str,
  options: v.exactOptional(v.array(v.object({ id: str, label: str, detail: v.exactOptional(str) }))),
  multi: v.exactOptional(boolean),
  header: v.exactOptional(str),
});

export const attentionOutcomeSchema = v.variant('type', [
  v.object({ type: v.literal('selected'), optionId: str }),
  v.object({ type: v.literal('answers'), values: v.record(str, v.union([str, strArray])) }),
  v.object({ type: v.literal('submitted'), values: recordUnknown }),
  v.object({ type: v.literal('approved'), input: v.exactOptional(v.unknown()) }),
  v.object({ type: v.literal('rejected') }),
  v.object({ type: v.literal('cancelled') }),
  v.object({ type: v.literal('timed_out') }),
  v.object({ type: v.literal('deferred') }),
]);

export const attentionRequestSchema = v.object({
  id: str,
  sessionId: str,
  generation: num,
  kind: attentionKindSchema,
  title: str,
  detail: v.exactOptional(str),
  options: v.exactOptional(v.array(attentionOptionSchema)),
  questions: v.exactOptional(v.array(questionSchema)),
  schema: v.exactOptional(v.unknown()),
  url: v.exactOptional(str),
  createdAt: num,
  expiresAt: v.exactOptional(num),
  canDefer: boolean,
  behaviour: v.exactOptional(v.picklist(['blocking', 'turn-ending'])),
  meta: v.exactOptional(
    v.object({ tool: v.exactOptional(str), command: v.exactOptional(str), path: v.exactOptional(str) }),
  ),
  native: v.exactOptional(v.unknown()),
});

const viewPointerSchema = v.object({
  sessionId: str,
  view: v.literal('full'),
  startLine: num,
  endLine: num,
  projectionHeadSeq: v.exactOptional(num),
  source: v.exactOptional(recallSourceSchema),
  seqRange: v.exactOptional(v.object({ start: num, end: num })),
  blockIds: v.exactOptional(strArray),
});

const recallReferenceSchema = v.object({
  sessionId: str,
  title: v.exactOptional(str),
  adapterId: str,
  updatedAt: num,
  view: viewKindSchema,
  pointers: v.array(viewPointerSchema),
  tokens: num,
  digestHash: str,
  truncated: boolean,
  source: recallSourceSchema,
});

const messageRecallSchema = v.object({
  query: str,
  scope: recallScopeSchema,
  references: v.array(recallReferenceSchema),
  latencyMs: v.exactOptional(num),
  redactionCount: v.exactOptional(num),
});

const toolSubjectSchema = v.variant('type', [
  v.object({
    type: v.literal('file'),
    path: str,
    line: v.exactOptional(num),
    endLine: v.exactOptional(num),
  }),
  v.object({ type: v.literal('files'), paths: strArray }),
  v.object({ type: v.literal('command'), command: str, cwd: v.exactOptional(str) }),
  v.object({
    type: v.literal('search'),
    query: str,
    path: v.exactOptional(str),
    glob: v.exactOptional(str),
  }),
  v.object({ type: v.literal('url'), url: str }),
  v.object({ type: v.literal('question'), question: str }),
  v.object({ type: v.literal('agent'), agentId: v.exactOptional(str), title: v.exactOptional(str) }),
  v.object({ type: v.literal('text'), text: str }),
  v.object({ type: v.literal('none') }),
]);
const toolFactSchema = v.object({ label: str, value: str, mono: v.exactOptional(boolean) });
const toolFileChangeSchema = v.object({
  path: str,
  previousPath: v.exactOptional(str),
  change: v.picklist(['create', 'edit', 'delete', 'move']),
  unified: v.exactOptional(str),
  addedLines: v.exactOptional(num),
  removedLines: v.exactOptional(num),
});
const toolChecklistItemSchema = v.object({
  label: str,
  status: v.picklist(['pending', 'in_progress', 'done', 'failed', 'skipped']),
  detail: v.exactOptional(str),
});
const toolContentSchema = v.variant('type', [
  v.object({ type: v.literal('text'), text: str, label: v.exactOptional(str) }),
  v.object({ type: v.literal('markdown'), markdown: str, label: v.exactOptional(str) }),
  v.object({
    type: v.literal('code'),
    code: str,
    language: v.exactOptional(str),
    filename: v.exactOptional(str),
    label: v.exactOptional(str),
  }),
  v.object({
    type: v.literal('checklist'),
    items: v.array(toolChecklistItemSchema),
    label: v.exactOptional(str),
  }),
  v.object({
    type: v.literal('table'),
    columns: strArray,
    rows: v.array(strArray),
    label: v.exactOptional(str),
  }),
  v.object({ type: v.literal('diff'), change: toolFileChangeSchema }),
  v.object({
    type: v.literal('media'),
    mediaId: str,
    mediaType: str,
    name: v.exactOptional(str),
    width: v.exactOptional(num),
    height: v.exactOptional(num),
    bytes: v.exactOptional(num),
  }),
]);
const toolActivitySchema = v.object({
  operation: toolOperationSchema,
  label: v.exactOptional(str),
  subject: v.exactOptional(toolSubjectSchema),
  input: v.exactOptional(v.unknown()),
  facts: v.exactOptional(v.array(toolFactSchema)),
  changes: v.exactOptional(v.array(toolFileChangeSchema)),
  content: v.exactOptional(v.array(toolContentSchema)),
  error: v.exactOptional(str),
  nativeName: v.exactOptional(str),
});
const blockSchema = v.variant('type', [
  v.object({ type: v.literal('text'), text: str }),
  v.object({ type: v.literal('thinking'), text: str }),
  v.object({
    type: v.literal('tool_call'),
    id: str,
    name: str,
    input: v.exactOptional(v.unknown()),
    status: toolStatusSchema,
    result: v.exactOptional(v.unknown()),
    title: v.exactOptional(str),
    kind: v.exactOptional(toolKindSchema),
    locations: v.exactOptional(v.array(v.object({ path: str, line: v.exactOptional(num) }))),
    activity: v.exactOptional(toolActivitySchema),
    briefHidden: v.exactOptional(boolean),
    output: v.exactOptional(str),
  }),
  v.object({
    type: v.literal('diff'),
    toolId: v.exactOptional(str),
    path: str,
    change: v.exactOptional(v.picklist(['create', 'edit', 'delete', 'move'])),
    unified: v.exactOptional(str),
  }),
  v.object({
    type: v.literal('subagent'),
    agentId: str,
    parentToolId: v.exactOptional(str),
    title: v.exactOptional(str),
    status: v.picklist(['running', 'ok', 'failed', 'cancelled']),
  }),
  v.object({
    type: v.literal('task'),
    taskId: str,
    title: v.exactOptional(str),
    kind: v.exactOptional(v.picklist(['shell', 'agent', 'monitor', 'other'])),
    status: v.picklist(['running', 'ok', 'failed', 'cancelled']),
    output: v.exactOptional(str),
  }),
  v.object({
    type: v.literal('compaction'),
    status: v.picklist(['started', 'completed', 'failed']),
    tokensBefore: v.exactOptional(num),
    tokensAfter: v.exactOptional(num),
  }),
  v.object({ type: v.literal('notice'), level: v.picklist(['info', 'warning']), message: str }),
  v.object({ type: v.literal('retry'), attempt: num, reason: str, willRetry: boolean }),
  v.object({
    type: v.literal('attention'),
    requestId: str,
    kind: attentionKindSchema,
    title: str,
    detail: v.exactOptional(str),
    options: v.exactOptional(v.array(attentionOptionSchema)),
    questions: v.exactOptional(v.array(questionSchema)),
    outcome: v.exactOptional(attentionOutcomeSchema),
    at: num,
  }),
  v.object({
    type: v.literal('plan'),
    title: v.exactOptional(str),
    steps: v.array(v.object({ title: str, status: v.exactOptional(str) })),
  }),
  v.object({ type: v.literal('usage'), ...usageSchema.entries }),
  v.object({
    type: v.literal('error'),
    message: str,
    code: v.exactOptional(str),
    failureClass: v.exactOptional(failureClassSchema),
  }),
]);

const attachmentMetaSchema = v.object({
  id: v.exactOptional(str),
  name: str,
  mediaType: v.exactOptional(str),
  size: v.exactOptional(num),
  previewUrl: v.exactOptional(str),
  uri: v.exactOptional(str),
});
const sessionMentionSchema = v.object({
  sessionId: str,
  title: str,
  adapterId: v.exactOptional(str),
});
const promptReferenceFields = {
  id: str,
  kind: str,
  name: str,
  detail: str,
  path: str,
  range: v.exactOptional(v.object({ start: num, end: num })),
  context: v.exactOptional(str),
  snippet: v.exactOptional(str),
  data: v.exactOptional(recordUnknown),
};

const messagePromptReferenceSchema = v.object({
  ...promptReferenceFields,
  relPath: v.exactOptional(str),
  token: v.exactOptional(str),
});

const promptReferenceSchema = v.object({
  ...promptReferenceFields,
  token: str,
  serialized: str,
  sessionId: v.exactOptional(str),
  adapterId: v.exactOptional(str),
  excerpt: v.exactOptional(str),
  profileId: v.exactOptional(str),
  model: v.exactOptional(v.nullable(str)),
  costTier: v.exactOptional(costTierSchema),
  agentOptions: v.exactOptional(
    v.looseObject({
      role: v.exactOptional(str),
      name: v.exactOptional(str),
      workspaceMode: v.exactOptional(workspaceModeSchema),
      baseRef: v.exactOptional(str),
      fromParticipantId: v.exactOptional(str),
      dependsOn: v.exactOptional(strArray),
      includeDirty: v.exactOptional(boolean),
      effort: v.exactOptional(str),
      permissionMode: v.exactOptional(str),
      maxCostTier: v.exactOptional(costTierSchema),
      autoSettle: v.exactOptional(autoSettleSchema),
    }),
  ),
});
const coordinationTargetSchema = v.object({
  referenceId: str,
  kind: v.picklist(['agent-session', 'agent-profile']),
  label: str,
  name: str,
  role: v.exactOptional(str),
  sessionId: v.exactOptional(str),
  profileId: v.exactOptional(str),
  adapterId: v.exactOptional(str),
  model: v.exactOptional(v.nullable(str)),
  costTier: v.exactOptional(costTierSchema),
  workspaceMode: v.exactOptional(workspaceModeSchema),
  agentOptions: v.exactOptional(
    v.custom<NonNullable<MessageCoordinationTarget['agentOptions']>>(
      (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
    ),
  ),
});

export const messageSchema = v.object({
  id: str,
  sessionId: str,
  seq: num,
  at: num,
  role: v.picklist(['user', 'assistant', 'tool', 'system']),
  blocks: v.array(blockSchema),
  attentionId: v.exactOptional(str),
  model: v.exactOptional(str),
  turnId: v.exactOptional(str),
  agentId: v.exactOptional(str),
  recall: v.exactOptional(messageRecallSchema),
  attachments: v.exactOptional(v.array(attachmentMetaSchema)),
  sessionMentions: v.exactOptional(v.array(sessionMentionSchema)),
  promptReferences: v.exactOptional(v.array(messagePromptReferenceSchema)),
  coordinationTargets: v.exactOptional(v.array(coordinationTargetSchema)),
  syntheticText: v.exactOptional(boolean),
  clientRequestId: v.exactOptional(str),
});

const preAuthorizeSchema = v.object({ allow: strArray, deny: strArray });

export const sessionSchema = v.object({
  id: str,
  adapterId: str,
  parentSessionId: v.nullable(str),
  cwd: str,
  title: v.exactOptional(str),
  state: sessionStateSchema,
  nativeId: v.nullable(str),
  adopted: v.exactOptional(v.literal(true)),
  forkFrom: v.nullable(str),
  mcpServers: v.exactOptional(v.array(mcpServerSpecSchema)),
  mcpStatus: v.exactOptional(v.array(mcpServerStatusSchema)),
  commands: v.array(commandSchema),
  model: v.exactOptional(str),
  activeModel: v.exactOptional(str),
  permissionMode: v.exactOptional(str),
  availableModes: v.array(permissionModeSchema),
  modeCurrent: v.exactOptional(str),
  effort: v.exactOptional(str),
  activeEffort: v.exactOptional(str),
  availableEfforts: v.exactOptional(v.array(effortLevelSchema)),
  usage: v.exactOptional(usageSchema),
  quota: v.exactOptional(v.array(quotaWindowSchema)),
  createdAt: num,
  updatedAt: num,
  lastSeq: num,
  pendingAttention: strArray,
  generation: num,
  error: v.exactOptional(str),
  preAuthorized: boolean,
  onNoAnswer: onNoAnswerSchema,
  preAuthorize: v.nullable(preAuthorizeSchema),
  configOptions: v.exactOptional(v.array(configOptionSchema)),
  suggestions: v.exactOptional(strArray),
  workspaceId: str,
  seen: boolean,
  archived: v.exactOptional(boolean),
  titleSource: v.exactOptional(v.picklist(['user', 'harness'])),
  authSnapshot: v.exactOptional(
    v.object({ mode: str, account: v.exactOptional(str), provider: v.exactOptional(str) }),
  ),
});

export const sessionDraftSchema = v.object({
  sessionId: str,
  text: str,
  references: v.array(promptReferenceSchema),
  updatedAt: num,
});

export const promptHistoryEntrySchema = v.object({
  id: num,
  sessionId: v.nullable(str),
  workspaceId: str,
  text: str,
  createdAt: num,
});

export const promptAcceptedSchema = v.object({
  sessionId: str,
  turnId: v.exactOptional(str),
  queued: v.exactOptional(boolean),
  accepted: v.literal(true),
  state: sessionStateSchema,
});

export const compactionOutcomeSchema = v.object({
  status: v.picklist(['completed', 'failed', 'unknown']),
  tokensBefore: v.exactOptional(num),
  tokensAfter: v.exactOptional(num),
  message: v.exactOptional(str),
});

export const sessionViewChunkSchema = v.object({
  index: num,
  startLine: num,
  endLine: num,
  lineCount: num,
  wordCount: num,
  cursor: str,
});

export const sessionViewSchema = v.object({
  sessionId: str,
  view: viewKindSchema,
  source: recallSourceSchema,
  projectionHeadSeq: num,
  markdown: str,
  lines: strArray,
  pointers: v.array(viewPointerSchema),
  totalLines: num,
  tokens: num,
  truncated: boolean,
  compactSummary: v.exactOptional(boolean),
  redactionCount: v.exactOptional(num),
  chunks: v.exactOptional(v.array(sessionViewChunkSchema)),
  cursor: v.exactOptional(str),
  nextCursor: v.exactOptional(str),
});

export const pointerResolutionSchema = v.object({
  sessionId: str,
  source: recallSourceSchema,
  projectionHeadSeq: num,
  currentHeadSeq: num,
  startLine: num,
  endLine: num,
  lines: strArray,
  markdown: str,
  stale: boolean,
  truncated: boolean,
  redactionCount: v.exactOptional(num),
});

export const recallConfigSchema = v.object({
  scope: v.exactOptional(recallScopeSchema),
  maxSessions: v.exactOptional(num),
  maxTokens: v.exactOptional(num),
  minScore: v.exactOptional(num),
  timeoutMs: v.exactOptional(num),
  include: v.exactOptional(
    v.object({ adapterIds: v.exactOptional(strArray), sessionIds: v.exactOptional(strArray) }),
  ),
  exclude: v.exactOptional(v.object({ sessionIds: v.exactOptional(strArray) })),
  redact: v.exactOptional(boolean),
});

const recallCandidateSchema = v.object({
  sessionId: str,
  title: v.exactOptional(str),
  adapterId: str,
  cwd: str,
  updatedAt: num,
  score: num,
  reason: str,
  snippets: v.array(
    v.object({
      seq: num,
      role: str,
      excerpt: str,
      pointer: v.exactOptional(viewPointerSchema),
      blockType: v.exactOptional(str),
      line: v.exactOptional(num),
      blockRange: v.exactOptional(v.object({ startLine: num, endLine: num })),
    }),
  ),
  view: v.exactOptional(sessionViewSchema),
});

export const recallPreviewSchema = v.object({
  query: str,
  candidates: v.array(recallCandidateSchema),
  totalTokens: num,
  scope: v.exactOptional(recallScopeSchema),
});

export const recallStatsSchema = v.object({
  sessions: num,
  chunks: num,
  dbBytes: v.exactOptional(num),
  indexVersion: v.exactOptional(num),
  sources: v.exactOptional(v.record(str, num)),
});

export const nativeHistoryPageSchema = v.object({
  messages: v.array(messageSchema),
  nextCursor: v.exactOptional(str),
});

export const healthInfoSchema = v.object({
  ok: boolean,
  version: str,
  startedAt: num,
  uptimeMs: num,
});

export const logEntrySchema = v.object({
  id: num,
  ts: num,
  level: v.picklist(['debug', 'info', 'warn', 'error']),
  source: v.custom<LogSource>(
    (value) =>
      value === 'core' || value === 'web' || (typeof value === 'string' && value.startsWith('plugin:')),
  ),
  message: str,
  data: v.exactOptional(recordUnknown),
});

export const logsResponseSchema = v.object({
  entries: v.array(logEntrySchema),
  lastId: num,
});

export const attentionAnswerResponseSchema = v.object({
  acceptance: v.picklist([
    'accepted',
    'already_answered',
    'stale_generation',
    'unknown_request',
    'expired',
    'not_supported',
    'not_permitted',
  ]),
  requestId: str,
  sessionId: str,
});

export const policyDecisionSchema = v.object({
  action: v.picklist(['allow_once', 'allow_always', 'reject_once', 'reject_always', 'abort', 'defer']),
  rule: v.nullable(
    v.object({
      source: v.picklist(['policy', 'default', 'adapter']),
      index: v.exactOptional(num),
      match: v.exactOptional(str),
    }),
  ),
  reason: str,
});

export const loginResultSchema = v.object({ ok: boolean, detail: str });

export const authTokenResponseDecoder = schemaDecoder(authTokenResponseSchema);
export const authRefreshDecoder = schemaDecoder(v.object({ accessToken: str, expiresAt: num }));
export const sessionDecoder = schemaDecoder(sessionSchema);
export const sessionsListDecoder = schemaDecoder(v.array(sessionSchema));
export const messagesDecoder = schemaDecoder(v.array(messageSchema));
export const messageDecoder = schemaDecoder(messageSchema);
export const viewDecoder = schemaDecoder(sessionViewSchema);
export const recallConfigDecoder = schemaDecoder(recallConfigSchema);
export const recallPreviewDecoder = schemaDecoder(recallPreviewSchema);
export const recallStatsDecoder = schemaDecoder(recallStatsSchema);
export const pointerResolutionDecoder = schemaDecoder(pointerResolutionSchema);
export const compactionOutcomeDecoder = schemaDecoder(compactionOutcomeSchema);
export const promptAcceptedDecoder = schemaDecoder(promptAcceptedSchema);
export const sessionDraftDecoder = schemaDecoder(sessionDraftSchema);
export const promptHistoryDecoder = schemaDecoder(v.array(promptHistoryEntrySchema));
export const nativeHistoryDecoder = schemaDecoder(nativeHistoryPageSchema);
export const commandsDecoder = schemaDecoder(v.array(commandSchema));
export const mcpStatusDecoder = schemaDecoder(v.array(mcpServerStatusSchema));
export const loginResultDecoder = schemaDecoder(loginResultSchema);
export const authStatusDecoder = schemaDecoder(authStatusResponseSchema);
export const healthDecoder = schemaDecoder(healthInfoSchema);
export const logsResponseDecoder = schemaDecoder(logsResponseSchema);
export const logEntryDecoder = schemaDecoder(logEntrySchema);
export const attentionListDecoder = schemaDecoder(v.array(attentionRequestSchema));
export const attentionAnswerDecoder = schemaDecoder(attentionAnswerResponseSchema);
export const policyDecisionDecoder = schemaDecoder(policyDecisionSchema);
export const workspaceDecoder = schemaDecoder(workspaceSchema);
export const workspacesDecoder = schemaDecoder(v.array(workspaceSchema));
export const paneDecoder = schemaDecoder(paneSchema);
export const panesDecoder = schemaDecoder(v.array(paneSchema));
export const subworkspaceDecoder = schemaDecoder(subworkspaceSchema);
export const fsDirsDecoder = schemaDecoder(fsDirsResponseSchema);
export const fsFilesDecoder = schemaDecoder(fsFilesResponseSchema);
export const uploadedAttachmentDecoder = schemaDecoder(uploadedAttachmentSchema);
export const unknownArrayDecoder = schemaDecoder(unknownArray);
export const objectDecoder = schemaDecoder(v.record(str, v.unknown()));

export type AuthTokenResponseContract = v.InferOutput<typeof authTokenResponseSchema>;
