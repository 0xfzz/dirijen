/**
 * Client-owned UI & workspace state for `@dirijen/web`.
 *
 * `@dirijen/core` owns only protocol lifecycle (`idle`, `working`, `blocked`,
 * `cancelled`, `errored`, `exited`, `unknown`) and raw session `cwd`. Project
 * grouping (`workspaces`), unread indicators (`seen` / `done`), custom user
 * labels (`rename` / `titleSource`), sidebar visibility (`archive`), inbox
 * attention ranking, and UI mode labels live here in the web client server.
 */

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type {
  AdapterInfo,
  Message as CoreMessage,
  Session as CoreSession,
  PermissionMode,
  StreamItem,
} from '@dirijen/core';
import type {
  MessageAttachment,
  Subworkspace,
  Message as WebMessage,
  Session as WebSession,
  Workspace,
} from '../shared/api.ts';
import { type AttachmentStore, createAttachmentStore } from './attachments.ts';
import { createGitWorktree, removeGitWorktree, type WorktreeMemo } from './git-worktree.ts';
import { HttpError } from './http.ts';
import {
  attachmentMapsOf,
  bindPendingPromptAttachments,
  isAttachmentReferencedInMeta,
  type PendingTurnEntry,
  savePromptAttachmentRecord,
} from './state/attachment-correlator.ts';
import { createJsonFileStateStore, type StateStore } from './state/store.ts';
import {
  createWorkspaceRegistry,
  toPublicWorkspace,
  type WorkspaceRecord,
} from './state/workspace-service.ts';

interface StoredTurnAttachments {
  attachments: MessageAttachment[];
  syntheticText?: boolean;
}

interface SessionMeta {
  seen?: boolean;
  unreadTurn?: boolean;
  archived?: boolean;
  customTitle?: string;
  titleSource?: 'user' | 'harness';
  workspaceId?: string;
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
  resolveWorkspaces(): Promise<Workspace[]>;
  getWorkspace(id: string): Workspace;
  resolveWorkspace(id: string): Promise<Workspace>;
  ensureWorkspace(cwd: string, name?: string): Promise<Workspace>;
  createWorkspace(input: { cwd?: string; folders?: string[]; name?: string }): Promise<Workspace>;
  updateWorkspace(id: string, input: { name?: string; cwd?: string; folders?: string[] }): Promise<Workspace>;
  deleteWorkspace(id: string): Promise<void>;
  createWorkspaceWorktree(
    id: string,
    input: { repoCwd?: string; branch: string; baseBranch?: string },
  ): Promise<{ workspace: Workspace; subworkspace: Subworkspace }>;
  removeWorkspaceWorktree(id: string, input: { worktreeCwd: string; force?: boolean }): Promise<Workspace>;
  onSessionCreated(session: CoreSession, workspaceId?: string): Promise<WebSession>;
  onPromptSubmitted(id: string): Promise<void>;
  onResumed(session: CoreSession): Promise<WebSession>;
  onDeleted(id: string): Promise<void>;
  markSeen(session: CoreSession): Promise<WebSession>;
  rename(session: CoreSession, title: string): Promise<WebSession>;
  archive(session: CoreSession, archived: boolean): Promise<WebSession>;
  setWorkspace(session: CoreSession, workspaceId: string | null): Promise<WebSession>;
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
}

