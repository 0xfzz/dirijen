/**
 * Client-owned UI & workspace state for `@dirijen/web`.
 *
 * `@dirijen/protocol` owns only protocol lifecycle (`idle`, `working`, `blocked`,
 * `cancelled`, `errored`, `exited`, `unknown`) and raw session `cwd`. Strict
 * folderless workspace ownership (`workspaces`), unread indicators (`seen` /
 * `done`), custom user labels (`rename` / `titleSource`), sidebar visibility
 * (`archive`), per-session composer drafts, prompt history, and attachment
 * bindings live here backed by SQLite.
 */

import { join } from 'node:path';
import type { CoordService } from '@dirijen/coordination';
import { createStateMediaStore, type MediaStorePort } from '@dirijen/platform';
import type { FileSystem } from '@dirijen/platform/fs';
import type {
  Message as CoreMessage,
  Session as CoreSession,
  RecallConfig,
  StreamItem,
} from '@dirijen/protocol';
import type {
  CreatePaneBody,
  MessageAttachment,
  MessageCoordinationTarget,
  MessagePromptReference,
  MessageSessionMention,
  OpenUiConfig,
  Pane,
  PromptHistoryEntry,
  PromptReference,
  SessionAuthSnapshot,
  SessionDraft,
  UpdatePaneBody,
  Message as WebMessage,
  Session as WebSession,
  Workspace,
  WorkspacePane,
} from '@dirijen/web-sdk';
import type { PluginCoordinationDrive, PluginCoordinationView } from '@dirijen/web-sdk/server';
import { createCoordinationAdapter } from './client-state/coordination.ts';
import { ATTENTION_RANK } from './client-state/decoration.ts';
import {
  decorateMessages as decorateMessagesForEntry,
  decorateStreamItem as decorateStreamItemWith,
} from './client-state/messages.ts';
import { createOpenUiConfigStore } from './client-state/openui-settings.ts';
import { createPersistQueue } from './client-state/persistence.ts';
import { createRecallConfigStore } from './client-state/recall-settings.ts';
import { type AttachmentStore, createAttachmentStore } from './files/attachments.ts';
import { HttpError } from './http.ts';
import {
  attachmentMapsOf,
  bindPendingPromptAttachments,
  isAttachmentReferencedInMeta,
  type PendingTurnEntry,
  type StoredTurnAttachmentRecord,
  savePromptAttachmentRecord,
} from './state/attachment-correlator.ts';
import { createPaneEventBus, type PaneEventBus } from './state/pane-events.ts';
import { createPaneRegistry, type PaneRegistry } from './state/pane-service.ts';
import { RECALL_CONFIG_FILE_NAME } from './state/recall-config.ts';
import type { StoredSessionMeta } from './state/schemas.ts';
import { openWebDatabase, type WebDatabase } from './state/sqlite-db.ts';
import { createSqliteStateStore, type StateStore } from './state/store.ts';
import { createWorkspaceRegistry } from './state/workspace-service.ts';

type StoredTurnAttachments = StoredTurnAttachmentRecord;
type SessionMeta = StoredSessionMeta;

export { decorateAdapterInfo, decorateMode } from './client-state/decoration.ts';
export { readPolicyRulesFile } from './policy-file.ts';

