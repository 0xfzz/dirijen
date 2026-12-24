import {
  type CreatePaneBody,
  MAX_WORKSPACE_PANE_SESSIONS,
  type Pane,
  type PaneTemplateId,
  type UpdatePaneBody,
  type WorkspacePaneSettings,
} from '@dirijen/web-sdk';
import { HttpError } from '../http.ts';
import type { PaneStreamEvent } from './pane-events.ts';

export function normalizePaneSettings(
  raw: WorkspacePaneSettings | undefined,
  sessionIds: readonly string[],
): WorkspacePaneSettings | undefined {
  if (!raw || typeof raw !== 'object') return undefined;

  const trimmedTemplate = typeof raw.template === 'string' ? raw.template.trim() : '';
  const template: PaneTemplateId | undefined = trimmedTemplate !== '' ? trimmedTemplate : undefined;

  let slots: Array<string | null> | undefined;
  if (Array.isArray(raw.slots)) {
    const allowedSet = new Set(sessionIds);
    const seenInSlots = new Set<string>();
    const cleanSlots: Array<string | null> = [];
    for (const entry of raw.slots.slice(0, MAX_WORKSPACE_PANE_SESSIONS)) {
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        if (trimmed !== '' && allowedSet.has(trimmed) && !seenInSlots.has(trimmed)) {
          seenInSlots.add(trimmed);
          cleanSlots.push(trimmed);
          continue;
        }
      }
      cleanSlots.push(null);
    }
    if (cleanSlots.length > 0) slots = cleanSlots;
  }

  let sizes: Record<string, number> | undefined;
  if (raw.sizes && typeof raw.sizes === 'object') {
    const clean: Record<string, number> = {};
    for (const [key, value] of Object.entries(raw.sizes)) {
      const k = key.trim();
      if (k !== '' && typeof value === 'number' && Number.isFinite(value) && value >= 5 && value <= 95) {
        clean[k] = Math.round(value * 100) / 100;
      }
    }
    if (Object.keys(clean).length > 0) sizes = clean;
  }

  const maxId =
    typeof raw.maximizedSessionId === 'string' && sessionIds.includes(raw.maximizedSessionId.trim())
      ? raw.maximizedSessionId.trim()
      : undefined;

  if (template === undefined && slots === undefined && sizes === undefined && maxId === undefined) {
    return undefined;
  }
  return {
    ...(template !== undefined ? { template } : {}),
    ...(slots !== undefined ? { slots } : {}),
    ...(sizes !== undefined ? { sizes } : {}),
    ...(maxId !== undefined ? { maximizedSessionId: maxId } : {}),
  };
}

/** Valibot route output carries explicit `| undefined` on optional fields. */
export interface PaneSettingsRouteInput {
  template?: string | undefined;
  slots?: readonly (string | null)[] | undefined;
  sizes?: Record<string, number> | undefined;
  maximizedSessionId?: string | undefined;
}

/**
 * Convert a route-parsed settings object to the exact-optional
 * {@link WorkspacePaneSettings} shape (undefined-valued keys omitted).
 */
export function toWorkspacePaneSettings(
  input: PaneSettingsRouteInput | undefined,
): WorkspacePaneSettings | undefined {
  if (input === undefined) return undefined;
  return {
    ...(input.template !== undefined ? { template: input.template } : {}),
    ...(input.slots !== undefined ? { slots: [...input.slots] } : {}),
    ...(input.sizes !== undefined ? { sizes: input.sizes } : {}),
    ...(input.maximizedSessionId !== undefined ? { maximizedSessionId: input.maximizedSessionId } : {}),
  };
}

export function normalizePaneRecord(raw: Pane, allowedSessionIds?: ReadonlySet<string>): Pane {
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (id === '' || name === '') {
    throw new HttpError(400, 'INVALID_BODY', 'pane requires non-empty id and name');
  }

  const rawSessionIds = Array.isArray(raw.sessionIds) ? raw.sessionIds : [];
  const seenSessions = new Set<string>();
  const sessionIds: string[] = [];
  for (const sid of rawSessionIds) {
    if (typeof sid !== 'string') continue;
    const trimmedSid = sid.trim();
    if (trimmedSid === '' || seenSessions.has(trimmedSid)) continue;
    if (allowedSessionIds && !allowedSessionIds.has(trimmedSid)) {
      throw new HttpError(400, 'INVALID_BODY', `session '${trimmedSid}' does not exist in this server`);
    }
    seenSessions.add(trimmedSid);
    sessionIds.push(trimmedSid);
  }
  if (sessionIds.length > MAX_WORKSPACE_PANE_SESSIONS) {
    throw new HttpError(
      400,
      'INVALID_BODY',
      `pane '${name}' cannot hold more than ${MAX_WORKSPACE_PANE_SESSIONS} sessions`,
    );
  }
  const settings = normalizePaneSettings(raw.settings, sessionIds);
  return {
    id,
    name,
    sessionIds,
    createdAt:
      typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
    ...(settings !== undefined ? { settings } : {}),
  };
}

export function clonePane(pane: Pane): Pane {
  return {
    id: pane.id,
    name: pane.name,
    sessionIds: [...pane.sessionIds],
    createdAt: pane.createdAt,
    ...(pane.settings
      ? {
          settings: {
            ...pane.settings,
            ...(pane.settings.slots ? { slots: [...pane.settings.slots] } : {}),
            ...(pane.settings.sizes ? { sizes: { ...pane.settings.sizes } } : {}),
          },
        }
      : {}),
  };
}