export async function createClientState(
  stateDir?: string,
  store: StateStore<WorkspaceRecord, SessionMeta> = createJsonFileStateStore<WorkspaceRecord, SessionMeta>(
    stateDir,
  ),
): Promise<ClientState> {
  const attachments = await createAttachmentStore(stateDir);
  const meta = new Map<string, SessionMeta>();
  const pendingTurns = new Map<string, PendingTurnEntry[]>();

  const persist = async (): Promise<void> => {
    await store.save({
      workspaces: [...workspaceRegistry.map.values()],
      meta: Object.fromEntries(meta),
    });
  };

  const workspaceRegistry = createWorkspaceRegistry({
    persist,
    clearWorkspaceAssignment(workspaceId) {
      for (const entry of meta.values()) {
        if (entry.workspaceId === workspaceId) delete entry.workspaceId;
      }
    },
  });

  const {
    map: workspaces,
    repoRootByDir,
    indexDirWorktrees,
    indexWorkspaceWorktrees,
    getOrCreateForCwdSync: getOrCreateWorkspaceSync,
  } = workspaceRegistry;

  const loaded = await store.load();
  for (const [id, entry] of Object.entries(loaded.meta)) meta.set(id, entry);
  await workspaceRegistry.seedFromLoaded(
    loaded.workspaces as Array<Partial<WorkspaceRecord> & { id: string; cwd: string }>,
  );

  const stateFor = (sessionId: string, rawState: CoreSession['state']): WebSession['state'] => {
    const entry = meta.get(sessionId);
    if (rawState === 'idle' && entry?.unreadTurn && !entry.seen) return 'done';
    return rawState;
  };

  const decorateSession = (session: CoreSession): WebSession => {
    const entry = meta.get(session.id);
    const explicitWs = entry?.workspaceId ? workspaces.get(entry.workspaceId) : undefined;
    const ws = explicitWs ?? getOrCreateWorkspaceSync(session.cwd, undefined, true).ws;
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
  ): boolean => savePromptAttachmentRecord(meta, sessionId, seq, list, syntheticText);

  const resolvePromptAttachmentsForEvent = (
    sessionId: string,
    seq: number,
    submittedText: string,
  ): { bound?: StoredTurnAttachments; changed: boolean } =>
    bindPendingPromptAttachments(meta, pendingTurns, sessionId, seq, submittedText);

  return {
    attachments,
    listWorkspaces: workspaceRegistry.listWorkspaces,
    resolveWorkspaces: workspaceRegistry.resolveWorkspaces,
    getWorkspace: workspaceRegistry.getWorkspace,
    resolveWorkspace: workspaceRegistry.resolveWorkspace,
    ensureWorkspace: workspaceRegistry.ensureWorkspace,
    createWorkspace: workspaceRegistry.createWorkspace,
    updateWorkspace: workspaceRegistry.updateWorkspace,
    deleteWorkspace: workspaceRegistry.deleteWorkspace,

    async createWorkspaceWorktree(id, input) {
      const ws = workspaces.get(id);
      if (!ws) throw new HttpError(404, 'WORKSPACE_NOT_FOUND', `no workspace '${id}'`);

      const currentSubs = await indexWorkspaceWorktrees(ws);
      let repoCwd = input.repoCwd ? resolve(input.repoCwd) : undefined;
      if (repoCwd) {
        const belongs =
          ws.folders.includes(repoCwd) ||
          currentSubs.some((sub) => sub.cwd === repoCwd || sub.repoRoot === repoCwd);
        if (!belongs) {
          throw new HttpError(
            400,
            'INVALID_BODY',
            `folder '${repoCwd}' does not belong to workspace '${ws.name}'`,
          );
        }
      } else {
        repoCwd = currentSubs.find((sub) => sub.repoRoot)?.repoRoot ?? ws.cwd;
      }

      const created = await createGitWorktree(repoCwd, {
        branch: input.branch,
        ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
      });
      repoRootByDir.set(created.cwd, created.repoRoot);
      const nextSubs = await indexWorkspaceWorktrees(ws);
      const subworkspace = nextSubs.find((sub) => sub.cwd === created.cwd) ?? {
        cwd: created.cwd,
        name: created.name,
        kind: 'worktree',
        repoRoot: created.repoRoot,
        ...(created.branch ? { branch: created.branch } : {}),
        isMainWorktree: false,
      };
      return { workspace: toPublicWorkspace(ws, nextSubs), subworkspace };
    },

    async removeWorkspaceWorktree(id, input) {
      const ws = workspaces.get(id);
      if (!ws) throw new HttpError(404, 'WORKSPACE_NOT_FOUND', `no workspace '${id}'`);

      const target = resolve(input.worktreeCwd);
      const currentSubs = await indexWorkspaceWorktrees(ws);
      const match = currentSubs.find((sub) => sub.cwd === target && sub.kind === 'worktree');
      if (!match) {
        throw new HttpError(404, 'INVALID_BODY', `no linked worktree '${target}' in workspace '${ws.name}'`);
      }

      await removeGitWorktree(target, input.force ?? false);
      repoRootByDir.delete(target);
      if (ws.folders.includes(target) && ws.folders.length > 1) {
        ws.folders = ws.folders.filter((dir) => dir !== target);
        ws.cwd = ws.folders[0] ?? ws.cwd;
        await persist();
      }
      return toPublicWorkspace(ws, await indexWorkspaceWorktrees(ws));
    },

    async onSessionCreated(session, workspaceId) {
      const memo: WorktreeMemo = new Map();
      await indexDirWorktrees(session.cwd, memo);
      const targetWs = workspaceId ? workspaces.get(workspaceId) : undefined;
      if (!targetWs) {
        for (const ws of workspaces.values()) {
          await indexWorkspaceWorktrees(ws, memo);
        }
        getOrCreateWorkspaceSync(session.cwd, undefined, true);
      }
      meta.set(session.id, {
        seen: false,
        unreadTurn: false,
        ...(session.title ? { titleSource: 'user' as const } : {}),
        ...(targetWs ? { workspaceId: targetWs.id } : {}),
      });
      await persist();
      return decorateSession(session);
    },

    async onPromptSubmitted(id) {
      const prev = meta.get(id) ?? {};
      meta.set(id, { ...prev, seen: false, unreadTurn: true });
      await persist();
    },

    async onResumed(session) {
      const prev = meta.get(session.id) ?? {};
      meta.set(session.id, { ...prev, seen: false, unreadTurn: false });
      await persist();
      return decorateSession(session);
    },

    async onDeleted(id) {
      pendingTurns.delete(id);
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
      if (meta.delete(id)) await persist();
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
            await persist();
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
      if (changed) await persist();
    },

    isAttachmentReferenced,

    async markSeen(session) {
      const prev = meta.get(session.id) ?? {};
      meta.set(session.id, { ...prev, seen: true, unreadTurn: false });
      await persist();
      return decorateSession(session);
    },

    async rename(session, title) {
      const trimmed = title.trim();
      if (!trimmed) throw new HttpError(400, 'INVALID_BODY', 'a session needs a non-empty title');
      const prev = meta.get(session.id) ?? {};
      meta.set(session.id, { ...prev, customTitle: trimmed, titleSource: 'user' });
      await persist();
      return decorateSession(session);
    },

    async archive(session, archived) {
      const prev = meta.get(session.id) ?? {};
      const next = { ...prev };
      if (archived) next.archived = true;
      else delete next.archived;
      meta.set(session.id, next);
      await persist();
      return decorateSession(session);
    },

    async setWorkspace(session, workspaceId) {
      const prev = meta.get(session.id) ?? {};
      const next: SessionMeta = { ...prev };
      if (workspaceId === null) {
        delete next.workspaceId;
      } else {
        const trimmed = workspaceId.trim();
        if (trimmed === '') {
          throw new HttpError(400, 'INVALID_BODY', 'workspaceId must be a non-empty string or null');
        }
        const targetWs = workspaces.get(trimmed);
        if (!targetWs) {
          throw new HttpError(404, 'WORKSPACE_NOT_FOUND', `no workspace '${trimmed}'`);
        }
        next.workspaceId = targetWs.id;
      }
      meta.set(session.id, next);
      await persist();
      return decorateSession(session);
    },

    decorateSession,

    listSessions(sessions, filter = {}) {
      let decorated = sessions.map(decorateSession);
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

        const latest = meta.get(item.sessionId) ?? {};
        if (!latest.unreadTurn || latest.seen !== false) {
          meta.set(item.sessionId, { ...latest, seen: false, unreadTurn: true });
          changed = true;
        }
        if (changed) void persist();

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
  };
}
