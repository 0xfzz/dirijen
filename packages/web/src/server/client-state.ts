/**
 * Client-owned UI & workspace state for `@dirijen/web`.
 *
 * `@dirijen/core` owns only protocol lifecycle (`idle`, `working`, `blocked`,
 * `cancelled`, `errored`, `exited`, `unknown`) and raw session `cwd`. Project
 * grouping (`workspaces`), unread indicators (`seen` / `done`), custom user
 * labels (`rename` / `titleSource`), sidebar visibility (`archive`), inbox
 * attention ranking, and UI mode labels live here in the web client server.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AdapterInfo, Session as CoreSession, PermissionMode, StreamItem } from '@dirijen/core';
import type { Session as WebSession, Workspace } from '../shared/api.ts';
import { HttpError } from './http.ts';

interface SessionMeta {
  seen?: boolean;
  unreadTurn?: boolean;
  archived?: boolean;
  customTitle?: string;
  titleSource?: 'user' | 'harness';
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
  listWorkspaces(): Workspace[];
  getWorkspace(id: string): Workspace;
  ensureWorkspace(cwd: string, name?: string): Promise<Workspace>;
  onSessionCreated(session: CoreSession): Promise<WebSession>;
  onPromptSubmitted(id: string): Promise<void>;
  onResumed(session: CoreSession): Promise<WebSession>;
  onDeleted(id: string): Promise<void>;
  markSeen(session: CoreSession): Promise<WebSession>;
  rename(session: CoreSession, title: string): Promise<WebSession>;
  archive(session: CoreSession, archived: boolean): Promise<WebSession>;
  decorateSession(session: CoreSession): WebSession;
  listSessions(sessions: CoreSession[], filter?: { archived?: boolean; state?: string }): WebSession[];
  decorateStreamItem(item: StreamItem): StreamItem;
}

export async function createClientState(stateDir?: string): Promise<ClientState> {
  const workspaces = new Map<string, Workspace>();
  const meta = new Map<string, SessionMeta>();
  let wsCounter = 0;

  const workspacesFile = stateDir ? join(stateDir, 'workspaces.json') : null;
  const metaFile = stateDir ? join(stateDir, 'ui-sessions.json') : null;

  if (stateDir) {
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    try {
      const saved = JSON.parse(await readFile(workspacesFile as string, 'utf8')) as Workspace[];
      for (const ws of saved) {
        workspaces.set(ws.id, ws);
        const match = /^ws_(\d+)$/.exec(ws.id);
        if (match) wsCounter = Math.max(wsCounter, Number(match[1]));
      }
    } catch {
      /* first run */
    }
    try {
      const savedMeta = JSON.parse(await readFile(metaFile as string, 'utf8')) as Record<string, SessionMeta>;
      for (const [id, entry] of Object.entries(savedMeta)) meta.set(id, entry);
    } catch {
      /* first run */
    }
  }

  let writeChain = Promise.resolve();
  const persist = async (): Promise<void> => {
    if (!workspacesFile || !metaFile) return;
    writeChain = writeChain.then(async () => {
      const wsTmp = `${workspacesFile}.tmp`;
      const metaTmp = `${metaFile}.tmp`;
      await writeFile(wsTmp, JSON.stringify([...workspaces.values()], null, 2), { mode: 0o600 });
      await rename(wsTmp, workspacesFile);
      await writeFile(metaTmp, JSON.stringify(Object.fromEntries(meta), null, 2), { mode: 0o600 });
      await rename(metaTmp, metaFile);
    });
    await writeChain;
  };

  const getOrCreateWorkspaceSync = (cwd: string, name?: string): { ws: Workspace; created: boolean } => {
    const existing = [...workspaces.values()].find((w) => w.cwd === cwd);
    if (existing) return { ws: existing, created: false };
    wsCounter += 1;
    const ws: Workspace = {
      id: `ws_${wsCounter}`,
      name: name ?? (cwd.split('/').filter(Boolean).pop() || cwd),
      cwd,
      createdAt: Date.now(),
    };
    workspaces.set(ws.id, ws);
    return { ws, created: true };
  };

  const stateFor = (sessionId: string, rawState: CoreSession['state']): WebSession['state'] => {
    const entry = meta.get(sessionId);
    if (rawState === 'idle' && entry?.unreadTurn && !entry.seen) return 'done';
    return rawState;
  };

  const decorateSession = (session: CoreSession): WebSession => {
    const { ws } = getOrCreateWorkspaceSync(session.cwd);
    const entry = meta.get(session.id);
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

  return {
    listWorkspaces: () => [...workspaces.values()],

    getWorkspace(id) {
      const ws = workspaces.get(id);
      if (!ws) throw new HttpError(404, 'WORKSPACE_NOT_FOUND', `no workspace '${id}'`);
      return ws;
    },

    async ensureWorkspace(cwd, name) {
      const { ws, created } = getOrCreateWorkspaceSync(cwd, name);
      if (created) await persist();
      return ws;
    },

    async onSessionCreated(session) {
      getOrCreateWorkspaceSync(session.cwd);
      meta.set(session.id, {
        seen: false,
        unreadTurn: false,
        ...(session.title ? { titleSource: 'user' as const } : {}),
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
      if (meta.delete(id)) await persist();
    },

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

    decorateSession,

    listSessions(sessions, filter = {}) {
      let decorated = sessions.map(decorateSession);
      if (filter.state) decorated = decorated.filter((s) => s.state === filter.state);
      if (filter.archived !== undefined) {
        decorated = decorated.filter((s) => (s.archived ?? false) === filter.archived);
      }
      return decorated.sort(
        (a, b) => ATTENTION_RANK[a.state] - ATTENTION_RANK[b.state] || b.updatedAt - a.updatedAt,
      );
    },

    decorateStreamItem(item) {
      if (item.stream === 'runtime' && item.event.type === 'prompt.submitted' && item.sessionId) {
        const prev = meta.get(item.sessionId) ?? {};
        if (!prev.unreadTurn || prev.seen !== false) {
          meta.set(item.sessionId, { ...prev, seen: false, unreadTurn: true });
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
