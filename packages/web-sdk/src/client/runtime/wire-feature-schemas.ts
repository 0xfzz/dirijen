import * as v from 'valibot';
import { DELEGATION_STATES } from '../../contracts/delegation.ts';
import { PLUGIN_AUTO_MODES } from '../../contracts/plugin-auto.ts';
import { RECIPE_SOURCES } from '../../contracts/recipe-mentions.ts';
import { logEntrySchema, sessionSchema } from './wire-core-schemas.ts';
import { schemaDecoder } from './wire-decode.ts';
import { decoratedAdapterInfoSchema } from './wire-domain-schemas.ts';
import {
  autoSettleSchema,
  boolean,
  coordWorkspaceModeSchema,
  costTierSchema,
  fileKindSchema,
  nullableStr,
  num,
  recordUnknown,
  str,
  strArray,
} from './wire-primitives.ts';
import { paneSchema, subworkspaceSchema, workspaceSchema } from './wire-ui-schemas.ts';

const filesListSchema = v.object({
  kind: v.literal('directory'),
  path: str,
  entries: v.array(
    v.object({
      name: str,
      path: str,
      kind: v.picklist(['directory', 'file', 'symlink', 'other']),
      fileKind: v.exactOptional(fileKindSchema),
      size: v.exactOptional(num),
      mtimeMs: v.exactOptional(num),
    }),
  ),
  truncated: boolean,
  total: num,
});

const filesTextSchema = v.object({
  kind: v.literal('text'),
  path: str,
  fileKind: fileKindSchema,
  text: str,
  size: num,
  mtimeMs: num,
  truncated: boolean,
  binary: boolean,
});

const filesSearchSchema = v.object({
  kind: v.literal('search'),
  query: str,
  matches: v.array(v.object({ path: str, name: str })),
  truncated: boolean,
});

const gitErrorVariant = v.object({ state: v.literal('error'), code: str, message: str });
const gitHistorySchema = v.variant('state', [
  v.object({
    state: v.literal('ok'),
    commits: v.array(
      v.object({
        sha: str,
        shortSha: str,
        subject: str,
        author: str,
        date: str,
      }),
    ),
  }),
  gitErrorVariant,
]);
const gitStatusSchema = v.variant('state', [
  v.object({
    state: v.literal('ok'),
    files: v.array(
      v.object({
        path: str,
        oldPath: v.exactOptional(str),
        status: str,
        additions: num,
        deletions: num,
        binary: boolean,
        untracked: boolean,
        hiddenBy: v.exactOptional(str),
      }),
    ),
    omittedFiles: num,
  }),
  gitErrorVariant,
]);
const gitPatchesSchema = v.variant('state', [
  v.object({
    state: v.literal('ok'),
    patches: str,
    fragments: v.array(
      v.object({
        path: str,
        state: v.picklist(['ok', 'empty', 'binary', 'vetoed', 'over-cap', 'error']),
        patch: v.exactOptional(str),
        reason: v.exactOptional(str),
        omittedBytes: v.exactOptional(num),
      }),
    ),
  }),
  gitErrorVariant,
]);
const gitBlobSchema = v.variant('state', [
  v.object({ state: v.literal('ok'), text: str, truncated: boolean }),
  v.object({ state: v.literal('vetoed'), reason: str }),
  gitErrorVariant,
]);
const gitContextSchema = v.object({
  cwd: str,
  isGitRepo: boolean,
  repoRoot: v.exactOptional(str),
  relativeSubdir: v.exactOptional(str),
  branch: v.exactOptional(v.nullable(str)),
  detached: v.exactOptional(boolean),
  unborn: v.exactOptional(boolean),
  headShortSha: v.exactOptional(str),
  upstream: v.exactOptional(str),
  ahead: v.exactOptional(num),
  behind: v.exactOptional(num),
  changedCount: v.exactOptional(num),
  isLinkedWorktree: v.exactOptional(boolean),
});

