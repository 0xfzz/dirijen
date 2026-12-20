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
import type { Address, CoordService, ParticipantId, ParticipantState } from '@dirijen/coordination';
import { readJsonFile, writeJsonAtomic } from '@dirijen/platform';
import type {
  AdapterInfo,
  Message as CoreMessage,
  Session as CoreSession,
  PermissionMode,
  RecallConfig,
  StreamItem,
} from '@dirijen/protocol';
import { errorMessage } from '@dirijen/protocol';
import type {
  CreatePaneBody,
  MessageAttachment,
  MessageCoordinationTarget,
  MessagePromptReference,
  MessageSessionMention,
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
import { recoverPromptReferencesFromText } from '@dirijen/web-sdk';
import type { PluginCoordinationView } from '@dirijen/web-sdk/server';
import { Effect } from 'effect';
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
import { createPaneRegistry } from './state/pane-service.ts';
import { openWebDatabase, type WebDatabase } from './state/sqlite-db.ts';
import { createSqliteStateStore, type StateStore } from './state/store.ts';
import { createWorkspaceRegistry } from './state/workspace-service.ts';

type StoredTurnAttachments = StoredTurnAttachmentRecord;

interface SessionMeta {
  workspaceId: string;
  seen?: boolean;
  unreadTurn?: boolean;
  archived?: boolean;
  customTitle?: string;
  titleSource?: 'user' | 'harness';
  authSnapshot?: SessionAuthSnapshot;
  /** Keyed by monotonic event `seq` (`String(seq)`) so attachments never collide when `turnId` resets across restarts. */
  promptAttachments?: Record<string, StoredTurnAttachments>;
  /** Legacy turnId-keyed map from earlier state files; ignored whenever a `turnId` appears more than once. */
  turnAttachments?: Record<string, StoredTurnAttachments>;
}

const CANONICAL_MODE_COPY: Readonly<Record<string, { name: string; detail: string }>> = {
  ask: { name: 'Ask', detail: 'Ask before each action that needs approval.' },
  'accept-edits': {
    name: 'Accept edits',
    detail: 'Apply file edits without asking; ask for everything else.',
  },
  plan: { name: 'Plan', detail: 'Read-only: propose a plan and change nothing.' },
  bypass: {
    name: 'Bypass',
    detail: 'Approve everything without asking. Use only on a sandbox you trust.',
  },
};

function toMessagePromptReference(ref: PromptReference): MessagePromptReference {
  return {
    id: ref.id,
    kind: ref.kind,
    name: ref.name,
    detail: ref.detail,
    path: ref.path,
    ...(ref.token !== '' ? { token: ref.token } : {}),
    ...(ref.range !== undefined ? { range: ref.range } : {}),
    ...(ref.context !== undefined ? { context: ref.context } : {}),
    ...(ref.snippet !== undefined ? { snippet: ref.snippet } : {}),
    ...(ref.data !== undefined ? { data: ref.data } : {}),
  };
}

function recoverLegacyPromptBlocks(blocks: CoreMessage['blocks']): {
  readonly blocks: CoreMessage['blocks'];
  readonly references: MessagePromptReference[];
} {
  const references: MessagePromptReference[] = [];
  let changed = false;
  const nextBlocks = blocks.map((block) => {
    if (block.type !== 'text') return block;
    const recovered = recoverPromptReferencesFromText(block.text);
    if (recovered.references.length === 0) return block;
    changed = true;
    references.push(...recovered.references.map(toMessagePromptReference));
    return { ...block, text: recovered.text };
  });
  return { blocks: changed ? nextBlocks : blocks, references };
}

function mergeMessagePromptReferences(
  existing: readonly MessagePromptReference[],
  recovered: readonly MessagePromptReference[],
): MessagePromptReference[] {
  const merged: MessagePromptReference[] = [];
  const ids = new Set<string>();
  const keys = new Set<string>();
  for (const ref of [...existing, ...recovered]) {
    const key = `${ref.kind}\0${ref.path}\0${ref.name}`;
    if (ids.has(ref.id) || keys.has(key)) continue;
    ids.add(ref.id);
    keys.add(key);
    merged.push(ref);
  }
  return merged;
}

const ATTENTION_RANK: Readonly<Record<WebSession['state'], number>> = {
  blocked: 0,
  errored: 1,
  working: 2,
  starting: 3,
  done: 4,
  cancelled: 5,
  idle: 6,
  unknown: 7,
  exited: 8,
};

export function decorateMode(mode: PermissionMode): PermissionMode {
  const copy = Object.hasOwn(CANONICAL_MODE_COPY, mode.id) ? CANONICAL_MODE_COPY[mode.id] : undefined;
  if (!copy) return { ...mode, name: mode.name ?? mode.id };
  return {
    id: mode.id,
    name: mode.name ?? copy.name,
    detail: mode.detail ?? copy.detail,
  };
}

export function decorateAdapterInfo(info: AdapterInfo): AdapterInfo {
  return {
    ...info,
    permissions: {
      modes: info.permissions.modes.map(decorateMode),
    },
  };
}

export { readPolicyRulesFile } from './policy-file.ts';

export interface ClientState {
  readonly attachments: AttachmentStore;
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
  readonly coordination: PluginCoordinationView;
  setCoordinationService(service: CoordService): void;
  close(): Promise<void>;
}

export async function createClientState(
  stateDir?: string,
  injectedStore?: StateStore,
  injectedDb?: WebDatabase,
): Promise<ClientState> {
  const ownedDb = injectedDb ? null : await openWebDatabase(stateDir, true);
  const webDb = injectedDb ?? ownedDb ?? undefined;
  const store = injectedStore ?? createSqliteStateStore(stateDir, webDb);
  const attachments = await createAttachmentStore(stateDir, webDb);

  const meta = new Map<string, SessionMeta>();
  const pendingTurns = new Map<string, PendingTurnEntry[]>();
  let coordServiceRef: CoordService | null = null;

  const recallConfigFile = stateDir !== undefined ? join(stateDir, 'recall-config.json') : undefined;
  let recallConfig: RecallConfig = {};
  if (recallConfigFile !== undefined) {
    try {
      const raw: unknown = await readJsonFile(recallConfigFile);
      if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
        const record = raw as Record<string, unknown>;
        const scope = record['scope'];
        const next: RecallConfig = {
          ...(scope === 'cwd' || scope === 'workspace' || scope === 'repo' || scope === 'all'
            ? { scope }
            : {}),
          ...(typeof record['maxSessions'] === 'number' && Number.isFinite(record['maxSessions'])
            ? { maxSessions: Math.max(1, Math.floor(record['maxSessions'])) }
            : {}),
          ...(typeof record['maxTokens'] === 'number' && Number.isFinite(record['maxTokens'])
            ? { maxTokens: Math.max(120, Math.floor(record['maxTokens'])) }
            : {}),
          ...(typeof record['redact'] === 'boolean' ? { redact: record['redact'] } : {}),
        };
        recallConfig = next;
      }
    } catch {
      // Missing or corrupt config falls back to defaults.
    }
  }

  const persist = async (): Promise<void> => {
    await store.save({
      workspaces: [...workspaceRegistry.map.values()],
      meta: Object.fromEntries(meta),
      panes: [...paneRegistry.map.values()],
    });
  };

  const logPersistFailure = (error: unknown): void => {
    // The stderr tap in `tapStderrLogs` turns this into a LogBuffer entry.
    process.stderr.write(
      `[dirijen:error] ${JSON.stringify({
        msg: 'client state save failed',
        error: errorMessage(error),
      })}\n`,
    );
  };

  /**
   * Serialize every save through one queue so a background unread-marker write
   * cannot be reordered relative to an awaited mutation. The chain absorbs a
   * failed save (logging it) so it never becomes an unhandled rejection or
   * stalls later writes; the next save retries the full snapshot.
   */
  let persistChain: Promise<void> = Promise.resolve();
  const enqueuePersist = (): Promise<void> => {
    const attempt = persistChain.then(async () => {
      try {
        await Effect.runPromise(
          Effect.tryPromise({
            try: persist,
            catch: (error) => error,
          }),
        );
      } catch (error) {
        logPersistFailure(error);
        throw error;
      }
    });
    // Keep the queue alive after a failed save while returning the failing
    // attempt to awaited callers. Attach a no-op observer so a background caller
    // that only logs cannot produce an unhandled-rejection event.
    persistChain = attempt.catch(() => undefined);
    void attempt.catch(() => undefined);
    return attempt;
  };

  /**
   * Background mutations (e.g. unread markers during stream decoration) cannot
   * await SQLite. Coalesce those writes into one tracked worker that keeps
   * draining until no mutation happened during the save; close() awaits it.
   */
  let backgroundDirty = false;
  let backgroundPersist: Promise<void> | null = null;
  const schedulePersist = (): void => {
    backgroundDirty = true;
    if (backgroundPersist !== null) return;
    const worker = (async (): Promise<void> => {
      try {
        while (backgroundDirty) {
          backgroundDirty = false;
          await enqueuePersist();
        }
      } catch {
        // enqueuePersist already logged the failure; subsequent mutations retry
        // the full snapshot.
      }
    })();
    backgroundPersist = worker;
    void worker.finally(() => {
      if (backgroundPersist === worker) backgroundPersist = null;
      if (backgroundDirty) schedulePersist();
    });
  };

  const workspaceRegistry = createWorkspaceRegistry({
    persist: enqueuePersist,
    onWorkspaceDeleted(workspaceId) {
      for (const [sessionId, entry] of meta.entries()) {
        if (entry.workspaceId === workspaceId) {
          paneRegistry.removeSessionFromPanes(sessionId);
          pendingTurns.delete(sessionId);
          meta.delete(sessionId);
        }
      }
    },
  });

  const paneEvents = createPaneEventBus();
  const paneRegistry = createPaneRegistry({
    persist: enqueuePersist,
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

  return {
    attachments,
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
    getRecallConfig: () => ({ ...recallConfig }),
    async setRecallConfig(config) {
      const next: RecallConfig = {
        ...(config.scope !== undefined ? { scope: config.scope } : {}),
        ...(config.maxSessions !== undefined
          ? { maxSessions: Math.max(1, Math.min(10, Math.floor(config.maxSessions))) }
          : {}),
        ...(config.maxTokens !== undefined ? { maxTokens: Math.max(120, Math.floor(config.maxTokens)) } : {}),
        ...(config.redact !== undefined ? { redact: config.redact } : {}),
        ...(config.include !== undefined ? { include: config.include } : {}),
        ...(config.exclude !== undefined ? { exclude: config.exclude } : {}),
      };
      recallConfig = next;
      if (recallConfigFile !== undefined) {
        await writeJsonAtomic(recallConfigFile, next, { indent: 0, newline: false });
      }
      return { ...next };
    },

    async onSessionCreated(session, workspaceId) {
      const targetWs = requireWorkspaceRecord(workspaceId);
      meta.set(session.id, {
        workspaceId: targetWs.id,
        seen: false,
        unreadTurn: false,
        ...(session.title ? { titleSource: 'user' as const } : {}),
      });
      await enqueuePersist();
      return decorateSession(session);
    },

    async onPromptSubmitted(id, rawText, authSnapshot) {
      const prev = requireSessionMeta(id);
      meta.set(id, {
        ...prev,
        seen: false,
        unreadTurn: true,
        ...(authSnapshot ? { authSnapshot } : {}),
      });
      await enqueuePersist();
      if (rawText !== undefined && rawText.trim() !== '') {
        store.recordPromptHistory?.(id, prev.workspaceId, rawText);
      }
      store.clearDraft?.(id);
    },

    async onResumed(session) {
      const prev = requireSessionMeta(session.id);
      meta.set(session.id, { ...prev, seen: false, unreadTurn: false });
      await enqueuePersist();
      return decorateSession(session);
    },

    async onDeleted(id) {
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
      const wsPanesChanged = workspaceRegistry.removeSessionFromPanes(id);
      const panesChanged = paneRegistry.removeSessionFromPanes(id);
      if (meta.delete(id) || wsPanesChanged || panesChanged) await enqueuePersist();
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
      const prev = requireSessionMeta(session.id);
      meta.set(session.id, { ...prev, seen: true, unreadTurn: false });
      await enqueuePersist();
      return decorateSession(session);
    },

    async rename(session, title) {
      const trimmed = title.trim();
      if (!trimmed) throw new HttpError(400, 'INVALID_BODY', 'a session needs a non-empty title');
      const prev = requireSessionMeta(session.id);
      meta.set(session.id, { ...prev, customTitle: trimmed, titleSource: 'user' });
      await enqueuePersist();
      return decorateSession(session);
    },

    async archive(session, archived) {
      const prev = requireSessionMeta(session.id);
      const next = { ...prev };
      if (archived) next.archived = true;
      else delete next.archived;
      meta.set(session.id, next);
      await enqueuePersist();
      return decorateSession(session);
    },

    async setWorkspace(session, workspaceId) {
      const targetWs = requireWorkspaceRecord(workspaceId);
      const prev = requireSessionMeta(session.id);
      if (prev.workspaceId !== targetWs.id) {
        workspaceRegistry.removeSessionFromPanes(session.id);
      }
      meta.set(session.id, { ...prev, workspaceId: targetWs.id });
      await enqueuePersist();
      return decorateSession(session);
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
      const entry = meta.get(sessionId);
      const bySeq = entry?.promptAttachments;
      const legacyTurns = entry?.turnAttachments;

      const turnIdCounts = new Map<string, number>();
      if (legacyTurns) {
        for (const message of messages) {
          if (message.role === 'user' && message.turnId) {
            turnIdCounts.set(message.turnId, (turnIdCounts.get(message.turnId) ?? 0) + 1);
          }
        }
      }

      return messages.map((message) => {
        if (message.role !== 'user') return message;
        const recovery = recoverLegacyPromptBlocks(message.blocks);
        const bySeqInfo = bySeq?.[String(message.seq)];
        // Legacy turnId lookups are skipped whenever a turnId collided across restarts.
        const legacyInfo =
          bySeqInfo === undefined &&
          legacyTurns !== undefined &&
          message.turnId !== undefined &&
          turnIdCounts.get(message.turnId) === 1
            ? legacyTurns[message.turnId]
            : undefined;
        const info = bySeqInfo ?? legacyInfo;
        const recoveredReferences = recovery.references;
        if (!info && recoveredReferences.length === 0) return message;
        const attachments = info?.attachments ?? [];
        const promptReferences = mergeMessagePromptReferences(
          info?.promptReferences ?? [],
          recoveredReferences,
        );
        const visibleText = recovery.blocks.some(
          (block) => block.type !== 'text' || block.text.trim() !== '',
        );
        const syntheticText =
          info?.syntheticText === true ||
          (recoveredReferences.length > 0 &&
            !visibleText &&
            (attachments.length > 0 || promptReferences.length > 0));
        return {
          ...message,
          ...(recovery.blocks !== message.blocks ? { blocks: recovery.blocks } : {}),
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(info?.sessionMentions && info.sessionMentions.length > 0
            ? { sessionMentions: info.sessionMentions }
            : {}),
          ...(promptReferences.length > 0 ? { promptReferences } : {}),
          ...(info?.coordinationTargets && info.coordinationTargets.length > 0
            ? { coordinationTargets: info.coordinationTargets }
            : {}),
          ...(syntheticText ? { syntheticText: true } : {}),
        };
      });
    },

    decorateStreamItem(item) {
      if (
        item.stream === 'runtime' &&
        (item.event.type === 'prompt.submitted' || item.event.type === 'steer.sent') &&
        item.sessionId
      ) {
        const { bound: boundTurn, changed: boundChanged } = resolvePromptAttachmentsForEvent(
          item.sessionId,
          item.seq,
          item.event.text,
        );
        let changed = boundChanged;

        if (item.event.type === 'prompt.submitted') {
          const latest = meta.get(item.sessionId);
          if (latest && (!latest.unreadTurn || latest.seen !== false)) {
            meta.set(item.sessionId, { ...latest, seen: false, unreadTurn: true });
            changed = true;
          }
        }
        if (changed) schedulePersist();

        if (
          boundTurn &&
          (boundTurn.attachments.length > 0 ||
            boundTurn.syntheticText ||
            (boundTurn.sessionMentions?.length ?? 0) > 0 ||
            (boundTurn.promptReferences?.length ?? 0) > 0 ||
            (boundTurn.coordinationTargets?.length ?? 0) > 0)
        ) {
          return {
            ...item,
            event: {
              ...item.event,
              ...(boundTurn.attachments.length > 0 ? { attachments: boundTurn.attachments } : {}),
              ...(boundTurn.sessionMentions && boundTurn.sessionMentions.length > 0
                ? { sessionMentions: boundTurn.sessionMentions }
                : {}),
              ...(boundTurn.promptReferences && boundTurn.promptReferences.length > 0
                ? { promptReferences: boundTurn.promptReferences }
                : {}),
              ...(boundTurn.coordinationTargets && boundTurn.coordinationTargets.length > 0
                ? { coordinationTargets: boundTurn.coordinationTargets }
                : {}),
              ...(boundTurn.syntheticText ? { syntheticText: true } : {}),
            } as typeof item.event,
          };
        }
        return item;
      }
      if (item.stream === 'runtime' && item.event.type === 'session.state' && item.sessionId) {
        const nextState = stateFor(item.sessionId, item.event.state);
        if (nextState !== item.event.state) {
          return {
            ...item,
            event: {
              ...item.event,
              state: nextState as typeof item.event.state,
            },
          };
        }
      }
      return item;
    },

    setCoordinationService(service) {
      coordServiceRef = service;
    },

    coordination: {
      async catalog(opts) {
        if (coordServiceRef === null) return [];
        const entries = await coordServiceRef.catalog.list(opts);
        return entries.map((entry) => ({ ...entry }));
      },
      async participants(filter) {
        if (coordServiceRef === null) return [];
        const list = await coordServiceRef.participants.list(
          filter
            ? {
                ...(filter.rootId !== undefined ? { rootId: filter.rootId as ParticipantId } : {}),
                ...(filter.parentId !== undefined
                  ? { parentId: filter.parentId as ParticipantId | null }
                  : {}),
                ...(filter.role !== undefined ? { role: filter.role } : {}),
                ...(filter.state !== undefined ? { state: filter.state as ParticipantState } : {}),
              }
            : undefined,
        );
        return list.map((item) => ({ ...item }));
      },
      async messagesForSession(sessionId) {
        if (coordServiceRef === null) return [];
        const participant = coordServiceRef.store.getParticipantBySessionId(sessionId);
        if (participant === null) return [];
        const msgs = await coordServiceRef.mailbox.inbox({
          to: participant.address,
          rootId: participant.rootId,
        });
        return msgs.map((msg) => ({ ...msg }));
      },
      async runs(filter) {
        if (coordServiceRef === null) return [];
        const list = await coordServiceRef.runs.list(filter);
        return list.map((run) => ({ ...run }));
      },
      async getRun(id) {
        if (coordServiceRef === null) return undefined;
        const run = await coordServiceRef.runs.get(id as ParticipantId);
        return run ?? undefined;
      },
      async stateEntries(rootId, opts) {
        if (coordServiceRef === null) return [];
        const entries = await coordServiceRef.state.list(rootId as ParticipantId, opts);
        return entries.map((entry) => ({ ...entry }));
      },
      async channelMessages(rootId, slug, opts) {
        if (coordServiceRef === null) return [];
        const list = coordServiceRef.store.listMessages({
          rootId: rootId as ParticipantId,
          ...(slug !== undefined && slug !== '' ? { to: `channel:${slug}` as Address } : {}),
          ...(opts?.limit !== undefined ? { limit: opts.limit } : {}),
        });
        const filtered =
          slug !== undefined && slug !== ''
            ? list
            : list.filter((msg) => typeof msg.to === 'string' && msg.to.startsWith('channel:'));
        return filtered.map((msg) => ({ ...msg }));
      },
      async journal(opts) {
        if (coordServiceRef === null) return [];
        const res = await coordServiceRef.journal.read({
          ...(opts?.rootId !== undefined ? { rootId: opts.rootId as ParticipantId } : {}),
          ...(opts?.afterSeq !== undefined ? { afterSeq: opts.afterSeq } : {}),
          ...(opts?.beforeSeq !== undefined ? { beforeSeq: opts.beforeSeq } : {}),
          ...(opts?.types !== undefined ? { types: opts.types } : {}),
          ...(opts?.subjectId !== undefined ? { subjectId: opts.subjectId } : {}),
          ...(opts?.limit !== undefined ? { limit: opts.limit } : {}),
        });
        return res.events.map((event) => ({ ...event }));
      },
    },

    async close() {
      for (;;) {
        await persistChain;
        const background = backgroundPersist;
        if (background === null) break;
        await background;
      }
      await attachments.dispose();
      await store.close?.();
      if (ownedDb) await ownedDb.close();
    },
  };
}
