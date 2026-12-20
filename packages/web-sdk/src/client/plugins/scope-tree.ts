/**
 * Hierarchical `ScopeTree`, focus tracking, and typed `ScopedCapabilityRegistry`.
 *
 * Replaces ad-hoc global emitters (e.g. single-listener prompt broadcast) with
 * scope-matched resolution so multi-pane layouts target ONLY the invoked or
 * currently focused pane/session/surface.
 */

import type { UploadedAttachment } from '../../contracts/api.ts';
import type { PromptReference } from '../../contracts/prompt-reference.ts';

export interface ScopeSnapshot {
  readonly scopeId?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly paneId?: string | undefined;
  readonly paneSlotIndex?: number | undefined;
  readonly sessionId?: string | undefined;
  readonly runId?: string | undefined;
  readonly participantId?: string | undefined;
  readonly channelSlug?: string | undefined;
  readonly surface?: string | undefined;
  readonly targetId?: string | undefined;
  readonly meta?: Readonly<Record<string, unknown>> | undefined;
}

export interface CapabilityToken<TCapability> {
  readonly id: string;
  readonly description?: string | undefined;
  /** Phantom carrier preserving `TCapability` inference cleanly across calls. */
  readonly __capability?: TCapability | undefined;
}

export function defineCapability<TCapability>(
  id: string,
  description?: string,
): CapabilityToken<TCapability> {
  return { id, ...(description !== undefined ? { description } : {}) };
}

export interface TextBufferSnapshot {
  readonly text: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

export interface TextBufferCapability {
  getSnapshot(): TextBufferSnapshot;
  replace(text: string): void;
  insertAtCursor(text: string): void;
  append(text: string): void;
  submit(options?: { readonly onBusy?: 'queue' | 'steer' }): void;
  focus(): void;
}

export interface TranscriptViewportCapability {
  scrollToBottom(): void;
  scrollToMessage(messageId: string): void;
}

export interface PaneGridCapability {
  focusSlot(slotIndexOrSessionId: number | string): void;
}

export interface InspectorCapability {
  openPanel(panelId: string): void;
  close(): void;
  activePanel(): string | null;
  isOpen(): boolean;
}

export interface ShellActionCapability {
  openInspectorPanel(panelId: string): void;
  openSessions(sessionIds: readonly string[]): void;
  openSessionsInSplit(sessionIds: readonly string[]): void;
  openSettingsSection(section: string): void;
  focusComposer(): void;
  insertComposerMention(
    kind: 'agent-profile' | 'agent-session',
    payload: { readonly profileId?: string; readonly sessionId?: string; readonly label?: string },
  ): void;
}

export interface ComposerAttachmentCapability {
  readonly sessionId: string;
  uploadAttachment(input: {
    readonly blob: Blob;
    readonly name: string;
    readonly mediaType?: string | undefined;
  }): Promise<UploadedAttachment>;
  addUploadedAttachment(uploaded: UploadedAttachment): boolean;
  /** Attach a structured mention (annotation, etc.) to the composer tray. */
  addPromptReference?(reference: PromptReference): boolean;
  appendContext(text: string): boolean;
  removeUploadedAttachment(id: string): Promise<void>;
}

export const TextBufferCapabilityToken = defineCapability<TextBufferCapability>(
  'dirijen.textBuffer',
  'Focused text input / composer draft buffer',
);
export const ComposerAttachmentCapabilityToken = defineCapability<ComposerAttachmentCapability>(
  'dirijen.composerAttachments',
  'Active composer attachment and context injection port',
);
export const TranscriptViewportCapabilityToken = defineCapability<TranscriptViewportCapability>(
  'dirijen.transcriptViewport',
  'Active transcript viewport controls',
);
export const PaneGridCapabilityToken = defineCapability<PaneGridCapability>(
  'dirijen.paneGrid',
  'Active split pane grid controls',
);
export const InspectorCapabilityToken = defineCapability<InspectorCapability>(
  'dirijen.inspector',
  'Right-hand inspector panel controls',
);
export const ShellActionCapabilityToken = defineCapability<ShellActionCapability>(
  'dirijen.shellActions',
  'Narrow host action port for opening panels/sessions/settings and inserting composer mentions',
);

export const StandardCapabilities = {
  TextBuffer: TextBufferCapabilityToken,
  ComposerAttachments: ComposerAttachmentCapabilityToken,
  TranscriptViewport: TranscriptViewportCapabilityToken,
  PaneGrid: PaneGridCapabilityToken,
  Inspector: InspectorCapabilityToken,
  ShellActions: ShellActionCapabilityToken,
} as const;

interface CapabilityEntry<T = unknown> {
  readonly id: number;
  readonly tokenId: string;
  readonly scope: ScopeSnapshot;
  readonly instance: T;
}

const providers = new Map<string, CapabilityEntry[]>();
const scopeListeners = new Set<() => void>();
let scopeVersion = 0;
let nextEntryId = 1;
let activeScope: ScopeSnapshot = {};

function emitScopeChange(): void {
  scopeVersion += 1;
  for (const listener of scopeListeners) {
    listener();
  }
}

export function subscribeScopeRuntime(listener: () => void): () => void {
  scopeListeners.add(listener);
  return () => {
    scopeListeners.delete(listener);
  };
}

export function getScopeRuntimeSnapshot(): number {
  return scopeVersion;
}

export function getActiveScope(): ScopeSnapshot {
  return activeScope;
}

export function setActiveScope(scope: ScopeSnapshot): void {
  if (
    activeScope.scopeId === scope.scopeId &&
    activeScope.workspaceId === scope.workspaceId &&
    activeScope.paneId === scope.paneId &&
    activeScope.paneSlotIndex === scope.paneSlotIndex &&
    activeScope.sessionId === scope.sessionId &&
    activeScope.surface === scope.surface &&
    activeScope.targetId === scope.targetId
  ) {
    return;
  }
  activeScope = scope;
  emitScopeChange();
}

export function mergeScopes(parent: ScopeSnapshot, child: ScopeSnapshot): ScopeSnapshot {
  return {
    ...parent,
    ...Object.fromEntries(Object.entries(child).filter(([, value]) => value !== undefined)),
    ...(parent.meta || child.meta ? { meta: { ...(parent.meta ?? {}), ...(child.meta ?? {}) } } : {}),
  };
}

export function provideScopedCapability<TCapability>(
  token: CapabilityToken<TCapability>,
  scope: ScopeSnapshot,
  instance: TCapability,
): () => void {
  const entry: CapabilityEntry<TCapability> = {
    id: nextEntryId++,
    tokenId: token.id,
    scope,
    instance,
  };
  const list = providers.get(token.id) ?? [];
  list.push(entry as CapabilityEntry);
  providers.set(token.id, list);
  emitScopeChange();

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const current = providers.get(token.id);
    if (!current) return;
    const idx = current.indexOf(entry as CapabilityEntry);
    if (idx >= 0) current.splice(idx, 1);
    if (current.length === 0) providers.delete(token.id);
    emitScopeChange();
  };
}

