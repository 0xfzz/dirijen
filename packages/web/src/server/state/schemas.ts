/**
 * Runtime schemas for rows persisted by the web state store and legacy state
 * files. These are the single decoding boundary for web-owned SQLite JSON.
 */

import type {
  MessageAttachment,
  MessageCoordinationTarget,
  MessagePromptReference,
  MessageSessionMention,
  Pane,
  PromptReference,
  SessionAuthSnapshot,
} from '@dirijen/web-sdk';
import * as v from 'valibot';
import { autoSettleSchema, costTierSchema, workspaceModeSchema } from '../schema-primitives.ts';
import type { StoredTurnAttachmentRecord } from './attachment-correlator.ts';

const finiteNumber = v.pipe(v.number(), v.finite());
const stringArray = v.array(v.string());

const mentionRangeSchema = v.looseObject({
  start: finiteNumber,
  end: finiteNumber,
});

const messageAttachmentSchema = v.looseObject({
  id: v.exactOptional(v.string()),
  name: v.string(),
  mediaType: v.exactOptional(v.string()),
  size: v.exactOptional(finiteNumber),
  previewUrl: v.exactOptional(v.string()),
  uri: v.exactOptional(v.string()),
});

const messageSessionMentionSchema = v.looseObject({
  sessionId: v.string(),
  title: v.string(),
  adapterId: v.exactOptional(v.string()),
});

const agentOptionsSchema = v.looseObject({
  role: v.exactOptional(v.string()),
  name: v.exactOptional(v.string()),
  workspaceMode: v.exactOptional(workspaceModeSchema),
  baseRef: v.exactOptional(v.string()),
  fromParticipantId: v.exactOptional(v.string()),
  dependsOn: v.exactOptional(stringArray),
  includeDirty: v.exactOptional(v.boolean()),
  effort: v.exactOptional(v.string()),
  permissionMode: v.exactOptional(v.string()),
  maxCostTier: v.exactOptional(costTierSchema),
  autoSettle: v.exactOptional(autoSettleSchema),
});

const messagePromptReferenceSchema = v.looseObject({
  id: v.string(),
  kind: v.string(),
  name: v.string(),
  detail: v.string(),
  path: v.string(),
  relPath: v.exactOptional(v.string()),
  token: v.exactOptional(v.string()),
  range: v.exactOptional(mentionRangeSchema),
  context: v.exactOptional(v.string()),
  snippet: v.exactOptional(v.string()),
  data: v.exactOptional(v.record(v.string(), v.unknown())),
});

const messageCoordinationTargetSchema = v.looseObject({
  referenceId: v.string(),
  kind: v.picklist(['agent-session', 'agent-profile']),
  label: v.string(),
  name: v.string(),
  role: v.exactOptional(v.string()),
  sessionId: v.exactOptional(v.string()),
  profileId: v.exactOptional(v.string()),
  adapterId: v.exactOptional(v.string()),
  model: v.exactOptional(v.nullable(v.string())),
  costTier: v.exactOptional(costTierSchema),
  workspaceMode: v.exactOptional(workspaceModeSchema),
  agentOptions: v.exactOptional(agentOptionsSchema),
});

const storedTurnAttachmentRecordSchema = v.looseObject({
  attachments: v.array(messageAttachmentSchema),
  sessionMentions: v.exactOptional(v.array(messageSessionMentionSchema)),
  promptReferences: v.exactOptional(v.array(messagePromptReferenceSchema)),
  coordinationTargets: v.exactOptional(v.array(messageCoordinationTargetSchema)),
  syntheticText: v.exactOptional(v.boolean()),
});

const attachmentMapSchema = v.record(v.string(), storedTurnAttachmentRecordSchema);

const storedAttachmentsPayloadSchema = v.looseObject({
  promptAttachments: v.exactOptional(attachmentMapSchema),
  turnAttachments: v.exactOptional(attachmentMapSchema),
});

export const promptReferenceSchema = v.looseObject({
  id: v.string(),
  kind: v.pipe(
    v.string(),
    v.check((value) => value.trim() !== '', 'kind must be a non-empty string'),
  ),
  name: v.string(),
  detail: v.string(),
  token: v.string(),
  path: v.string(),
  range: v.exactOptional(mentionRangeSchema),
  context: v.exactOptional(v.string()),
  serialized: v.string(),
  snippet: v.exactOptional(v.string()),
  sessionId: v.exactOptional(v.string()),
  adapterId: v.exactOptional(v.string()),
  excerpt: v.exactOptional(v.string()),
  profileId: v.exactOptional(v.string()),
  model: v.exactOptional(v.nullable(v.string())),
  costTier: v.exactOptional(costTierSchema),
  agentOptions: v.exactOptional(agentOptionsSchema),
  data: v.exactOptional(v.record(v.string(), v.unknown())),
});

const paneSettingsSchema = v.looseObject({
  template: v.exactOptional(v.string()),
  slots: v.exactOptional(v.array(v.nullable(v.string()))),
  sizes: v.exactOptional(v.record(v.string(), finiteNumber)),
  maximizedSessionId: v.exactOptional(v.string()),
});

const paneSchema = v.looseObject({
  id: v.string(),
  name: v.string(),
  sessionIds: stringArray,
  createdAt: finiteNumber,
  settings: v.exactOptional(paneSettingsSchema),
});

