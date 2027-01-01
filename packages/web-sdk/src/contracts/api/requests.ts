/**
 * Route request-body wire contracts for interface C.
 *
 * Types only. Re-exported from `../api.ts` so the public contract surface is
 * unchanged.
 */
import type { AttentionOutcome, ForkOptions, PromptOpts, RecallScope } from '@dirijen/protocol';

import type { PromptReference } from '../prompt-reference.ts';
import type { WorkspacePane, WorkspacePaneSettings } from './pane-workspace.ts';

export interface CreateWorkspaceBody {
  name: string;
}

export interface UpdateWorkspaceBody {
  name?: string;
  panes?: WorkspacePane[];
}

export interface CreatePaneBody {
  id?: string;
  name: string;
  sessionIds?: string[];
  settings?: WorkspacePaneSettings;
}

export interface UpdatePaneBody {
  name?: string;
  sessionIds?: string[];
  settings?: WorkspacePaneSettings;
}

export interface CreateWorktreeBody {
  /** Path of a git folder belonging to the workspace (defaults to the workspace's first git folder). */
  repoCwd?: string;
  /** New branch name to create and check out in the new worktree. */
  branch: string;
  /** Optional starting point ref (e.g. `main`). */
  baseBranch?: string;
}

export interface DeleteWorktreeBody {
  worktreeCwd: string;
  force?: boolean;
}

export interface PromptAttachmentInput {
  id?: string;
  uri?: string;
  name?: string;
  mediaType?: string;
}

export interface PromptBody {
  text?: string;
  interactive?: boolean;
  timeoutMs?: number;
  effort?: string;
  onBusy?: NonNullable<PromptOpts['onBusy']>;
  /**
   * Opaque client-generated correlation id for this submission (e.g.
   * `req_<uuid>`), echoed on `prompt.submitted`/`steer.sent` so the client
   * reconciles its optimistic bubble by id regardless of server text
   * transforms. Generate one per submit; never reuse across submissions.
   */
  clientRequestId?: string;
  attachments?: PromptAttachmentInput[];
  /**
   * Composer references riding alongside `text`. `session`-kind references
   * are resolved by the server into a recall digest prepended to the prompt;
   * the visible draft text is never mutated into a wall of digest text.
   */
  references?: PromptReference[];
  /** Per-prompt recall tuning (explicit mentions only). */
  recall?: NonNullable<PromptOpts['recall']>;
}

export interface RecallPreviewBody {
  text?: string;
  scope?: RecallScope;
  maxSessions?: number;
  maxTokens?: number;
}

export interface UpdateOpenUiConfigBody {
  enabled: boolean;
}

export interface ResumeLatestBody {
  adapterId?: string;
  archived?: boolean;
}

export interface ResumeNativeBody {
  adapterId: string;
  nativeId: string;
  cwd: string;
  workspaceId: string;
  title?: string;
  model?: string;
  permissionMode?: string;
  effort?: string;
}

export interface ForkBody {
  title?: string;
  model?: string;
  permissionMode?: string;
  effort?: string;
  onNoAnswer?: ForkOptions['onNoAnswer'];
}

export interface RollbackBody {
  turnId: string;
}

export interface RenameBody {
  title: string;
}

export interface ArchiveBody {
  archived?: boolean;
}

export interface SetSessionWorkspaceBody {
  workspaceId: string;
}

export interface UpdateSessionDraftBody {
  text: string;
  references?: PromptReference[];
}

export interface ShellBody {
  command: string;
}

export interface SteerBody {
  text: string;
  clientRequestId?: string;
  references?: PromptReference[];
  recall?: NonNullable<PromptOpts['recall']>;
}

export interface SetModelBody {
  model: string | null;
}

export interface SetModeBody {
  permissionMode: string | null;
}

export interface SetEffortBody {
  effort: string | null;
}

export interface SetConfigBody {
  optionId: string;
  value: string | boolean;
}

export interface AttentionAnswerBody {
  optionId?: string;
  answers?: Record<string, string | string[]>;
  type?: AttentionOutcome['type'];
  values?: Record<string, unknown>;
  sessionId?: string;
  generation?: number;
}

export interface PolicyLoadBody {
  file: string;
}

export interface AuthStatusResponse {
  authEnabled: boolean;
  authenticated: boolean;
  expiresAt?: number;
}

export interface AuthLoginBody {
  password: string;
  tokenDelivery?: 'cookie' | 'json';
}

export interface AuthTokenResponse {
  accessToken: string;
  expiresAt: number;
  expiresInSeconds: number;
}

export interface AuthJsonTokenResponse extends AuthTokenResponse {
  refreshToken: string;
  refreshExpiresAt: number;
}