const coordinationCatalogProfileSchema = v.object({
  id: str,
  title: str,
  adapterId: str,
  model: nullableStr,
  costTier: costTierSchema,
  capabilities: strArray,
  goodFor: str,
  avoidFor: v.exactOptional(str),
  effort: v.exactOptional(str),
  permissionMode: v.exactOptional(str),
  ready: boolean,
  unavailableReason: v.exactOptional(str),
  source: str,
});
const discoveredCatalogAdapterSchema = v.object({
  adapterId: str,
  adapterName: str,
  selectable: boolean,
  ready: boolean,
  models: v.array(
    v.object({
      id: str,
      name: v.exactOptional(str),
      contextWindow: v.exactOptional(num),
    }),
  ),
});
const coordRunSchema = v.object({
  id: str,
  originSessionId: nullableStr,
  cwd: str,
  kind: v.exactOptional(str),
  title: v.exactOptional(str),
  state: v.picklist(['active', 'completed', 'failed', 'cancelled']),
  meta: v.exactOptional(recordUnknown),
  deadlineAt: v.nullable(num),
  createdAt: num,
  updatedAt: num,
});
const coordStateEntrySchema = v.object({
  rootId: str,
  key: str,
  value: v.unknown(),
  version: num,
  updatedBy: str,
  updatedAt: num,
});
const coordCapsSchema = v.object({
  maxDepth: num,
  maxConcurrent: num,
  maxParticipants: num,
  maxTurnsPerParticipant: num,
  maxMessagesPerRoot: num,
  turnTimeoutMs: num,
  maxCostTier: costTierSchema,
  allowUncatalogedModels: boolean,
  maxTotalTurns: v.exactOptional(num),
  maxRunDurationMs: v.exactOptional(num),
});
const coordWorkspaceSchema = v.object({
  id: str,
  participantId: str,
  rootCwd: str,
  worktreePath: str,
  branch: str,
  baseCommit: str,
  mode: v.exactOptional(coordWorkspaceModeSchema),
  baseRef: v.exactOptional(str),
  fromParticipantId: v.exactOptional(str),
  createdAt: num,
  integratedAt: v.nullable(num),
});
const coordWorkspaceDiffSchema = v.object({
  worktreePath: str,
  branch: str,
  baseCommit: str,
  stat: str,
  patch: str,
  untracked: strArray,
});
const coordIntegrateResultSchema = v.object({
  status: v.picklist(['integrated', 'discarded', 'conflict']),
  dryRun: v.exactOptional(boolean),
  message: v.exactOptional(str),
});
const coordParticipantSchema = v.object({
  id: str,
  address: str,
  rootId: str,
  parentId: nullableStr,
  depth: num,
  role: str,
  name: v.exactOptional(str),
  sessionId: nullableStr,
  profileId: v.exactOptional(str),
  adapterId: nullableStr,
  model: nullableStr,
  effort: v.exactOptional(str),
  costTier: v.exactOptional(costTierSchema),
  cwd: v.exactOptional(str),
  state: str,
  turnCount: num,
  caps: v.exactOptional(coordCapsSchema),
  autoSettle: v.exactOptional(autoSettleSchema),
  wakeParentOnEvent: v.exactOptional(boolean),
  workspace: v.exactOptional(coordWorkspaceSchema),
  dependsOn: v.exactOptional(strArray),
  onDepFailure: v.exactOptional(v.picklist(['fail', 'cancel', 'run_anyway'])),
  inspectParticipantIds: v.exactOptional(strArray),
  meta: v.exactOptional(recordUnknown),
  report: v.exactOptional(
    v.object({
      outcome: str,
      summary: str,
      artifacts: v.exactOptional(v.array(v.object({ label: str, path: str }))),
    }),
  ),
  reportSource: v.exactOptional(v.picklist(['explicit_cli', 'implicit_turn_end'])),
  error: v.exactOptional(str),
  createdAt: num,
  updatedAt: num,
});
const coordMessageSchema = v.object({
  id: str,
  seq: num,
  rootId: v.exactOptional(str),
  from: str,
  to: str,
  threadId: v.exactOptional(str),
  replyToId: v.exactOptional(str),
  kind: str,
  status: v.picklist(['pending', 'delivered', 'answered', 'expired']),
  body: str,
  options: v.exactOptional(strArray),
  answer: v.exactOptional(str),
  meta: v.exactOptional(recordUnknown),
  idempotencyKey: v.exactOptional(str),
  createdAt: num,
  resolvedAt: v.nullable(num),
  deliveryState: v.exactOptional(v.picklist(['pending', 'sending', 'delivered', 'undeliverable'])),
});
const coordJournalEventSchema = v.object({
  seq: num,
  type: str,
  rootId: v.exactOptional(str),
  subjectId: v.exactOptional(str),
  data: recordUnknown,
  ts: num,
});
const coordinationRunSnapshotSchema = v.object({
  sessionId: nullableStr,
  rootId: nullableStr,
  run: v.exactOptional(v.nullable(coordRunSchema)),
  selfParticipant: v.nullable(coordParticipantSchema),
  caps: v.exactOptional(coordCapsSchema),
  participants: v.array(coordParticipantSchema),
  messages: v.array(coordMessageSchema),
  stateEntries: v.exactOptional(v.array(coordStateEntrySchema)),
  events: v.array(coordJournalEventSchema),
  headSeq: num,
  truncated: boolean,
  pendingAnswerCount: num,
});
const coordinationRecipeReferenceSchema = v.object({ path: str, content: str });
const coordinationRecipeSchema = v.object({
  id: str,
  name: str,
  description: str,
  source: v.picklist(RECIPE_SOURCES),
  version: str,
  phases: strArray,
  initialPhase: str,
  skillName: str,
  skillDigest: str,
  viewerKind: str,
  body: str,
  references: v.array(coordinationRecipeReferenceSchema),
  recipeData: v.exactOptional(v.unknown()),
  defaultMaxCostTier: v.exactOptional(costTierSchema),
  editable: boolean,
});
const pluginAgentToolInfoSchema = v.object({
  name: str,
  description: str,
  readOnly: boolean,
  destructive: v.exactOptional(boolean),
});
const pluginAutoModeSchema = v.picklist(PLUGIN_AUTO_MODES);
const pluginAgentToolPluginSchema = v.object({
  id: str,
  displayName: str,
  description: v.exactOptional(str),
  summary: v.exactOptional(str),
  toolNames: strArray,
  tools: v.array(pluginAgentToolInfoSchema),
  stateScopes: v.exactOptional(strArray),
  readOnly: boolean,
  destructive: boolean,
  hasGuide: boolean,
  agent: v.exactOptional(v.object({ claims: strArray, useWhen: str, avoidWhen: v.exactOptional(str) })),
  autoMode: v.exactOptional(pluginAutoModeSchema),
});