export interface PaneRegistry {
  readonly map: Map<string, Pane>;
  seedFromLoaded(records: ReadonlyArray<Pane>): void;
  listPanes(): Pane[];
  getPane(id: string): Pane;
  createPane(input: CreatePaneBody, validSessionIds?: ReadonlySet<string>): Promise<Pane>;
  updatePane(id: string, input: UpdatePaneBody, validSessionIds?: ReadonlySet<string>): Promise<Pane>;
  removeSessionFromPanes(sessionId: string): boolean;
  deletePane(id: string): Promise<void>;
}

/**
 * Top-level, cross-workspace Pane registry (same hierarchy level as Workspaces).
 */
export function createPaneRegistry(hooks: {
  persist: () => Promise<void>;
  publishEvent?: (event: PaneStreamEvent) => void;
}): PaneRegistry {
  const publishPaneEvent = hooks.publishEvent ?? (() => {});
  const panes = new Map<string, Pane>();
  let paneCounter = 0;

  const nextPaneId = (): string => {
    let candidate: string;
    do {
      paneCounter += 1;
      candidate = `pane_${paneCounter}`;
    } while (panes.has(candidate));
    return candidate;
  };

  const requirePane = (id: string): Pane => {
    const trimmed = id.trim();
    const pane = panes.get(trimmed);
    if (!pane) throw new HttpError(404, 'PANE_NOT_FOUND', `no pane '${trimmed}'`);
    return pane;
  };

  return {
    map: panes,

    seedFromLoaded(records) {
      panes.clear();
      paneCounter = 0;
      for (const raw of records) {
        if (!raw || typeof raw !== 'object') continue;
        try {
          const normalized = normalizePaneRecord(raw);
          const suffix = Number(normalized.id.split('_').pop());
          if (Number.isFinite(suffix) && suffix > paneCounter) paneCounter = suffix;
          panes.set(normalized.id, normalized);
        } catch {
          /* ignore malformed persisted pane row */
        }
      }
    },

    listPanes() {
      return [...panes.values()].map(clonePane);
    },

    getPane(id) {
      return clonePane(requirePane(id));
    },

    async createPane(input, validSessionIds) {
      const previousCounter = paneCounter;
      const requestedId =
        typeof input.id === 'string' && input.id.trim() !== '' ? input.id.trim() : undefined;
      const id = requestedId ?? nextPaneId();
      let pane: Pane;
      try {
        if (panes.has(id)) {
          throw new HttpError(400, 'INVALID_BODY', `pane '${id}' already exists`);
        }
        pane = normalizePaneRecord(
          {
            id,
            name: input.name,
            sessionIds: input.sessionIds ?? [],
            createdAt: Date.now(),
            ...(input.settings !== undefined ? { settings: input.settings } : {}),
          },
          validSessionIds,
        );
      } catch (error) {
        paneCounter = previousCounter;
        throw error;
      }
      panes.set(pane.id, pane);
      try {
        await hooks.persist();
      } catch (error) {
        panes.delete(pane.id);
        paneCounter = previousCounter;
        throw error;
      }
      publishPaneEvent({ type: 'pane.created', pane: clonePane(pane) });
      return clonePane(pane);
    },

    async updatePane(id, input, validSessionIds) {
      const previous = requirePane(id);
      const nextSettings = input.settings !== undefined ? input.settings : previous.settings;
      const next = normalizePaneRecord(
        {
          id: previous.id,
          name: input.name ?? previous.name,
          sessionIds: input.sessionIds ?? previous.sessionIds,
          createdAt: previous.createdAt,
          ...(nextSettings !== undefined ? { settings: nextSettings } : {}),
        },
        validSessionIds,
      );
      panes.set(next.id, next);
      try {
        await hooks.persist();
      } catch (error) {
        panes.set(previous.id, previous);
        throw error;
      }
      publishPaneEvent({ type: 'pane.updated', pane: clonePane(next) });
      return clonePane(next);
    },

    removeSessionFromPanes(sessionId) {
      let changed = false;
      for (const [id, pane] of panes.entries()) {
        const inSessionIds = pane.sessionIds.includes(sessionId);
        const inSlots = pane.settings?.slots?.includes(sessionId) ?? false;
        if (!inSessionIds && !inSlots) continue;
        changed = true;
        const remaining = pane.sessionIds.filter((sid) => sid !== sessionId);
        const nextSlots = pane.settings?.slots?.map((sid) => (sid === sessionId ? null : sid));
        const nextSettings = normalizePaneSettings(
          pane.settings
            ? {
                ...pane.settings,
                ...(nextSlots !== undefined ? { slots: nextSlots } : {}),
              }
            : undefined,
          remaining,
        );
        panes.set(id, {
          id: pane.id,
          name: pane.name,
          sessionIds: remaining,
          createdAt: pane.createdAt,
          ...(nextSettings !== undefined ? { settings: nextSettings } : {}),
        });
        const updated = panes.get(id);
        if (updated) publishPaneEvent({ type: 'pane.updated', pane: clonePane(updated) });
      }
      return changed;
    },

    async deletePane(id) {
      const trimmed = id.trim();
      const previousEntries = [...panes.entries()];
      if (!panes.delete(trimmed)) {
        throw new HttpError(404, 'PANE_NOT_FOUND', `no pane '${trimmed}'`);
      }
      try {
        await hooks.persist();
      } catch (error) {
        panes.clear();
        for (const [key, pane] of previousEntries) panes.set(key, pane);
        throw error;
      }
      publishPaneEvent({ type: 'pane.deleted', paneId: trimmed });
    },
  };
}
