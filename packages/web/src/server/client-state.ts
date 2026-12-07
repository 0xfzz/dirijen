/**
 * Client-owned UI & workspace state for `@dirijen/web`.
 *
 * `@dirijen/core` owns only protocol lifecycle (`idle`, `working`, `blocked`,
 * `cancelled`, `errored`, `exited`, `unknown`) and raw session `cwd`. Strict
 * folderless workspace ownership (`workspaces`), unread indicators (`seen` /
 * `done`), custom user labels (`rename` / `titleSource`), sidebar visibility
 * (`archive`), per-session composer drafts, prompt history, and attachment
 * bindings live here backed by SQLite.
 */

import { readFile } from 'node:fs/promises';
import type {
  AdapterInfo,
  Message as CoreMessage,
  Session as CoreSession,
  PermissionMode,
  StreamItem,
} from '@dirijen/core';
import type {
  CreatePaneBody,
  MessageAttachment,
  Pane,
  PromptHistoryEntry,
  PromptReference,
  SessionDraft,
  UpdatePaneBody,
  Message as WebMessage,
  Session as WebSession,
  Workspace,
  WorkspacePane,
} from '@dirijen/web-sdk';
import { type AttachmentStore, createAttachmentStore } from './files/attachments.ts';
import { HttpError } from './http.ts';
import {
  attachmentMapsOf,
  bindPendingPromptAttachments,
  isAttachmentReferencedInMeta,
  type PendingTurnEntry,
  savePromptAttachmentRecord,
} from './state/attachment-correlator.ts';
import { createPaneRegistry } from './state/pane-service.ts';
import { openWebDatabase, type WebDatabase } from './state/sqlite-db.ts';
import { createSqliteStateStore, type StateStore } from './state/store.ts';
import { createWorkspaceRegistry, type WorkspaceRecord } from './state/workspace-service.ts';

interface StoredTurnAttachments {
  attachments: MessageAttachment[];
  syntheticText?: boolean;
}

interface SessionMeta {
  workspaceId: string;
  seen?: boolean;
  unreadTurn?: boolean;
  archived?: boolean;
  customTitle?: string;
  titleSource?: 'user' | 'harness';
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
  const copy = CANONICAL_MODE_COPY[mode.id];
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

/** Read a policy JSON file (`[...]`, `{ policy: [...] }`, or `{ rules: [...] }`). */
export async function readPolicyRulesFile(file: string): Promise<unknown[]> {
  let rawText: string;
  try {
    rawText = await readFile(file, 'utf8');
  } catch (error) {
    throw new HttpError(400, 'INVALID_BODY', `could not read policy file '${file}': ${String(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw new HttpError(400, 'INVALID_BODY', `not valid JSON in '${file}': ${String(error)}`);
  }
  const obj = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
  const rules = Array.isArray(parsed)
    ? parsed
    : Array.isArray(obj?.policy)
      ? obj.policy
      : Array.isArray(obj?.rules)
        ? obj.rules
        : undefined;
  if (!rules || rules.length === 0) {
    throw new HttpError(400, 'INVALID_BODY', `${file}: expected a JSON array of rules`);
  }
  return rules;
}

export interface ClientState {
  readonly attachments: AttachmentStore;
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
  onPromptSubmitted(id: string, rawText?: string): Promise<void>;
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
  close(): Promise<void>;
}

export async function createClientState(
  stateDir?: string,
  injectedStore?: StateStore<WorkspaceRecord, SessionMeta>,
  injectedDb?: WebDatabase,
): Promise<ClientState> {
  const ownedDb = injectedDb ? null : await openWebDatabase(stateDir, true);
  const webDb = injectedDb ?? ownedDb ?? undefined;
  const store = injectedStore ?? createSqliteStateStore<WorkspaceRecord, SessionMeta>(stateDir, webDb);
  const attachments = await createAttachmentStore(stateDir, webDb);

  const meta = new Map<string, SessionMeta>();
  const pendingTurns = new Map<string, PendingTurnEntry[]>();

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
        error: error instanceof Error ? error.message : String(error),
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
    const attempt = persistChain.then(() => persist());
    persistChain = attempt.catch(logPersistFailure);
    return attempt;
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

  const paneRegistry = createPaneRegistry({
    persist: enqueuePersist,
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
    };
  };

  const isAttachmentReferenced = (attachmentId: string): boolean =>
    isAttachmentReferencedInMeta(meta.values(), attachmentId);

  const savePromptAttachments = (
    sessionId: string,
    seq: number,
    list: readonly MessageAttachment[],
    syntheticText?: boolean,
  ): boolean => {
    if (!meta.has(sessionId)) return false;
    return savePromptAttachmentRecord(meta, sessionId, seq, list, syntheticText);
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

    async onPromptSubmitted(id, rawText) {
      const prev = requireSessionMeta(id);
      meta.set(id, { ...prev, seen: false, unreadTurn: true });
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

    preparePromptAttachments(sessionId, afterSeq, text, list, syntheticText) {
      if (list.length === 0 && !syntheticText) {
        return { cancel: () => {}, bindSeq: async () => {} };
      }
      const entry = {
        afterSeq,
        text,
        attachments: list.map((item) => ({ ...item })),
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
          if (savePromptAttachments(sessionId, seq, entry.attachments, entry.syntheticText)) {
            await enqueuePersist();
          }
        },
      };
    },

    async reconcilePendingAttachments(sessionId, history) {
      if (!pendingTurns.has(sessionId)) return;
      let changed = false;
      for (const item of history) {
        if (item.stream !== 'runtime' || item.event.type !== 'prompt.submitted') continue;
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
      if (!bySeq && !legacyTurns) return messages.slice();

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
        if (!info) return message;
        return {
          ...message,
          ...(info.attachments.length > 0 ? { attachments: info.attachments } : {}),
          ...(info.syntheticText ? { syntheticText: true } : {}),
        };
      });
    },

    decorateStreamItem(item) {
      if (item.stream === 'runtime' && item.event.type === 'prompt.submitted' && item.sessionId) {
        const { bound: boundTurn, changed: boundChanged } = resolvePromptAttachmentsForEvent(
          item.sessionId,
          item.seq,
          item.event.text,
        );
        let changed = boundChanged;

        const latest = meta.get(item.sessionId);
        if (latest && (!latest.unreadTurn || latest.seen !== false)) {
          meta.set(item.sessionId, { ...latest, seen: false, unreadTurn: true });
          changed = true;
        }
        if (changed) void enqueuePersist();

        if (boundTurn && (boundTurn.attachments.length > 0 || boundTurn.syntheticText)) {
          return {
            ...item,
            event: {
              ...item.event,
              ...(boundTurn.attachments.length > 0 ? { attachments: boundTurn.attachments } : {}),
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

    async close() {
      await attachments.dispose();
      await store.close?.();
      if (ownedDb) await ownedDb.close();
    },
  };
}