const serverInfoSchema = v.object({
  name: str,
  version: str,
  contractVersion: num,
  startedAt: num,
  cwd: str,
  attentionTimeoutMs: v.exactOptional(num),
  turnTimeoutMs: num,
  adapters: v.array(decoratedAdapterInfoSchema),
});
const isEnvelopeEvent = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  typeof (value as Record<string, unknown>)['type'] === 'string';
type AgentEventLike = Extract<import('../../contracts/index.ts').StreamItem, { stream: 'agent' }>['event'];
type RuntimeEventLike = Extract<
  import('../../contracts/index.ts').StreamItem,
  { stream: 'runtime' }
>['event'];
const streamItemSchema = v.union([
  v.object({
    stream: v.literal('agent'),
    seq: num,
    at: num,
    sessionId: str,
    adapterId: str,
    parentSessionId: nullableStr,
    turnId: v.exactOptional(str),
    event: v.custom<AgentEventLike>(isEnvelopeEvent),
  }),
  v.object({
    stream: v.literal('runtime'),
    seq: num,
    at: num,
    sessionId: nullableStr,
    event: v.custom<RuntimeEventLike>(isEnvelopeEvent),
  }),
  v.object({
    stream: v.literal('plugin'),
    seq: num,
    at: num,
    sessionId: nullableStr,
    pluginId: str,
    event: v.looseObject({ type: str, data: v.exactOptional(v.unknown()) }),
  }),
  v.object({
    stream: v.literal('pane'),
    seq: num,
    at: num,
    sessionId: v.null(),
    paneId: str,
    event: v.union([
      v.object({ type: v.literal('pane.created'), pane: paneSchema }),
      v.object({ type: v.literal('pane.updated'), pane: paneSchema }),
      v.object({ type: v.literal('pane.deleted') }),
    ]),
  }),
]);

export const filesListDecoder = schemaDecoder(filesListSchema);
export const filesTextDecoder = schemaDecoder(filesTextSchema);
export const filesSearchDecoder = schemaDecoder(filesSearchSchema);
export const gitContextDecoder = schemaDecoder(gitContextSchema);
export const gitHistoryDecoder = schemaDecoder(gitHistorySchema);
export const gitStatusDecoder = schemaDecoder(gitStatusSchema);
export const gitPatchDecoder = schemaDecoder(gitPatchesSchema);
export const gitBlobDecoder = schemaDecoder(gitBlobSchema);