function matchScore(candidate: ScopeSnapshot, target: ScopeSnapshot): number {
  let score = 0;
  if (target.targetId !== undefined) {
    if (candidate.targetId === target.targetId) score += 1000;
    else if (candidate.targetId !== undefined) return -1;
  }
  if (target.surface !== undefined) {
    if (candidate.surface === target.surface) score += 200;
  }
  if (target.sessionId !== undefined) {
    if (candidate.sessionId === target.sessionId) score += 120;
    else if (candidate.sessionId !== undefined) return -1;
  }
  if (target.paneSlotIndex !== undefined) {
    if (candidate.paneSlotIndex === target.paneSlotIndex) score += 60;
    else if (candidate.paneSlotIndex !== undefined) return -1;
  }
  if (target.paneId !== undefined) {
    if (candidate.paneId === target.paneId) score += 40;
    else if (candidate.paneId !== undefined) return -1;
  }
  if (target.workspaceId !== undefined) {
    if (candidate.workspaceId === target.workspaceId) score += 20;
    else if (candidate.workspaceId !== undefined) return -1;
  }
  return score;
}

/**
 * Resolve a typed capability handle matched to `explicitScope` (or the focused
 * active scope when omitted). Returns `undefined` when no live provider matches.
 */
export function resolveScopedCapability<TCapability>(
  token: CapabilityToken<TCapability>,
  explicitScope?: ScopeSnapshot,
): TCapability | undefined {
  const list = providers.get(token.id);
  if (!list || list.length === 0) return undefined;
  const target = explicitScope ?? activeScope;
  let best: CapabilityEntry | undefined;
  let bestScore = -1;
  for (const entry of list) {
    const score = matchScore(entry.scope, target);
    if (
      score >= 0 &&
      (best === undefined || score > bestScore || (score === bestScore && entry.id > best.id))
    ) {
      best = entry;
      bestScore = score;
    }
  }
  return best?.instance as TCapability | undefined;
}