const authSnapshotSchema = v.looseObject({
  mode: v.string(),
  account: v.exactOptional(v.string()),
  provider: v.exactOptional(v.string()),
});

const sessionMetaSchema = v.looseObject({
  workspaceId: v.string(),
  seen: v.exactOptional(v.boolean()),
  unreadTurn: v.exactOptional(v.boolean()),
  archived: v.exactOptional(v.boolean()),
  customTitle: v.exactOptional(v.string()),
  titleSource: v.exactOptional(v.picklist(['user', 'harness'])),
  authSnapshot: v.exactOptional(authSnapshotSchema),
  promptAttachments: v.exactOptional(attachmentMapSchema),
  turnAttachments: v.exactOptional(attachmentMapSchema),
});

const legacyWorkspaceSchema = v.looseObject({
  id: v.string(),
  name: v.exactOptional(v.string()),
  createdAt: v.exactOptional(finiteNumber),
});

export const workspaceRowSchema = v.looseObject({
  id: v.string(),
  name: v.string(),
  created_at: finiteNumber,
  panes_json: v.nullable(v.string()),
});

export const sessionMetaRowSchema = v.looseObject({
  session_id: v.string(),
  workspace_id: v.string(),
  seen: finiteNumber,
  unread_turn: finiteNumber,
  archived: finiteNumber,
  custom_title: v.nullable(v.string()),
  title_source: v.nullable(v.string()),
  auth_snapshot_json: v.nullable(v.string()),
  prompt_attachments_json: v.nullable(v.string()),
});

export const paneRowSchema = v.looseObject({
  id: v.string(),
  name: v.string(),
  session_ids_json: v.string(),
  settings_json: v.nullable(v.string()),
  created_at: finiteNumber,
});

export type StoredWorkspace = {
  id: string;
  name: string;
  createdAt: number;
  panes?: Pane[];
};

export type StoredSessionMeta = {
  workspaceId: string;
  seen?: boolean;
  unreadTurn?: boolean;
  archived?: boolean;
  customTitle?: string;
  titleSource?: 'user' | 'harness';
  authSnapshot?: SessionAuthSnapshot;
  /** Keyed by monotonic event `seq` (`String(seq)`) so attachments never collide when `turnId` resets across restarts. */
  promptAttachments?: Record<string, StoredTurnAttachmentRecord>;
  /** Legacy turnId-keyed map from earlier state files; ignored whenever a `turnId` appears more than once. */
  turnAttachments?: Record<string, StoredTurnAttachmentRecord>;
};

export type StoredPane = Pane;

export function decodePromptReference(value: unknown): PromptReference | undefined {
  const parsed = v.safeParse(promptReferenceSchema, value);
  return parsed.success ? parsed.output : undefined;
}

export function decodePromptReferences(raw: unknown): PromptReference[] {
  if (!Array.isArray(raw)) return [];
  const out: PromptReference[] = [];
  for (const item of raw) {
    const decoded = decodePromptReference(item);
    if (decoded !== undefined) out.push(decoded);
  }
  return out;
}

export function decodePane(value: unknown): Pane | undefined {
  const parsed = v.safeParse(paneSchema, value);
  return parsed.success ? parsed.output : undefined;
}

export function decodePanes(raw: unknown): Pane[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: Pane[] = [];
  for (const item of raw) {
    const decoded = decodePane(item);
    if (decoded !== undefined) out.push(decoded);
  }
  return out.length > 0 ? out : undefined;
}

export function decodePaneSettings(raw: unknown): Pane['settings'] | undefined {
  const parsed = v.safeParse(paneSettingsSchema, raw);
  return parsed.success ? parsed.output : undefined;
}

export function decodeStoredAttachments(
  raw: unknown,
): Pick<StoredSessionMeta, 'promptAttachments' | 'turnAttachments'> | undefined {
  const parsed = v.safeParse(storedAttachmentsPayloadSchema, raw);
  if (!parsed.success) return undefined;
  return {
    ...(parsed.output.promptAttachments !== undefined
      ? { promptAttachments: parsed.output.promptAttachments }
      : {}),
    ...(parsed.output.turnAttachments !== undefined
      ? { turnAttachments: parsed.output.turnAttachments }
      : {}),
  };
}

export function decodeLegacyWorkspace(value: unknown): Partial<StoredWorkspace> | undefined {
  const parsed = v.safeParse(legacyWorkspaceSchema, value);
  if (!parsed.success) return undefined;
  const id = parsed.output.id.trim();
  if (id === '') return undefined;
  return {
    id,
    ...(parsed.output.name !== undefined ? { name: parsed.output.name } : {}),
    ...(parsed.output.createdAt !== undefined ? { createdAt: parsed.output.createdAt } : {}),
  };
}

export function decodeAuthSnapshot(value: unknown): SessionAuthSnapshot | undefined {
  const parsed = v.safeParse(authSnapshotSchema, value);
  return parsed.success ? parsed.output : undefined;
}

export function decodeStoredSessionMeta(value: unknown): StoredSessionMeta | undefined {
  const parsed = v.safeParse(sessionMetaSchema, value);
  return parsed.success ? parsed.output : undefined;
}

export type StoredAttachmentRecord = StoredTurnAttachmentRecord;
export type StoredAttachmentMention = MessageSessionMention;
export type StoredAttachmentReference = MessagePromptReference;
export type StoredAttachmentTarget = MessageCoordinationTarget;
export type StoredAttachmentItem = MessageAttachment;
