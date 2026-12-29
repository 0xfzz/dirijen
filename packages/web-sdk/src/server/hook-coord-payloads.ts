/**
 * Coordination and agent-tool hook payload contracts.
 *
 * Split out of `hook-specs.ts` to keep the hook registry compact; re-exported
 * through `hook-specs.ts` so public type imports stay unchanged.
 */
import type {
  CoordinationRecipeDto,
  CoordParticipantDto,
  CoordWorkspaceDto,
} from '../contracts/coordination.ts';

export type CoordBeforeSpawnPayload = {
  input: Record<string, unknown>;
  resolved: {
    profileId?: string;
    adapterId: string;
    model: string | null;
    costTier: string;
    effort?: string;
  };
  rootId: string;
  cancel?: boolean;
  reason?: string;
};
export type CoordBeforeMessagePayload = {
  input: Record<string, unknown>;
  cancel?: boolean;
  reason?: string;
};
export type CoordBeforeIntegratePayload = {
  participant: CoordParticipantDto;
  lease: CoordWorkspaceDto;
  strategy: string;
  cancel?: boolean;
  reason?: string;
};
export type CoordAfterIntegratePayload = {
  participant: CoordParticipantDto;
  lease: CoordWorkspaceDto;
  strategy: string;
  status: string;
};
export type CoordBeforeCancelPayload = {
  participant: CoordParticipantDto;
  reason?: string;
  cascade?: boolean;
  cancel?: boolean;
};
export type CoordBeforeEscalatePayload = {
  participant: CoordParticipantDto;
  request: unknown;
  cancel?: boolean;
  reason?: string;
};
export type CoordBeforeRunCreatePayload = {
  input: Record<string, unknown>;
  cancel?: boolean;
  reason?: string;
};
export type CoordBeforeStateWritePayload = {
  rootId: string;
  key: string;
  value: unknown;
  updatedBy?: string;
  expectedVersion?: number;
  cancel?: boolean;
  reason?: string;
};
export type CoordBeforeStateDeletePayload = {
  rootId: string;
  key: string;
  expectedVersion?: number;
  cancel?: boolean;
  reason?: string;
};
export type CoordCatalogEntryPayload = {
  id: string;
  title: string;
  adapterId: string;
  model: string | null;
  effort?: string;
  permissionMode?: string;
  costTier: string;
  capabilities: readonly string[];
  goodFor: string;
  avoidFor?: string;
  priority: number;
  enabled: boolean;
  source: string;
  updatedAt: number;
};
export type CoordBeforeCatalogUpsertPayload = {
  id: string;
  body: Record<string, unknown>;
  cancel?: boolean;
  reason?: string;
};
export type CoordBeforeCatalogRemovePayload = {
  id: string;
  scope?: string;
  cwd?: string;
  cancel?: boolean;
  reason?: string;
};
export type CoordBeforeRecipeCompilePayload = {
  sessionId?: string;
  recipeId?: string;
  references?: unknown[];
  cwd?: string;
  cancel?: boolean;
  reason?: string;
};
export type CoordBeforeRecipeUpsertPayload = {
  id: string;
  body: Record<string, unknown>;
  scope?: string;
  cwd?: string;
  cancel?: boolean;
  reason?: string;
};
export type CoordAfterRecipeUpsertPayload = { recipe: CoordinationRecipeDto };
export type CoordBeforeRecipeRemovePayload = {
  id: string;
  scope?: string;
  cwd?: string;
  cancel?: boolean;
  reason?: string;
};
export type CoordAfterRecipeRemovePayload = { id: string; removed: boolean };
export type AgentToolsBeforeExecutePayload = {
  pluginId: string;
  toolName: string;
  canonicalId: string;
  sessionId: string;
  workspaceId?: string;
  cwd: string;
  callId: string;
  readOnly: boolean;
  args: unknown;
  cancel?: boolean;
  reason?: string;
  [key: string]: unknown;
};
export type AgentToolsAfterExecutePayload = {
  pluginId: string;
  toolName: string;
  canonicalId: string;
  sessionId: string;
  workspaceId?: string;
  cwd: string;
  callId: string;
  readOnly: boolean;
  args: unknown;
  ok: boolean;
  result?: unknown;
  error?: { readonly code: string; readonly message: string };
  durationMs: number;
  [key: string]: unknown;
};

/** Rewrite the wording of a child's first brief; content only. */
export type CoordBeforeDispatchPayload = {
  input: Record<string, unknown>;
  brief: string;
  cancel?: boolean;
  reason?: string;
};
/** Rewrite the text of a wake before it reaches the recipient; `cancel` skips the wake. */
export type CoordBeforeWakePayload = {
  target: CoordParticipantDto;
  text: string;
  messageIds: readonly string[];
  cancel?: boolean;
};
/** Rewrite the summary a participant settles with; the outcome cannot change. */
export type CoordBeforeSettlePayload = {
  participant: CoordParticipantDto;
  report: { outcome: string; summary: string };
  summary?: string;
};

/** Fires before a harness session opens, whoever asked for it. A veto denies the launch. */
export type AgentBeforeLaunchPayload = {
  readonly sessionId: string;
  readonly adapterId: string;
  readonly cwd: string;
  readonly model?: string;
  cancel?: boolean;
  reason?: string;
};

/**
 * Fires before a prompt or steer reaches a harness, whoever sent it (web, coordinator, wake).
 * A hook may rewrite `text` (the user message) or veto; it cannot touch anything else.
 */
export type AgentBeforePromptPayload = {
  readonly sessionId: string;
  readonly adapterId: string;
  readonly cwd: string;
  readonly model?: string;
  readonly origin: 'prompt' | 'steer';
  text: string;
  cancel?: boolean;
  reason?: string;
};