export const coordinationCatalogDecoder = schemaDecoder(
  v.object({ entries: v.array(coordinationCatalogProfileSchema) }),
);
export const coordinationCatalogGetDecoder = schemaDecoder(
  v.object({
    entry: v.nullable(coordinationCatalogProfileSchema),
    profile: v.nullable(coordinationCatalogProfileSchema),
  }),
);
export const coordinationRecommendDecoder = schemaDecoder(
  v.object({ recommendations: v.array(coordinationCatalogProfileSchema) }),
);
export const coordinationDiscoverDecoder = schemaDecoder(
  v.object({ adapters: v.array(discoveredCatalogAdapterSchema) }),
);
export const coordinationEntryDecoder = schemaDecoder(v.object({ entry: coordinationCatalogProfileSchema }));
export const coordinationRemovedDecoder = schemaDecoder(v.object({ removed: boolean }));
export const coordinationRunsDecoder = schemaDecoder(v.object({ runs: v.array(coordRunSchema) }));
export const coordinationAdoptDecoder = schemaDecoder(
  v.object({ participant: coordParticipantSchema, run: v.nullable(coordRunSchema) }),
);
export const coordinationRunDecoder = schemaDecoder(v.object({ run: coordRunSchema }));
export const coordinationSnapshotDecoder = schemaDecoder(coordinationRunSnapshotSchema);
export const coordinationStateListDecoder = schemaDecoder(
  v.object({ entries: v.array(coordStateEntrySchema) }),
);
export const coordinationStateGetDecoder = schemaDecoder(
  v.object({ entry: v.nullable(coordStateEntrySchema) }),
);
export const coordinationStatePutDecoder = schemaDecoder(v.object({ entry: coordStateEntrySchema }));
export const coordinationDeletedDecoder = schemaDecoder(v.object({ deleted: boolean }));
export const coordinationParticipantsDecoder = schemaDecoder(
  v.object({ participants: v.array(coordParticipantSchema) }),
);
export const coordinationParticipantDetailDecoder = schemaDecoder(
  v.object({
    participant: coordParticipantSchema,
    workspace: v.nullable(coordWorkspaceSchema),
    pendingMessages: v.array(coordMessageSchema),
  }),
);
export const coordinationWorkspaceDiffDecoder = schemaDecoder(coordWorkspaceDiffSchema);
export const coordinationParticipantCancelDecoder = schemaDecoder(
  v.object({ participant: v.nullable(coordParticipantSchema) }),
);
export const coordinationIntegrateDecoder = schemaDecoder(coordIntegrateResultSchema);
export const coordinationMessagesDecoder = schemaDecoder(v.object({ messages: v.array(coordMessageSchema) }));
export const coordinationJournalDecoder = schemaDecoder(
  v.object({ headSeq: num, events: v.array(coordJournalEventSchema), truncated: boolean }),
);
export const coordinationJournalEventDecoder = schemaDecoder(v.object({ event: coordJournalEventSchema }));
export const coordinationMessageDecoder = schemaDecoder(v.object({ message: coordMessageSchema }));
export const coordinationRecipesDecoder = schemaDecoder(
  v.object({ recipes: v.array(coordinationRecipeSchema) }),
);
export const coordinationRecipeDecoder = schemaDecoder(
  v.object({ recipe: v.nullable(coordinationRecipeSchema) }),
);
export const coordinationRecipeUpsertDecoder = schemaDecoder(v.object({ recipe: coordinationRecipeSchema }));
export const coordinationRecipeRemovedDecoder = schemaDecoder(v.object({ removed: boolean }));
export const pluginAgentToolsDecoder = schemaDecoder(
  v.object({ plugins: v.array(pluginAgentToolPluginSchema) }),
);
export const pluginAgentModeDecoder = schemaDecoder(v.object({ id: str, mode: pluginAutoModeSchema }));

export const serverInfoDecoder = schemaDecoder(serverInfoSchema);
export const openUiConfigDecoder = schemaDecoder(v.object({ enabled: boolean }));
export const streamItemDecoder = schemaDecoder(streamItemSchema);
export const logStreamEntryDecoder = schemaDecoder(logEntrySchema);
export const bootstrapDecoder = schemaDecoder(
  v.object({
    info: serverInfoSchema,
    sessions: v.array(sessionSchema),
    workspaces: v.array(workspaceSchema),
    panes: v.array(paneSchema),
  }),
);
export const worktreeCreateDecoder = schemaDecoder(
  v.object({
    workspace: workspaceSchema,
    subworkspace: subworkspaceSchema,
  }),
);

export const delegationSchema = v.object({
  id: str,
  sourceSessionId: str,
  targetSessionId: str,
  clientRequestId: str,
  brief: str,
  includeContext: boolean,
  state: v.picklist(DELEGATION_STATES),
  turnId: nullableStr,
  turnSeq: v.nullable(num),
  resultSummary: nullableStr,
  resultTruncated: boolean,
  error: nullableStr,
  consumedAt: v.nullable(num),
  createdAt: num,
  updatedAt: num,
});
export const delegationDecoder = schemaDecoder(v.object({ delegation: delegationSchema }));
export const delegationsDecoder = schemaDecoder(v.object({ delegations: v.array(delegationSchema) }));