export interface ClientState {
  readonly attachments: AttachmentStore;
  /** Content-addressed runtime media store (absent for in-memory test state). */
  readonly media?: MediaStorePort | undefined;
  readonly paneEvents: PaneEventBus;
  listWorkspaces(): Workspace[];
  getWorkspace(id: string): Workspace;
  createWorkspace(input: { name: string }): Promise<Workspace>;
  updateWorkspace(id: string, input: { name?: string; panes?: WorkspacePane[] }): Promise<Workspace>;
  deleteWorkspace(id: string): Promise<void>;
  listPanes(): Pane[];
  getPane(id: string): Pane;
  createPane(input: CreatePaneBody): Promise<Pane>;
  updatePane(id: string, input: UpdatePaneBody): Promise<Pane>;
  deletePane(id: string): Promise<void>;
  sessionIdsInWorkspace(workspaceId: string): string[];
  onSessionCreated(session: CoreSession, workspaceId: string): Promise<WebSession>;
  onPromptSubmitted(id: string, rawText?: string, authSnapshot?: SessionAuthSnapshot): Promise<void>;
  onResumed(session: CoreSession): Promise<WebSession>;
  onDeleted(id: string): Promise<void>;
  markSeen(session: CoreSession): Promise<WebSession>;
  rename(session: CoreSession, title: string): Promise<WebSession>;
  archive(session: CoreSession, archived: boolean): Promise<WebSession>;
  setWorkspace(session: CoreSession, workspaceId: string): Promise<WebSession>;
  getDraft(sessionId: string): SessionDraft | null;
  saveDraft(sessionId: string, text: string, references: readonly PromptReference[]): SessionDraft | null;
  clearDraft(sessionId: string): void;
  listPromptHistory(opts?: {
    sessionId?: string;
    workspaceId?: string;
    q?: string;
    limit?: number;
  }): PromptHistoryEntry[];
  preparePromptAttachments(
    sessionId: string,
    afterSeq: number,
    text: string,
    attachments: readonly MessageAttachment[],
    syntheticText?: boolean,
    sessionMentions?: readonly MessageSessionMention[],
    promptReferences?: readonly MessagePromptReference[],
    coordinationTargets?: readonly MessageCoordinationTarget[],
  ): { cancel: () => void; bindSeq: (seq: number) => Promise<void> };
  reconcilePendingAttachments(sessionId: string, history: readonly StreamItem[]): Promise<void>;
  isAttachmentReferenced(attachmentId: string): boolean;
  decorateSession(session: CoreSession): WebSession;
  listSessions(
    sessions: CoreSession[],
    filter?: { archived?: boolean; state?: string; workspaceId?: string },
  ): WebSession[];
  decorateMessages(sessionId: string, messages: readonly CoreMessage[]): WebMessage[];
  decorateStreamItem(item: StreamItem): StreamItem;
  getRecallConfig(): RecallConfig;
  setRecallConfig(config: RecallConfig): Promise<RecallConfig>;
  getOpenUiConfig(): OpenUiConfig;
  setOpenUiConfig(config: OpenUiConfig): Promise<OpenUiConfig>;
  readonly coordination: PluginCoordinationView;
  /** Drive surface behind the `coordination:drive` capability; the plugin context gates it. */
  readonly coordinationDrive: PluginCoordinationDrive;
  setCoordinationService(service: CoordService): void;
  close(): Promise<void>;
}

export interface ClientStateOptions {
  readonly fs?: FileSystem;
  readonly now?: () => number;
}

