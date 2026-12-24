/**
 * Pure client session-list folding helpers.
 *
 * Extracted so the SSE fold, warmup predicate, and pane cleanup rules can be
 * modeled without React or the browser. `hooks/use-sessions.ts` delegates to
 * these functions and keeps only the store/load/effect wiring.
 */
import type { Pane, QuotaWindow, Session, StreamItem, Usage } from '@dirijen/web-sdk';
import { applyQuotaEvent } from './quota.ts';

/** The wire may decorate an adapter row with icon URLs the protocol type omits; read them structurally. */
export function readIconUrls(row: unknown): { light: string; dark: string } | null {
  if (typeof row !== 'object' || row === null || !('iconUrls' in row)) return null;
  const candidate: unknown = row.iconUrls;
  if (typeof candidate !== 'object' || candidate === null) return null;
  if (!('light' in candidate) || !('dark' in candidate)) return null;
  const { light, dark } = candidate;
  return typeof light === 'string' && typeof dark === 'string' ? { light, dark } : null;
}

/**
 * A `usage` event is partial; merge it over the last live reading.
 *
 * Absent fields are NOT readings of zero — a spec rule can list a field it
 * could not read, and the resulting `undefined` must not erase a figure an
 * earlier report established. This is the same rule core applies on the server.
 */
export function patchUsage(session: Session, usage: Usage | null | undefined): Session | null {
  if (usage === null || usage === undefined) return null;
  const reported: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(usage)) {
    if (value !== undefined) reported[field] = value;
  }
  if (Object.keys(reported).length === 0) return null;
  return { ...session, usage: { ...session.usage, ...(reported as Usage) } };
}

/**
 * A `quota` event is ONE billing/quota window (the provider's usage limits,
 * not the context window); merge it into that window's reading by the same
 * identity and partial-merge rule core applies on the server.
 */
export function patchQuota(session: Session, window: QuotaWindow): Session | null {
  const quota = applyQuotaEvent(session.quota, window);
  return quota === null ? null : { ...session, quota };
}

/**
 * Whether opening this session should warm its harness process up to learn
 * the facts a snapshot may not carry: the command catalogue, MCP status, the
 * context window — and the thinking-level catalogue.
 *
 * `availableEfforts` ABSENT (as opposed to `[]`) is the tell for the last one:
 * sessions persisted before effort existed have no such field at all, and `[]`
 * means "learned — this model offers no levels".
 */
export function sessionNeedsWarmup(
  session: Pick<Session, 'commands' | 'mcpStatus' | 'usage'> & {
    availableEfforts?: Session['availableEfforts'];
  },
  effortLearnable: boolean,
): boolean {
  return (
    session.commands.length === 0 ||
    session.mcpStatus === undefined ||
    session.usage?.contextWindow === undefined ||
    (effortLearnable && session.availableEfforts === undefined)
  );
}

