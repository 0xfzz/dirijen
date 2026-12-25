/**
 * Message and session wire contracts for interface C.
 *
 * Types only. Re-exported from `../api.ts` so the public contract surface is
 * unchanged.
 */
import type { Message as CoreMessage, Session as CoreSession } from '@dirijen/protocol';

import type { AgentAttachOptions, AgentSpawnOptions, PromptReferenceData } from '../prompt-reference.ts';
import type { CostTier, WorkspaceMode } from '../vocabularies.ts';

export interface MessageAttachment {
  id?: string;
  name: string;
  mediaType?: string;
  size?: number;
  previewUrl?: string;
  uri?: string;
}

export interface UploadedAttachment {
  id: string;
  name: string;
  mediaType: string;
  size: number;
  uri: string;
  previewUrl: string;
  /** Workspace-relative path under `.ansambel/attachments/` when uploaded for a session. */
  workspacePath?: string;
}

export interface MessageSessionMention {
  sessionId: string;
  title: string;
  adapterId?: string;
}

export interface MessagePromptReference {
  id: string;
  /** Registered prompt-reference kind; plugin-defined kinds stay open. */
  kind: string;
  name: string;
  detail: string;
  path: string;
  relPath?: string;
  token?: string;
  range?: { start: number; end: number };
  context?: string;
  snippet?: string;
  /** Kind-specific structured payload sanitized by the registered kind spec. */
  data?: PromptReferenceData;
}

export interface MessageCoordinationTarget {
  readonly referenceId: string;
  readonly kind: 'agent-session' | 'agent-profile';
  readonly label: string;
  readonly name: string;
  readonly role?: string | undefined;
  /** Agent-session targets only: the mentioned session id. */
  readonly sessionId?: string | undefined;
  /** Agent-profile targets only: the catalog profile id. */
  readonly profileId?: string | undefined;
  readonly adapterId?: string | undefined;
  readonly model?: string | null | undefined;
  readonly costTier?: CostTier | undefined;
  readonly workspaceMode?: WorkspaceMode | undefined;
  readonly agentOptions?: AgentAttachOptions | AgentSpawnOptions | undefined;
}

export interface Message extends CoreMessage {
  /** Client-owned attachment metadata for user prompts staged or submitted from the web UI. */
  attachments?: MessageAttachment[];
  /** Client-owned explicitly mentioned sessions attached to a user prompt. */
  sessionMentions?: MessageSessionMention[];
  /** Client-owned explicitly mentioned files, selections, git diffs, or annotated images attached to a user prompt. */
  promptReferences?: MessagePromptReference[];
  /** Mention-intent metadata for composer delegation references; the coordinator prepares targets via CLI. */
  coordinationTargets?: MessageCoordinationTarget[];
  /** True when fallback prompt copy was generated because the user sent attachments or mentions with no prose. */
  syntheticText?: boolean;
  /**
   * Client-generated correlation id carried only by a LOCAL optimistic user
   * bubble (see `PromptBody.clientRequestId`): the live fold matches it
   * against the `clientRequestId` echoed on `prompt.submitted`/`steer.sent`
   * and drops the bubble, so server text transforms (synthetic attachment
   * text, reference digests, plugin rewrites) never duplicate the prompt.
   * Authoritative messages projected from the log do not carry it.
   */
  clientRequestId?: string;
}

/**
 * Core's `Block` union, recovered from the public entrypoint: the entrypoint
 * exports `Message` but not `Block`, and a second declaration here would be a
 * copy. `blocks[number]` is the union itself.
 */
export type Block = Message['blocks'][number];
export type MessageRole = Message['role'];

/** The full transcript block vocabulary the UI must render (13 variants). */
export type BlockType = Block['type'];

export interface SessionAuthSnapshot {
  mode: string;
  account?: string;
  provider?: string;
}

export interface Session extends Omit<CoreSession, 'state'> {
  workspaceId: string;
  state: CoreSession['state'] | 'done';
  seen: boolean;
  archived?: boolean;
  titleSource?: 'user' | 'harness';
  authSnapshot?: SessionAuthSnapshot;
}

export interface SessionFilter {
  adapterId?: string;
  workspaceId?: string;
  state?: Session['state'] | Session['state'][];
  parentSessionId?: string | null;
  needingAttention?: boolean;
  archived?: boolean;
}