export async function createClientState(
  stateDir?: string,
  injectedStore?: StateStore,
  injectedDb?: WebDatabase,
  options: ClientStateOptions = {},
): Promise<ClientState> {
  const ownedDb = injectedDb ? null : await openWebDatabase(stateDir, true);
  const webDb = injectedDb ?? ownedDb ?? undefined;
  const store = injectedStore ?? createSqliteStateStore(stateDir, webDb);
  const attachments = await createAttachmentStore(
    stateDir,
    webDb,
    options.fs,
    options.now !== undefined ? { now: options.now } : {},
  );
  const media = stateDir !== undefined ? createStateMediaStore(stateDir) : undefined;

  const meta = new Map<string, SessionMeta>();
  const pendingTurns = new Map<string, PendingTurnEntry[]>();
  const coordination = createCoordinationAdapter();
  const recallConfigFile = stateDir !== undefined ? join(stateDir, RECALL_CONFIG_FILE_NAME) : undefined;
  const recallSettings = await createRecallConfigStore(store, { stateDir, recallConfigFile });
  const openUiSettings = await createOpenUiConfigStore(store);

  const persist = async (): Promise<void> => {
    await store.save({
      workspaces: [...workspaceRegistry.map.values()],
      meta: Object.fromEntries(meta),
      panes: [...paneRegistry.map.values()],
    });
  };

  const persistenceQueue = createPersistQueue(persist);
  const {
    enqueue: enqueuePersist,
    execute: executePersist,
    schedule: schedulePersist,
    flush: flushPersistence,
  } = persistenceQueue;

  let paneRegistry: PaneRegistry;
  const captureDeferredState = () => ({
    meta: structuredClone([...meta]),
    pendingTurns: structuredClone([...pendingTurns]),
    panes: paneRegistry.listPanes(),
  });
  const restoreDeferredState = (snapshot: ReturnType<typeof captureDeferredState>): void => {
    meta.clear();
    for (const [id, entry] of snapshot.meta) meta.set(id, entry);
    pendingTurns.clear();
    for (const [id, queue] of snapshot.pendingTurns) pendingTurns.set(id, queue);
    paneRegistry.seedFromLoaded(snapshot.panes);
  };
  const mutateMetadata = <T>(
    operation: () => { readonly value: T; readonly changedPanes?: readonly Pane[] },
  ): Promise<T> =>
    executePersist(async () => {
      const snapshot = captureDeferredState();
      const { value, changedPanes = [] } = operation();
      try {
        await persist();
      } catch (error) {
        restoreDeferredState(snapshot);
        throw error;
      }
      for (const pane of changedPanes) paneEvents.publish({ type: 'pane.updated', pane });
      return value;
    });

  const workspaceRegistry = createWorkspaceRegistry({
    persist,
    execute: executePersist,
    capture: captureDeferredState,
    restore: (snapshot) => restoreDeferredState(snapshot as ReturnType<typeof captureDeferredState>),
    onPanesChanged(panes) {
      for (const pane of panes) paneEvents.publish({ type: 'pane.updated', pane });
    },
    onWorkspaceDeleted(workspaceId) {
      const changed: Pane[] = [];
      for (const [sessionId, entry] of meta.entries()) {
        if (entry.workspaceId === workspaceId) {
          const removedFromSessionIds = new Set(paneRegistry.listPanes().map((pane) => pane.id));
          paneRegistry.removeSessionFromPanes(sessionId, false);
          for (const pane of paneRegistry.listPanes()) {
            if (removedFromSessionIds.has(pane.id) && !pane.sessionIds.includes(sessionId)) {
              changed.push(pane);
            }
          }
          pendingTurns.delete(sessionId);
          meta.delete(sessionId);
        }
      }
      return changed;
    },
  });

  const paneEvents = createPaneEventBus();
  paneRegistry = createPaneRegistry({
    persist,
    execute: executePersist,
    publishEvent: paneEvents.publish,
  });

  const { map: workspaces, requireWorkspaceRecord } = workspaceRegistry;

  const loaded = await store.load();
  workspaceRegistry.seedFromLoaded(loaded.workspaces);
  const seedPanes: Pane[] = [...(loaded.panes ?? [])];
  if (seedPanes.length === 0) {
    // One-time import of any panes previously nested inside workspaces.
    for (const ws of loaded.workspaces) {
      if (ws.panes) seedPanes.push(...ws.panes);
    }
  }
  paneRegistry.seedFromLoaded(seedPanes);
  for (const [id, entry] of Object.entries(loaded.meta)) {
    if (entry.workspaceId && workspaces.has(entry.workspaceId)) {
      meta.set(id, entry);
    }
  }

  const requireSessionMeta = (sessionId: string): SessionMeta => {
    const entry = meta.get(sessionId);
    if (!entry || !workspaces.has(entry.workspaceId)) {
      throw new HttpError(409, 'WORKSPACE_NOT_FOUND', `session '${sessionId}' has no valid workspace`);
    }
    return entry;
  };

  const stateFor = (sessionId: string, rawState: CoreSession['state']): WebSession['state'] => {
    const entry = meta.get(sessionId);
    if (rawState === 'idle' && entry?.unreadTurn && !entry.seen) return 'done';
    return rawState;
  };

  const decorateSession = (session: CoreSession): WebSession => {
    const entry = meta.get(session.id);
    const ws = entry?.workspaceId ? workspaces.get(entry.workspaceId) : undefined;
    if (!ws) {
      throw new HttpError(409, 'WORKSPACE_NOT_FOUND', `session '${session.id}' has no valid workspace`);
    }
    const title = entry?.customTitle ?? session.title;
    const titleSource = entry?.titleSource ?? (session.title ? 'harness' : undefined);
    const seen = entry?.seen ?? false;
    return {
      ...session,
      workspaceId: ws.id,
      state: stateFor(session.id, session.state),
      seen,
      ...(title !== undefined ? { title } : {}),
      ...(titleSource !== undefined ? { titleSource } : {}),
      ...(entry?.archived ? { archived: true } : {}),
      ...(entry?.authSnapshot ? { authSnapshot: entry.authSnapshot } : {}),
    };
  };

  const isAttachmentReferenced = (attachmentId: string): boolean =>
    isAttachmentReferencedInMeta(meta.values(), attachmentId);

  const savePromptAttachments = (
    sessionId: string,
    seq: number,
    list: readonly MessageAttachment[],
    syntheticText?: boolean,
    sessionMentions?: readonly MessageSessionMention[],
    promptReferences?: readonly MessagePromptReference[],
    coordinationTargets?: readonly MessageCoordinationTarget[],
  ): boolean => {
    if (!meta.has(sessionId)) return false;
    return savePromptAttachmentRecord(
      meta,
      sessionId,
      seq,
      list,
      syntheticText,
      sessionMentions,
      promptReferences,
      coordinationTargets,
    );
  };

  const resolvePromptAttachmentsForEvent = (
    sessionId: string,
    seq: number,
    submittedText: string,
  ): { bound?: StoredTurnAttachments; changed: boolean } =>
    bindPendingPromptAttachments(meta, pendingTurns, sessionId, seq, submittedText);

  const sessionIdsInWorkspace = (workspaceId: string): string[] => {
    const trimmed = workspaceId.trim();
    const out: string[] = [];
    for (const [sessionId, entry] of meta.entries()) {
      if (entry.workspaceId === trimmed) out.push(sessionId);
    }
    return out;
  };

  const streamDecorationDeps = {
    meta,
    stateFor,
    resolvePromptAttachmentsForEvent,
    schedulePersist,
  };

  return {
    attachments,
    ...(media !== undefined ? { media } : {}),
    paneEvents,
    listWorkspaces: workspaceRegistry.listWorkspaces,
    getWorkspace: workspaceRegistry.getWorkspace,
    createWorkspace: workspaceRegistry.createWorkspace,
    updateWorkspace(id, input) {
      return workspaceRegistry.updateWorkspace(id, {
        ...input,
        ...(input.panes !== undefined ? { allowedSessionIds: new Set(sessionIdsInWorkspace(id)) } : {}),
      });
    },
    deleteWorkspace: workspaceRegistry.deleteWorkspace,

    listPanes: paneRegistry.listPanes,
    getPane: paneRegistry.getPane,
    createPane(input) {
      return paneRegistry.createPane(input, new Set(meta.keys()));
    },
    updatePane(id, input) {
      return paneRegistry.updatePane(id, input, new Set(meta.keys()));
    },
    deletePane: paneRegistry.deletePane,

    sessionIdsInWorkspace,
    getRecallConfig: recallSettings.get,
    setRecallConfig: recallSettings.set,
    getOpenUiConfig: openUiSettings.get,
    setOpenUiConfig: openUiSettings.set,

    async onSessionCreated(session, workspaceId) {
      return mutateMetadata(() => {
        const targetWs = requireWorkspaceRecord(workspaceId);
        meta.set(session.id, {
          workspaceId: targetWs.id,
          seen: false,
          unreadTurn: false,
          ...(session.title ? { titleSource: 'user' as const } : {}),
        });
        return { value: decorateSession(session) };
      });
    },

    async onPromptSubmitted(id, rawText, authSnapshot) {
      return mutateMetadata(() => {
        const prev = requireSessionMeta(id);
        meta.set(id, {
          ...prev,
          seen: false,
          unreadTurn: true,
          ...(authSnapshot ? { authSnapshot } : {}),
        });
        if (rawText !== undefined && rawText.trim() !== '') {
          store.recordPromptHistory?.(id, prev.workspaceId, rawText);
        }
        store.clearDraft?.(id);
        return { value: undefined };
      });
    },

    async onResumed(session) {
      return mutateMetadata(() => {
        const prev = requireSessionMeta(session.id);
        meta.set(session.id, { ...prev, seen: false, unreadTurn: false });
        return { value: decorateSession(session) };
      });
    },

    async onDeleted(id) {
      const orphanIds = await mutateMetadata(() => {
        pendingTurns.delete(id);
        store.clearDraft?.(id);
        const removedMeta = meta.get(id);
        const orphanIds = new Set<string>();
        if (removedMeta) {
          for (const map of attachmentMapsOf(removedMeta)) {
            for (const turn of Object.values(map)) {
              for (const att of turn.attachments) {
                if (att.id) orphanIds.add(att.id);
              }
            }
          }
        }
        const oldPanes = new Map(paneRegistry.listPanes().map((pane) => [pane.id, pane.sessionIds]));
        workspaceRegistry.removeSessionFromPanes(id);
        paneRegistry.removeSessionFromPanes(id, false);
        const changedPanes = paneRegistry
          .listPanes()
          .filter((pane) => (oldPanes.get(pane.id) ?? []).includes(id));
        meta.delete(id);
        return { value: orphanIds, changedPanes };
      });
      for (const attId of orphanIds) {
        if (!isAttachmentReferenced(attId)) {
          await attachments.remove(attId);
        }
      }
    },

    preparePromptAttachments(
      sessionId,
      afterSeq,
      text,
      list,
      syntheticText,
      sessionMentions,
      promptReferences,
      coordinationTargets,
    ) {
      const normalizedMentions = (sessionMentions ?? []).filter((m) => m.sessionId !== '');
      const normalizedRefs = (promptReferences ?? []).filter((r) => r.id !== '' && r.name !== '');
      const normalizedTargets = (coordinationTargets ?? []).filter(
        (target) => target.referenceId !== '' && target.label !== '' && target.name !== '',
      );
      if (
        list.length === 0 &&
        !syntheticText &&
        normalizedMentions.length === 0 &&
        normalizedRefs.length === 0 &&
        normalizedTargets.length === 0
      ) {
        return { cancel: () => {}, bindSeq: async () => {} };
      }
      const entry = {
        afterSeq,
        text,
        attachments: list.map((item) => ({ ...item })),
        ...(normalizedMentions.length > 0
          ? { sessionMentions: normalizedMentions.map((item) => ({ ...item })) }
          : {}),
        ...(normalizedRefs.length > 0
          ? { promptReferences: normalizedRefs.map((item) => ({ ...item })) }
          : {}),
        ...(normalizedTargets.length > 0
          ? { coordinationTargets: normalizedTargets.map((item) => ({ ...item })) }
          : {}),
        ...(syntheticText ? { syntheticText: true } : {}),
        bound: false,
      };
      const queue = pendingTurns.get(sessionId) ?? [];
      queue.push(entry);
      pendingTurns.set(sessionId, queue);

      const removeFromQueue = (): void => {
        const current = pendingTurns.get(sessionId);
        if (!current) return;
        const idx = current.indexOf(entry);
        if (idx >= 0) current.splice(idx, 1);
        if (current.length === 0) pendingTurns.delete(sessionId);
      };

      return {
        cancel() {
          if (entry.bound) return;
          removeFromQueue();
        },
        async bindSeq(seq) {
          entry.bound = true;
          removeFromQueue();
          if (
            savePromptAttachments(
              sessionId,
              seq,
              entry.attachments,
              entry.syntheticText,
              entry.sessionMentions,
              entry.promptReferences,
              entry.coordinationTargets,
            )
          ) {
            await enqueuePersist();
          }
        },
      };
    },

    async reconcilePendingAttachments(sessionId, history) {
      if (!pendingTurns.has(sessionId)) return;
      let changed = false;
      for (const item of history) {
        if (
          item.stream !== 'runtime' ||
          (item.event.type !== 'prompt.submitted' && item.event.type !== 'steer.sent')
        ) {
          continue;
        }
        const resolved = resolvePromptAttachmentsForEvent(sessionId, item.seq, item.event.text);
        if (resolved.changed) changed = true;
        if (!pendingTurns.has(sessionId)) break;
      }
      if (changed) await enqueuePersist();
    },

    isAttachmentReferenced,

    async markSeen(session) {
      return mutateMetadata(() => {
        const prev = requireSessionMeta(session.id);
        meta.set(session.id, { ...prev, seen: true, unreadTurn: false });
        return { value: decorateSession(session) };
      });
    },

    async rename(session, title) {
      const trimmed = title.trim();
      if (!trimmed) throw new HttpError(400, 'INVALID_BODY', 'a session needs a non-empty title');
      return mutateMetadata(() => {
        const prev = requireSessionMeta(session.id);
        meta.set(session.id, { ...prev, customTitle: trimmed, titleSource: 'user' });
        return { value: decorateSession(session) };
      });
    },

    async archive(session, archived) {
      return mutateMetadata(() => {
        const prev = requireSessionMeta(session.id);
        const next = { ...prev };
        if (archived) next.archived = true;
        else delete next.archived;
        meta.set(session.id, next);
        return { value: decorateSession(session) };
      });
    },

    async setWorkspace(session, workspaceId) {
      return mutateMetadata(() => {
        const targetWs = requireWorkspaceRecord(workspaceId);
        const prev = requireSessionMeta(session.id);
        const oldPanes = new Map(paneRegistry.listPanes().map((pane) => [pane.id, pane.sessionIds]));
        if (prev.workspaceId !== targetWs.id) {
          workspaceRegistry.removeSessionFromPanes(session.id);
        }
        const changedPanes = paneRegistry
          .listPanes()
          .filter((pane) => (oldPanes.get(pane.id) ?? []).includes(session.id));
        meta.set(session.id, { ...prev, workspaceId: targetWs.id });
        return { value: decorateSession(session), changedPanes };
      });
    },

    getDraft(sessionId) {
      return store.getDraft?.(sessionId) ?? null;
    },

    saveDraft(sessionId, text, references) {
      requireSessionMeta(sessionId);
      return store.saveDraft?.(sessionId, text, references) ?? null;
    },

    clearDraft(sessionId) {
      store.clearDraft?.(sessionId);
    },

    listPromptHistory(opts) {
      return store.listPromptHistory?.(opts) ?? [];
    },

    decorateSession,

    listSessions(sessions, filter = {}) {
      let decorated = sessions
        .filter((s) => {
          const entry = meta.get(s.id);
          return entry !== undefined && workspaces.has(entry.workspaceId);
        })
        .map(decorateSession);
      if (filter.workspaceId) decorated = decorated.filter((s) => s.workspaceId === filter.workspaceId);
      if (filter.state) decorated = decorated.filter((s) => s.state === filter.state);
      if (filter.archived !== undefined) {
        decorated = decorated.filter((s) => (s.archived ?? false) === filter.archived);
      }
      return decorated.sort(
        (a, b) => ATTENTION_RANK[a.state] - ATTENTION_RANK[b.state] || b.updatedAt - a.updatedAt,
      );
    },

    decorateMessages(sessionId, messages) {
      return decorateMessagesForEntry(messages, meta.get(sessionId));
    },

    decorateStreamItem(item) {
      return decorateStreamItemWith(item, streamDecorationDeps);
    },

    setCoordinationService(service) {
      coordination.setService(service);
    },

    coordination: coordination.view,
    coordinationDrive: coordination.drive,

    async close() {
      await flushPersistence();
      await attachments.dispose();
      await store.close?.();
      if (ownedDb) await ownedDb.close();
    },
  };
}