/** Pure fold of one stream item into the cached session (null = no change). */
export function patchSessionFromEvent(session: Session, item: StreamItem): Session | null {
  if (item.stream === 'runtime') {
    const event = item.event;
    switch (event.type) {
      case 'session.state':
        return { ...session, state: event.state as Session['state'], updatedAt: item.at };
      case 'session.model': {
        const next: Session = { ...session, updatedAt: item.at };
        if (event.model === null) delete next.model;
        else next.model = event.model;
        // A report from the previous turn describes the OLD model. Keep the
        // selection, drop the stale claim until the harness reports again.
        delete next.activeModel;
        // The learned effort catalogue is a per-model fact on the client too:
        // levels learned under the old model must not be offered (or validated
        // against) under the new one. The next config fold re-teaches them;
        // `[]` (not absent) keeps the selection itself.
        next.availableEfforts = [];
        delete next.activeEffort;
        // The window size belongs to the model, not the conversation. This
        // frame may reach us before the setModel response, so clear it here too.
        if (next.usage?.contextWindow !== undefined) {
          const { contextWindow: _old, ...rest } = next.usage;
          if (Object.keys(rest).length === 0) delete next.usage;
          else next.usage = rest;
        }
        return next;
      }
      case 'session.mode': {
        const next: Session = { ...session, updatedAt: item.at };
        if (event.permissionMode === null) delete next.permissionMode;
        else next.permissionMode = event.permissionMode;
        delete next.modeCurrent;
        return next;
      }
      case 'session.effort': {
        const next: Session = { ...session, updatedAt: item.at };
        if (event.effort === null) delete next.effort;
        else next.effort = event.effort;
        // Same rule as model/mode: the report describes the previous setting.
        delete next.activeEffort;
        return next;
      }
      case 'session.commands':
        return { ...session, commands: event.commands, updatedAt: item.at };
      case 'session.mcpServers':
        return { ...session, mcpStatus: event.servers, updatedAt: item.at };
      case 'session.config': {
        const currentOptions = session.configOptions ?? [];
        const idx = currentOptions.findIndex((opt) => opt.id === event.key);
        if (idx < 0) return null;
        const nextOptions = currentOptions.slice();
        const existing = nextOptions[idx] as NonNullable<Session['configOptions']>[number];
        nextOptions[idx] = { ...existing, current: event.value };
        return { ...session, configOptions: nextOptions, updatedAt: item.at };
      }
      case 'session.closed':
        return { ...session, state: 'exited', updatedAt: item.at };
      case 'prompt.submitted':
        return { ...session, updatedAt: item.at };
      default:
        return null;
    }
  }

  if (item.stream !== 'agent') return null;

  const event = item.event;
  switch (event.type) {
    case 'session.started': {
      const next: Session = {
        ...session,
        nativeId: event.sessionId,
        updatedAt: item.at,
      };
      if (event.model !== undefined) next.activeModel = event.model;
      if (event.modes !== undefined) {
        if (event.modes.current !== undefined) next.modeCurrent = event.modes.current;
        next.availableModes = event.modes.available;
      }
      return next;
    }
    case 'session.info': {
      if (event.title === undefined || session.titleSource === 'user') return null;
      return { ...session, title: event.title, titleSource: 'harness', updatedAt: item.at };
    }
    case 'commands':
      return { ...session, commands: event.commands, updatedAt: item.at };
    case 'config': {
      // Mirror core's derivation: the thought option is the effort catalogue
      // for the current model, so the pill tracks model switches even before
      // a snapshot catches up. No thought option clears both facts.
      const thought = event.options.find((option) => option.category === 'thought');
      const next: Session = { ...session, configOptions: event.options, updatedAt: item.at };
      if (thought?.type === 'select') {
        next.availableEfforts = (thought.choices ?? []).map((choice) => ({
          id: choice.value,
          ...(choice.name !== choice.value ? { name: choice.name } : {}),
        }));
      } else if (thought !== undefined && typeof thought.current === 'string' && thought.current !== '') {
        next.availableEfforts = [{ id: thought.current }];
      } else {
        next.availableEfforts = [];
      }
      if (thought !== undefined && typeof thought.current === 'string' && thought.current !== '') {
        next.activeEffort = thought.current;
      } else {
        delete next.activeEffort;
      }
      return next;
    }
    case 'turn.completed': {
      const touched = { ...session, updatedAt: item.at };
      // Keep the client and core in step: a cancelled turn's final usage is not
      // a new measurement, even if the harness sends zeros with its abort.
      if (event.stopReason === 'cancelled') return touched;
      return event.usage === undefined ? touched : patchUsage(touched, event.usage);
    }
    case 'usage': {
      const { type: _type, ...usage } = event;
      return patchUsage(session, usage);
    }
    case 'quota': {
      const { type: _type, ...window } = event;
      return patchQuota(session, window);
    }
    case 'compaction': {
      if (event.status !== 'completed') return null;
      if (event.tokensAfter !== undefined) return patchUsage(session, { contextTokens: event.tokensAfter });
      // Mirror core: no fresh reading means the held figure is the known-stale
      // pre-compaction size. Clear it until the next usage report lands.
      if (session.usage?.contextTokens === undefined) return null;
      const { contextTokens: _stale, ...rest } = session.usage;
      const cleared: Session = { ...session, updatedAt: item.at };
      if (Object.keys(rest).length === 0) delete cleared.usage;
      else cleared.usage = rest;
      return cleared;
    }
    default:
      return null;
  }
}

/** Drop one deleted session from every pane's members and settings slots. */
export function removeSessionFromPanes(panes: readonly Pane[], sessionId: string): Pane[] {
  return panes.map((p) => {
    if (!p.sessionIds.includes(sessionId) && !p.settings?.slots?.includes(sessionId)) return p;
    const next: Pane = {
      ...p,
      sessionIds: p.sessionIds.filter((id) => id !== sessionId),
    };
    if (p.settings !== undefined) {
      const { maximizedSessionId, ...restSettings } = p.settings;
      next.settings = {
        ...restSettings,
        ...(p.settings.slots ? { slots: p.settings.slots.map((id) => (id === sessionId ? null : id)) } : {}),
        ...(maximizedSessionId !== undefined && maximizedSessionId !== sessionId
          ? { maximizedSessionId }
          : {}),
      };
    }
    return next;
  });
}

/** Drop every deleted session (a removed workspace's members) from panes. */
export function removeSessionsFromPanes(panes: readonly Pane[], removedIds: ReadonlySet<string>): Pane[] {
  return panes.map((p) => ({
    ...p,
    sessionIds: p.sessionIds.filter((id) => !removedIds.has(id)),
    ...(p.settings?.slots
      ? {
          settings: {
            ...p.settings,
            slots: p.settings.slots.map((id) => (id && removedIds.has(id) ? null : id)),
          },
        }
      : {}),
  }));
}

/** Replace the matching row or append it (used for panes/workspaces). */
export function upsertRowById<T extends { readonly id: string }>(rows: readonly T[], row: T): T[] {
  const idx = rows.findIndex((candidate) => candidate.id === row.id);
  if (idx < 0) return [...rows, row];
  const next = rows.slice();
  next[idx] = row;
  return next;
}
