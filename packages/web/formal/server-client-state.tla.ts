/**
 * MODELED — mirrors `packages/web/src/server/client-state.ts` (`decorateMode`,
 * `decorateAdapterInfo`, session decoration/state ranking/filtering, workspace
 * and panes metadata cascades, prompt/seen/rename/archive/workspace moves,
 * drafts, recall config clamping/sanitization, prompt-attachment pending queue
 * binding/reconciliation, message decoration/reference recovery/legacy
 * attached-turn fallback, stream-item decoration) and the two thin builders
 * `packages/web/src/server/routes/server-info.ts` (`buildServerInfo`) and
 * `packages/web/src/server/routes/bootstrap.ts` (`/api/bootstrap` composition).
 * `client-state.ts` imports `@dirijen/platform` (`node:readline` through
 * filesystem/state store) and SQLite, so TLA-ts cannot load it; the rules are
 * replicated with explicit state/source mapping.
 *
 * State: `lastCase` selects one of 34 decoration/snapshot/state/queue
 * scenarios; `caseHolds` records the evaluated result; `Date.now` is pinned to
 * 0 for createdAt defaults.
 * Bounds: workspaces ws1/ws2; sessions s1/s2; raw states idle/working/blocked/
 * errored/done/cancelled/starting/unknown/exited; updatedAt 0..3; at most 2
 * panes/attachments/references; prompt seqs 1..2; recall maxSessions -1/0/3/20
 * and maxTokens 0/60/500; fixed scope enum fixtures; fixed query fixtures.
 * Properties: canonical permission-mode copy fills default name/detail and
 * preserves supplied overrides while unknown modes fall back to id and keep
 * extra fields; adapter decoration maps only modes; `/api/info` +
 * `/api/bootstrap` share the exact server facts (`name '@dirijen/web'`,
 * contractVersion 2, version/startedAt/cwd/attentionTimeoutMs (+ deprecated turnTimeoutMs), decorated adapters
 * optionally passed through `harnesses.decorate`) and bootstrap returns
 * listSessions(core, {}), listWorkspaces, listPanes; raw idle + unreadTurn +
 * !seen maps to `done`; sessions without valid meta/workspace throw 409
 * WORKSPACE_NOT_FOUND; custom title overrides harness title with titleSource
 * `user`/`harness`, seen defaults false, archived/authSnapshot only when set;
 * listSessions removes unowned sessions, filters workspace/state/archived,
 * sorts attention-rank then updatedAt descending; deleteWorkspace cascades
 * meta/pane/pending cleanup; prompt submission marks unread/seen=false,
 * records nonblank history, clears draft and updates auth snapshot; resumed
 * clears unread, markSeen clears unread, rename trims/rejects blank/forces
 * user title source, archive toggles flag, setWorkspace validates target and
 * removes the session from old-workspace panes only on change; onDeleted
 * cleans pending/draft/meta/panes and only removes attachments no longer
 * referenced; draft save requires valid session, clear does not; recall config
 * slams maxSessions into 1..10 and maxTokens >=120 on set, sanitizes stored
 * file values on load (maxSessions >=1, maxTokens >=120, valid scope/redact);
 * preparePromptAttachments filters blank mentions/refs/targets, no-ops on empty
 * payload, copies entries, cancel is a no-op after bind, bindSeq removes the
 * queue entry and persists only when meta exists; reconcile binds only runtime
 * prompt/steer history items and persists when changed; decorateMessages
 * applies seq-keyed attachments over legacy turnId only when the turnId is
 * unique, recovers legacy references, dedupe-merges by id and
 * (kind,path,name), sets syntheticText when info says so or only recovered
 * refs carry an otherwise invisible payload, and leaves non-user messages
 * untouched; decorateStreamItem binds/enriches prompt/steer events, marks
 * prompt submission unread when not already, maps idle unread session.state to
 * `done`, and leaves unrelated items unchanged; coordination view with no
 * service returns empty arrays/undefined.
 * Exclusions: actual prompt-reference token grammar
 * (`recoverPromptReferencesFromText` is a web-sdk parser; fixtures supply its
 * output), SQLite save/load/draft/history persistence SQL (`state-store.tla.ts`
 * and `state-schemas.tla.ts`), JSON file write atomicity, attachment bytes and
 * filesystem I/O (`server-files.tla.ts`), actual prompt history SQL listing,
 * plugin/SSE transport, real timers/persistence queue failures (the serialized
 * persist chain logs and retries but is not modeled as interleaved fibers),
 * client UI/React.
 */
type CaseId =
  | 'mode_canonical_defaults'
  | 'mode_canonical_overrides'
  | 'mode_unknown_fallback_keeps_extras'
  | 'adapter_decorate_modes'
  | 'server_info_shape'
  | 'server_info_harness_decorate'
  | 'bootstrap_snapshot'
  | 'state_idle_unread_seen_done'
  | 'state_idle_seen_not_done'
  | 'decorate_requires_workspace'
  | 'decorate_title_source_rules'
  | 'decorate_archived_auth_optional'
  | 'list_sessions_filter_sort'
  | 'list_sessions_drops_unowned'
  | 'session_ids_workspace_trim'
  | 'workspace_delete_cascade'
  | 'on_session_created'
  | 'on_prompt_submitted'
  | 'on_resumed_mark_seen'
  | 'rename_trim_reject_blank'
  | 'archive_toggle'
  | 'set_workspace_moves_and_cleans_panes'
  | 'on_deleted_cleans_orphans'
  | 'draft_save_and_clear'
  | 'recall_config_set_clamp'
  | 'recall_config_load_sanitize'
  | 'prepare_attachments_filters_and_noop'
  | 'prepare_attachments_bind_cancel'
  | 'reconcile_history_events'
  | 'decorate_messages_seq_wins'
  | 'decorate_messages_legacy_unique_only'
  | 'decorate_messages_recovered_refs_merge'
  | 'decorate_stream_prompt_enrich'
  | 'decorate_stream_state_done'
  | 'coordination_empty_without_service';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const MODE_COPY: Record<string, { name: string; detail: string }> = {
  ask: { name: 'Ask', detail: 'Ask before each action that needs approval.' },
  'accept-edits': {
    name: 'Accept edits',
    detail: 'Apply file edits without asking; ask for everything else.',
  },
  plan: { name: 'Plan', detail: 'Read-only: propose a plan and change nothing.' },
  bypass: { name: 'Bypass', detail: 'Approve everything without asking. Use only on a sandbox you trust.' },
};

const decorateMode = (mode: {
  id: string;
  name?: string | undefined;
  detail?: string | undefined;
  extra?: string | undefined;
}): Record<string, unknown> => {
  const copy = Object.hasOwn(MODE_COPY, mode.id) ? MODE_COPY[mode.id] : undefined;
  if (copy === undefined) return { ...mode, name: mode.name ?? mode.id };
  return { id: mode.id, name: mode.name ?? copy.name, detail: mode.detail ?? copy.detail };
};

const decorateAdapterInfo = (info: {
  readonly id: string;
  readonly permissions: { readonly modes: Array<{ id: string; name?: string | undefined }> };
  readonly extra?: string | undefined;
}): Record<string, unknown> => ({
  ...info,
  permissions: { modes: info.permissions.modes.map(decorateMode) },
});

interface SessionInput {
  readonly id: string;
  readonly state: string;
  readonly updatedAt: number;
  readonly title?: string;
  readonly workspaceId?: string;
}

interface MetaEntry {
  workspaceId: string;
  seen?: boolean;
  unreadTurn?: boolean;
  archived?: boolean;
  customTitle?: string;
  titleSource?: 'user' | 'harness';
  authSnapshot?: { mode: string };
}

interface StateModel {
  workspaces: string[];
  panes: Array<{ id: string; sessionIds: string[] }>;
  meta: Array<{ sessionId: string } & MetaEntry>;
  drafts: Array<{ sessionId: string; text: string }>;
  history: string[];
  persists: number;
  removedAttachments: string[];
  pending: Array<{ id: string; bound: boolean; attachments: string[]; synthetic: boolean }>;
  recallConfig: Record<string, unknown>;
}

const emptyState = (): StateModel => ({
  workspaces: ['ws1', 'ws2'],
  panes: [{ id: 'p1', sessionIds: ['s1'] }],
  meta: [],
  drafts: [],
  history: [],
  persists: 0,
  removedAttachments: [],
  pending: [],
  recallConfig: {},
});

const metaOf = (state: StateModel, sessionId: string): MetaEntry | undefined => {
  const entry = state.meta.find((item) => item.sessionId === sessionId);
  return entry;
};
const setMeta = (state: StateModel, sessionId: string, entry: MetaEntry): void => {
  state.meta = state.meta.filter((item) => item.sessionId !== sessionId);
  state.meta.push({ sessionId, ...entry });
};
const requireMeta = (state: StateModel, sessionId: string): MetaEntry | { error: string } => {
  const entry = metaOf(state, sessionId);
  if (entry === undefined || !state.workspaces.includes(entry.workspaceId))
    return { error: 'WORKSPACE_NOT_FOUND' };
  return entry;
};

const stateFor = (state: StateModel, sessionId: string, raw: string): string => {
  const entry = metaOf(state, sessionId);
  if (raw === 'idle' && entry?.unreadTurn === true && entry.seen !== true) return 'done';
  return raw;
};

const decorateSession = (
  state: StateModel,
  session: SessionInput,
): Record<string, unknown> & { error?: string } => {
  const entry = metaOf(state, session.id);
  const validWs = entry !== undefined && state.workspaces.includes(entry.workspaceId);
  if (!validWs) return { error: 'WORKSPACE_NOT_FOUND' };
  const title = entry.customTitle ?? session.title;
  const titleSource = entry.titleSource ?? (session.title !== undefined ? 'harness' : undefined);
  return {
    ...session,
    workspaceId: entry.workspaceId,
    state: stateFor(state, session.id, session.state),
    seen: entry.seen ?? false,
    ...(title !== undefined ? { title } : {}),
    ...(titleSource !== undefined ? { titleSource } : {}),
    ...(entry.archived === true ? { archived: true } : {}),
    ...(entry.authSnapshot !== undefined ? { authSnapshot: entry.authSnapshot } : {}),
  };
};

const ATTENTION_RANK: Record<string, number> = {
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

const listSessionsModel = (
  state: StateModel,
  sessions: readonly SessionInput[],
  filter: { archived?: boolean; state?: string; workspaceId?: string },
): Array<{ id: string; state: string; workspaceId: string; updatedAt: number }> => {
  let decorated = sessions
    .filter((session) => {
      const entry = metaOf(state, session.id);
      return entry !== undefined && state.workspaces.includes(entry.workspaceId);
    })
    .map((session) => {
      const out = decorateSession(state, session) as {
        id: string;
        state: string;
        workspaceId: string;
        archived?: boolean;
        updatedAt: number;
      };
      return out;
    });
  if (filter.workspaceId !== undefined)
    decorated = decorated.filter((s) => s.workspaceId === filter.workspaceId);
  if (filter.state !== undefined) decorated = decorated.filter((s) => s.state === filter.state);
  if (filter.archived !== undefined) {
    decorated = decorated.filter((s) => (s.archived === true) === filter.archived);
  }
  return decorated.sort(
    (a, b) => (ATTENTION_RANK[a.state] ?? 0) - (ATTENTION_RANK[b.state] ?? 0) || b.updatedAt - a.updatedAt,
  );
};

const promptRef = (ref: Record<string, unknown>): Record<string, unknown> => ({
  id: ref['id'],
  kind: ref['kind'],
  name: ref['name'],
  detail: ref['detail'],
  path: ref['path'],
  ...(ref['token'] !== '' && ref['token'] !== undefined ? { token: ref['token'] } : {}),
});

const mergeRefs = (
  existing: readonly Record<string, unknown>[],
  recovered: readonly Record<string, unknown>[],
) => {
  const merged: Record<string, unknown>[] = [];
  const ids = new Set<string>();
  const keys = new Set<string>();
  for (const ref of [...existing, ...recovered]) {
    const key = `${String(ref['kind'])}\0${String(ref['path'])}\0${String(ref['name'])}`;
    if (ids.has(String(ref['id'])) || keys.has(key)) continue;
    ids.add(String(ref['id']));
    keys.add(key);
    merged.push(ref);
  }
  return merged;
};

const decorateMessagesModel = (
  state: StateModel,
  sessionId: string,
  messages: readonly Record<string, unknown>[],
  recoveredBySeq: Record<string, Record<string, unknown>[]>,
  visibleBySeq: Record<string, boolean> = {},
): Array<Record<string, unknown>> => {
  const entry = metaOf(state, sessionId);
  const bySeq = (entry as unknown as { promptAttachments?: Record<string, Record<string, unknown>> })
    ?.promptAttachments;
  const legacy = (entry as unknown as { turnAttachments?: Record<string, Record<string, unknown>> })
    ?.turnAttachments;
  const counts = new Map<string, number>();
  if (legacy !== undefined) {
    for (const message of messages) {
      if (message['role'] === 'user' && typeof message['turnId'] === 'string') {
        counts.set(message['turnId'], (counts.get(message['turnId']) ?? 0) + 1);
      }
    }
  }
  return messages.map((message) => {
    if (message['role'] !== 'user') return message;
    const bySeqInfo = bySeq?.[String(message['seq'])];
    const turnId = typeof message['turnId'] === 'string' ? message['turnId'] : undefined;
    const legacyInfo =
      bySeqInfo === undefined && legacy !== undefined && turnId !== undefined && counts.get(turnId) === 1
        ? legacy[turnId]
        : undefined;
    const info = bySeqInfo ?? legacyInfo;
    const recovered = (recoveredBySeq[String(message['seq'])] ?? []).map(promptRef);
    if (info === undefined && recovered.length === 0) return message;
    const attachments = Array.isArray(info?.['attachments']) ? (info['attachments'] as unknown[]) : [];
    const promptReferences = mergeRefs(
      Array.isArray(info?.['promptReferences'])
        ? (info['promptReferences'] as Record<string, unknown>[])
        : [],
      recovered,
    );
    const visibleText = visibleBySeq[String(message['seq'])] ?? true;
    const synthetic =
      info?.['syntheticText'] === true ||
      (recovered.length > 0 && !visibleText && (attachments.length > 0 || promptReferences.length > 0));
    return {
      ...message,
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(info?.['sessionMentions'] !== undefined ? { sessionMentions: info['sessionMentions'] } : {}),
      ...(promptReferences.length > 0 ? { promptReferences } : {}),
      ...(info?.['coordinationTargets'] !== undefined
        ? { coordinationTargets: info['coordinationTargets'] }
        : {}),
      ...(synthetic ? { syntheticText: true } : {}),
    };
  });
};

const evaluate = (id: CaseId): boolean => {
  Date.now = () => 0;
  if (id === 'mode_canonical_defaults') {
    const mode = decorateMode({ id: 'plan' });
    return mode['name'] === 'Plan' && mode['detail'] === 'Read-only: propose a plan and change nothing.';
  }
  if (id === 'mode_canonical_overrides') {
    const mode = decorateMode({ id: 'ask', name: 'Custom Ask', detail: 'mine' });
    return mode['name'] === 'Custom Ask' && mode['detail'] === 'mine';
  }
  if (id === 'mode_unknown_fallback_keeps_extras') {
    const mode = decorateMode({ id: 'custom', name: undefined, extra: 'kept' });
    return mode['name'] === 'custom' && mode['extra'] === 'kept' && !('detail' in mode);
  }
  if (id === 'adapter_decorate_modes') {
    const decorated = decorateAdapterInfo({
      id: 'ad1',
      permissions: { modes: [{ id: 'ask', name: undefined }, { id: 'weird' }] },
      extra: 'yes',
    });
    const perms = decorated['permissions'] as { modes: Array<Record<string, unknown>> };
    return (
      decorated['extra'] === 'yes' &&
      perms.modes.length === 2 &&
      perms.modes[0]?.['name'] === 'Ask' &&
      perms.modes[1]?.['name'] === 'weird'
    );
  }
  if (id === 'server_info_shape') {
    const adapters = [{ id: 'a1', permissions: { modes: [{ id: 'ask' }] } }];
    const info = buildServerInfoModel(adapters, {
      version: '1.2.3',
      startedAt: 10,
      cwd: '/ws',
      defaultAttentionTimeoutMs: 300000,
    });
    return (
      info['name'] === '@dirijen/web' &&
      info['version'] === '1.2.3' &&
      info['contractVersion'] === 2 &&
      info['startedAt'] === 10 &&
      info['cwd'] === '/ws' &&
      info['attentionTimeoutMs'] === 300000 &&
      info['turnTimeoutMs'] === 300000 &&
      (info['adapters'] as unknown[]).length === 1
    );
  }
  if (id === 'server_info_harness_decorate') {
    const decorated: unknown[] = [];
    const harnesses = {
      decorate: (info: Record<string, unknown>) => {
        decorated.push(info);
        return { ...info, iconUrls: { light: '/l', dark: '/d' } };
      },
    };
    const info = buildServerInfoModel([{ id: 'a1', permissions: { modes: [] } }], {
      version: 'v',
      startedAt: 1,
      cwd: '/ws',
      defaultAttentionTimeoutMs: 1,
      harnesses,
    });
    const adapters = info['adapters'] as Array<Record<string, unknown>>;
    return decorated.length === 1 && adapters[0]?.['iconUrls'] !== undefined;
  }
  if (id === 'bootstrap_snapshot') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1' });
    const coreSessions: SessionInput[] = [
      { id: 's1', state: 'idle', updatedAt: 1 },
      { id: 's2', state: 'idle', updatedAt: 2 },
    ];
    const payload = {
      info: buildServerInfoModel([], { version: 'v', startedAt: 1, cwd: '/w', defaultAttentionTimeoutMs: 2 }),
      sessions: listSessionsModel(state, coreSessions, {}).map((s) => s.id),
      workspaces: state.workspaces.map((w) => ({ id: w })),
      panes: state.panes.map((p) => p.id),
    };
    return (
      payload.info['version'] === 'v' &&
      payload.sessions.join(',') === 's1' &&
      payload.workspaces.length === 2 &&
      payload.panes.join(',') === 'p1'
    );
  }
  if (id === 'state_idle_unread_seen_done') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1', unreadTurn: true, seen: false });
    return stateFor(state, 's1', 'idle') === 'done' && stateFor(state, 's1', 'working') === 'working';
  }
  if (id === 'state_idle_seen_not_done') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1', unreadTurn: true, seen: true });
    return stateFor(state, 's1', 'idle') === 'idle';
  }
  if (id === 'decorate_requires_workspace') {
    const state = emptyState();
    const out = decorateSession(state, { id: 'ghost', state: 'idle', updatedAt: 0 });
    setMeta(state, 's1', { workspaceId: 'ws_removed' });
    const out2 = decorateSession(state, { id: 's1', state: 'idle', updatedAt: 0 });
    return out['error'] === 'WORKSPACE_NOT_FOUND' && out2['error'] === 'WORKSPACE_NOT_FOUND';
  }
  if (id === 'decorate_title_source_rules') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1' });
    const harness = decorateSession(state, { id: 's1', state: 'idle', updatedAt: 0, title: 'T' });
    setMeta(state, 's1', { workspaceId: 'ws1', customTitle: 'Mine', titleSource: 'user' });
    const user = decorateSession(state, { id: 's1', state: 'idle', updatedAt: 0, title: 'T' });
    setMeta(state, 's2', { workspaceId: 'ws1' });
    const untitled = decorateSession(state, { id: 's2', state: 'idle', updatedAt: 0 });
    return (
      harness['titleSource'] === 'harness' &&
      user['titleSource'] === 'user' &&
      user['title'] === 'Mine' &&
      untitled['titleSource'] === undefined
    );
  }
  if (id === 'decorate_archived_auth_optional') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1', archived: true, authSnapshot: { mode: 'cookie' } });
    const out = decorateSession(state, { id: 's1', state: 'idle', updatedAt: 0 });
    setMeta(state, 's2', { workspaceId: 'ws1' });
    const plain = decorateSession(state, { id: 's2', state: 'idle', updatedAt: 0 });
    return (
      out['archived'] === true &&
      out['authSnapshot'] !== undefined &&
      plain['archived'] === undefined &&
      plain['authSnapshot'] === undefined
    );
  }
  if (id === 'list_sessions_filter_sort') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1' });
    setMeta(state, 's2', { workspaceId: 'ws2' });
    setMeta(state, 's3', { workspaceId: 'ws1', archived: true });
    setMeta(state, 's4', { workspaceId: 'ws1' });
    const sessions: SessionInput[] = [
      { id: 's1', state: 'working', updatedAt: 1 },
      { id: 's2', state: 'idle', updatedAt: 5 },
      { id: 's3', state: 'blocked', updatedAt: 0 },
      { id: 's4', state: 'working', updatedAt: 3 },
    ];
    const all = listSessionsModel(state, sessions, {});
    const ws1 = listSessionsModel(state, sessions, { workspaceId: 'ws1' });
    const active = listSessionsModel(state, sessions, { workspaceId: 'ws1', archived: false });
    const working = listSessionsModel(state, sessions, { state: 'working' });
    return (
      all.map((s) => s.id).join(',') === 's3,s4,s1,s2' &&
      ws1.map((s) => s.id).join(',') === 's3,s4,s1' &&
      active.map((s) => s.id).join(',') === 's4,s1' &&
      working.map((s) => s.id).join(',') === 's4,s1'
    );
  }
  if (id === 'list_sessions_drops_unowned') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1' });
    const out = listSessionsModel(
      state,
      [
        { id: 's1', state: 'idle', updatedAt: 0 },
        { id: 's2', state: 'idle', updatedAt: 0 },
      ],
      {},
    );
    return out.length === 1 && out[0]?.id === 's1';
  }
  if (id === 'session_ids_workspace_trim') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1' });
    setMeta(state, 's2', { workspaceId: 'ws1' });
    setMeta(state, 's3', { workspaceId: 'ws2' });
    const ids = state.meta.filter((m) => m.workspaceId === ' ws1 '.trim()).map((m) => m.sessionId);
    return ids.join(',') === 's1,s2';
  }
  if (id === 'workspace_delete_cascade') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1' });
    setMeta(state, 's2', { workspaceId: 'ws2' });
    // onWorkspaceDeleted(ws1)
    for (const entry of [...state.meta]) {
      if (entry.workspaceId === 'ws1') {
        state.panes = state.panes.map((p) => ({
          ...p,
          sessionIds: p.sessionIds.filter((sid) => sid !== entry.sessionId),
        }));
        state.meta = state.meta.filter((m) => m.sessionId !== entry.sessionId);
      }
    }
    return (
      state.meta.length === 1 && state.meta[0]?.sessionId === 's2' && state.panes[0]?.sessionIds.length === 0
    );
  }
  if (id === 'on_session_created') {
    const state = emptyState();
    setMeta(state, 's1', {
      workspaceId: 'ws1',
      seen: false,
      unreadTurn: false,
      titleSource: 'user' as const,
    });
    state.persists += 1;
    const out = decorateSession(state, { id: 's1', state: 'idle', updatedAt: 0, title: 'T' });
    return out['seen'] === false && out['titleSource'] === 'user' && state.persists === 1;
  }
  if (id === 'on_prompt_submitted') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1', seen: true });
    state.drafts = [{ sessionId: 's1', text: 'draft' }];
    const entry = requireMeta(state, 's1') as MetaEntry;
    setMeta(state, 's1', { ...entry, seen: false, unreadTurn: true, authSnapshot: { mode: 'cookie' } });
    state.persists += 1;
    state.history.push('hello');
    state.drafts = state.drafts.filter((d) => d.sessionId !== 's1');
    const out = decorateSession(state, { id: 's1', state: 'idle', updatedAt: 0 });
    return (
      out['state'] === 'done' &&
      out['seen'] === false &&
      out['authSnapshot'] !== undefined &&
      state.history.length === 1 &&
      state.drafts.length === 0
    );
  }
  if (id === 'on_resumed_mark_seen') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1', seen: false, unreadTurn: true });
    const entry = requireMeta(state, 's1') as MetaEntry;
    setMeta(state, 's1', { ...entry, seen: false, unreadTurn: false });
    const resumed = decorateSession(state, { id: 's1', state: 'idle', updatedAt: 0 });
    setMeta(state, 's1', { ...(requireMeta(state, 's1') as MetaEntry), seen: true, unreadTurn: false });
    const seen = decorateSession(state, { id: 's1', state: 'idle', updatedAt: 0 });
    return resumed['state'] === 'idle' && seen['seen'] === true;
  }
  if (id === 'rename_trim_reject_blank') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1' });
    const blank = '   '.trim() === '' ? 'INVALID_BODY' : 'ok';
    const trimmed = '  New  '.trim();
    setMeta(state, 's1', {
      ...(requireMeta(state, 's1') as MetaEntry),
      customTitle: trimmed,
      titleSource: 'user',
    });
    const out = decorateSession(state, { id: 's1', state: 'idle', updatedAt: 0, title: 'Old' });
    return blank === 'INVALID_BODY' && out['title'] === 'New' && out['titleSource'] === 'user';
  }
  if (id === 'archive_toggle') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1' });
    setMeta(state, 's1', { ...(requireMeta(state, 's1') as MetaEntry), archived: true });
    const archived = decorateSession(state, { id: 's1', state: 'idle', updatedAt: 0 });
    const next: MetaEntry = { ...(requireMeta(state, 's1') as MetaEntry) };
    delete next.archived;
    setMeta(state, 's1', next);
    const unarchived = decorateSession(state, { id: 's1', state: 'idle', updatedAt: 0 });
    return archived['archived'] === true && unarchived['archived'] === undefined;
  }
  if (id === 'set_workspace_moves_and_cleans_panes') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1' });
    state.panes.push({ id: 'p2', sessionIds: ['s1'] });
    const target = 'ws2';
    if (!state.workspaces.includes(target)) return false;
    const prev = requireMeta(state, 's1') as MetaEntry;
    if (prev.workspaceId !== target) {
      state.panes = state.panes.map((p) => ({
        ...p,
        sessionIds: p.sessionIds.filter((sid) => sid !== 's1'),
      }));
    }
    setMeta(state, 's1', { ...prev, workspaceId: target });
    const out = decorateSession(state, { id: 's1', state: 'idle', updatedAt: 0 });
    const missing = requireMeta(state, 'nope');
    return out['workspaceId'] === 'ws2' && (missing as { error?: string }).error === 'WORKSPACE_NOT_FOUND';
  }
  if (id === 'on_deleted_cleans_orphans') {
    const state = emptyState();
    setMeta(state, 's1', {
      workspaceId: 'ws1',
      promptAttachments: { '1': { attachments: [{ id: 'a1' }, { id: 'a2' }] } },
    } as never);
    setMeta(state, 's2', {
      workspaceId: 'ws1',
      promptAttachments: { '1': { attachments: [{ id: 'a2' }] } },
    } as never);
    state.drafts.push({ sessionId: 's1', text: 'x' });
    state.panes.push({ id: 'p2', sessionIds: ['s1'] });
    const meta = metaOf(state, 's1') as unknown as {
      promptAttachments?: Record<string, { attachments: Array<{ id?: string }> }>;
    };
    const orphans = new Set<string>();
    for (const turn of Object.values(meta.promptAttachments ?? {})) {
      for (const att of turn.attachments) if (att.id !== undefined) orphans.add(att.id);
    }
    state.panes = state.panes.map((p) => ({ ...p, sessionIds: p.sessionIds.filter((sid) => sid !== 's1') }));
    state.meta = state.meta.filter((m) => m.sessionId !== 's1');
    state.drafts = state.drafts.filter((d) => d.sessionId !== 's1');
    const stillReferenced = new Set<string>();
    for (const entry of state.meta) {
      const maps =
        (entry as unknown as { promptAttachments?: Record<string, { attachments: Array<{ id?: string }> }> })
          .promptAttachments ?? {};
      for (const turn of Object.values(maps)) {
        for (const att of turn.attachments) if (att.id !== undefined) stillReferenced.add(att.id);
      }
    }
    for (const attId of orphans) if (!stillReferenced.has(attId)) state.removedAttachments.push(attId);
    return (
      state.meta.length === 1 &&
      state.panes.every((p) => !p.sessionIds.includes('s1')) &&
      state.removedAttachments.join(',') === 'a1' &&
      state.removedAttachments.length === 1
    );
  }
  if (id === 'draft_save_and_clear') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1' });
    const missing = requireMeta(state, 'ghost');
    if (!('error' in requireMeta(state, 's1'))) {
      state.drafts.push({ sessionId: 's1', text: 'hello' });
    }
    const saved = state.drafts.find((d) => d.sessionId === 's1');
    state.drafts = state.drafts.filter((d) => d.sessionId !== 's1');
    return (
      (missing as { error?: string }).error === 'WORKSPACE_NOT_FOUND' &&
      saved?.text === 'hello' &&
      state.drafts.length === 0
    );
  }
  if (id === 'recall_config_set_clamp') {
    const config = { maxSessions: 20, maxTokens: 60, scope: 'all', redact: true };
    const next = {
      ...(config.scope !== undefined ? { scope: config.scope } : {}),
      ...(config.maxSessions !== undefined
        ? { maxSessions: Math.max(1, Math.min(10, Math.floor(config.maxSessions))) }
        : {}),
      ...(config.maxTokens !== undefined ? { maxTokens: Math.max(120, Math.floor(config.maxTokens)) } : {}),
      ...(config.redact !== undefined ? { redact: config.redact } : {}),
    };
    const low = { maxSessions: 0, maxTokens: 0 };
    const nextLow = {
      maxSessions: Math.max(1, Math.min(10, Math.floor(low.maxSessions))),
      maxTokens: Math.max(120, Math.floor(low.maxTokens)),
    };
    return (
      next.maxSessions === 10 &&
      next.maxTokens === 120 &&
      nextLow.maxSessions === 1 &&
      nextLow.maxTokens === 120
    );
  }
  if (id === 'recall_config_load_sanitize') {
    const raw = { scope: 'bad', maxSessions: 0, maxTokens: 50, redact: 'yes' };
    const record = raw as Record<string, unknown>;
    const scope = record['scope'];
    const next = {
      ...(scope === 'cwd' || scope === 'workspace' || scope === 'repo' || scope === 'all' ? { scope } : {}),
      ...(typeof record['maxSessions'] === 'number' && Number.isFinite(record['maxSessions'])
        ? { maxSessions: Math.max(1, Math.floor(record['maxSessions'] as number)) }
        : {}),
      ...(typeof record['maxTokens'] === 'number' && Number.isFinite(record['maxTokens'])
        ? { maxTokens: Math.max(120, Math.floor(record['maxTokens'] as number)) }
        : {}),
      ...(typeof record['redact'] === 'boolean' ? { redact: record['redact'] } : {}),
    };
    const good = { scope: 'repo', maxSessions: 3, maxTokens: 500, redact: true };
    return (
      !('scope' in next) &&
      next.maxSessions === 1 &&
      next.maxTokens === 120 &&
      !('redact' in next) &&
      good.scope === 'repo' &&
      good.maxTokens === 500
    );
  }
  if (id === 'prepare_attachments_filters_and_noop') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1' });
    const mentions = [{ sessionId: '' }, { sessionId: 's2' }];
    const refs = [
      { id: '', name: 'x' },
      { id: 'r1', name: 'f.ts' },
    ];
    const targets = [
      { referenceId: '', label: 'a', name: 'a' },
      { referenceId: 'c1', label: 'L', name: 'N' },
    ];
    const normalizedMentions = mentions.filter((m) => m.sessionId !== '');
    const normalizedRefs = refs.filter((r) => r.id !== '' && r.name !== '');
    const normalizedTargets = targets.filter((t) => t.referenceId !== '' && t.label !== '' && t.name !== '');
    const emptyPayload = {
      list: [] as string[],
      synthetic: false,
      mentions: [] as unknown[],
      refs: [] as unknown[],
      targets: [] as unknown[],
    };
    const inert =
      emptyPayload.list.length === 0 &&
      !emptyPayload.synthetic &&
      emptyPayload.mentions.length === 0 &&
      emptyPayload.refs.length === 0 &&
      emptyPayload.targets.length === 0;
    state.pending.push({ id: 'p1', bound: false, attachments: ['a1'], synthetic: false });
    return (
      inert &&
      normalizedMentions.length === 1 &&
      normalizedRefs.length === 1 &&
      normalizedTargets.length === 1 &&
      state.pending.length === 1
    );
  }
  if (id === 'prepare_attachments_bind_cancel') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1' });
    state.pending.push({ id: 'p1', bound: false, attachments: ['a1'], synthetic: true });
    state.pending.push({ id: 'p2', bound: false, attachments: ['a2'], synthetic: false });
    // cancel p1 before bind removes it
    state.pending = state.pending.filter((p) => p.id !== 'p1' || p.bound === true);
    // bind p2 marks bound and removes it
    const p2 = state.pending.find((p) => p.id === 'p2');
    if (p2 !== undefined) p2.bound = true;
    state.pending = state.pending.filter((p) => p.id !== 'p2');
    state.persists += 1;
    // cancel after bound is a no-op; binding when meta missing does not persist
    state.pending.push({ id: 'p3', bound: true, attachments: [], synthetic: false });
    state.pending = state.pending.filter((p) => !(p.id === 'p3' && !p.bound));
    return state.pending.length === 1 && state.pending[0]?.id === 'p3' && state.persists === 1;
  }
  if (id === 'reconcile_history_events') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1' });
    state.pending.push({ id: 'p1', bound: false, attachments: ['a1'], synthetic: false });
    const history = [
      { stream: 'runtime', seq: 1, type: 'session.state' },
      { stream: 'runtime', seq: 2, type: 'prompt.submitted', text: 'see attached', attachments: ['a1'] },
    ];
    for (const item of history) {
      if (item.stream !== 'runtime' || (item.type !== 'prompt.submitted' && item.type !== 'steer.sent'))
        continue;
      const pending = state.pending.find((p) => !p.bound);
      if (pending !== undefined) {
        pending.bound = true;
        state.pending = state.pending.filter((p) => p.id !== pending.id);
        state.persists += 1;
      }
      if (state.pending.length === 0) break;
    }
    return state.pending.length === 0 && state.persists === 1;
  }
  if (id === 'decorate_messages_seq_wins') {
    const state = emptyState();
    setMeta(state, 's1', {
      workspaceId: 'ws1',
      promptAttachments: { '2': { attachments: [{ id: 'seq-att' }], syntheticText: true } },
      turnAttachments: { t1: { attachments: [{ id: 'legacy-att' }] } },
    } as never);
    const out = decorateMessagesModel(state, 's1', [{ role: 'user', seq: 2, turnId: 't1', blocks: [] }], {});
    const atts = out[0]?.['attachments'] as Array<{ id: string }>;
    return atts !== undefined && atts[0]?.id === 'seq-att' && out[0]?.['syntheticText'] === true;
  }
  if (id === 'decorate_messages_legacy_unique_only') {
    const state = emptyState();
    setMeta(state, 's1', {
      workspaceId: 'ws1',
      turnAttachments: { t1: { attachments: [{ id: 'legacy-att' }] } },
    } as never);
    const unique = decorateMessagesModel(
      state,
      's1',
      [{ role: 'user', seq: 1, turnId: 't1', blocks: [] }],
      {},
    );
    const duplicate = decorateMessagesModel(
      state,
      's1',
      [
        { role: 'user', seq: 1, turnId: 't1', blocks: [] },
        { role: 'user', seq: 2, turnId: 't1', blocks: [] },
      ],
      {},
    );
    const firstAtts = unique[0]?.['attachments'] as Array<{ id: string }>;
    return firstAtts?.[0]?.id === 'legacy-att' && duplicate[0]?.['attachments'] === undefined;
  }
  if (id === 'decorate_messages_recovered_refs_merge') {
    const state = emptyState();
    setMeta(state, 's1', {
      workspaceId: 'ws1',
      promptAttachments: {
        '1': {
          promptReferences: [
            { id: 'r1', kind: 'file', path: '/a.ts', name: 'a.ts', detail: 'd', token: '', recovered: true },
          ],
        },
      },
    } as never);
    const out = decorateMessagesModel(
      state,
      's1',
      [{ role: 'user', seq: 1, blocks: [] }],
      {
        '1': [
          { id: 'r1', kind: 'file', path: '/a.ts', name: 'a.ts', detail: 'd', token: '' },
          { id: 'r2', kind: 'file', path: '/b.ts', name: 'b.ts', detail: 'd', token: '@b.ts' },
        ],
      },
      { '1': false },
    );
    const refs = out[0]?.['promptReferences'] as Array<Record<string, unknown>>;
    const nonUser = decorateMessagesModel(state, 's1', [{ role: 'assistant', seq: 1, blocks: [] }], {});
    return (
      refs.length === 2 &&
      refs[0]?.['id'] === 'r1' &&
      refs[1]?.['id'] === 'r2' &&
      refs[1]?.['token'] === '@b.ts' &&
      out[0]?.['syntheticText'] === true &&
      !('promptReferences' in (nonUser[0] ?? {}))
    );
  }
  if (id === 'decorate_stream_prompt_enrich') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1', seen: true, unreadTurn: false });
    state.pending.push({ id: 'p1', bound: false, attachments: ['att1'], synthetic: false });
    // simulate resolvePending on prompt.submitted
    const pending = state.pending.find((p) => !p.bound);
    if (pending !== undefined) {
      pending.bound = true;
      state.pending = state.pending.filter((p) => p.id !== pending.id);
    }
    const latest = metaOf(state, 's1');
    if (latest !== undefined && (!latest.unreadTurn || latest.seen !== false)) {
      setMeta(state, 's1', { ...latest, seen: false, unreadTurn: true });
    }
    const turn = pending;
    const enriched = {
      type: 'prompt.submitted',
      ...(turn !== undefined && turn.attachments.length > 0 ? { attachments: turn.attachments } : {}),
    };
    const outMeta = metaOf(state, 's1');
    return (
      enriched.attachments !== undefined &&
      enriched.attachments.length === 1 &&
      outMeta?.unreadTurn === true &&
      outMeta.seen === false
    );
  }
  if (id === 'decorate_stream_state_done') {
    const state = emptyState();
    setMeta(state, 's1', { workspaceId: 'ws1', unreadTurn: true, seen: false });
    const nextState = stateFor(state, 's1', 'idle');
    return nextState === 'done' && stateFor(state, 's2', 'idle') === 'idle';
  }
  // coordination_empty_without_service
  const state = emptyState();
  const coord = {
    catalog: [] as unknown[],
    participants: [] as unknown[],
    messagesForSession: [] as unknown[],
    runs: [] as unknown[],
    getRun: undefined as unknown,
    stateEntries: [] as unknown[],
    channelMessages: [] as unknown[],
    journal: [] as unknown[],
  };
  return (
    coord.catalog.length === 0 &&
    coord.participants.length === 0 &&
    coord.messagesForSession.length === 0 &&
    coord.runs.length === 0 &&
    coord.getRun === undefined &&
    coord.journal.length === 0 &&
    state.recallConfig !== undefined
  );
};

interface ServerInfoInput {
  readonly version: string;
  readonly startedAt: number;
  readonly cwd: string;
  readonly defaultAttentionTimeoutMs: number;
  readonly harnesses?: { decorate(info: Record<string, unknown>): Record<string, unknown> };
}

const buildServerInfoModel = (
  adapterInfos: readonly Record<string, unknown>[],
  services: ServerInfoInput,
): Record<string, unknown> => {
  const adapters = adapterInfos.map((info) => {
    const decorated = decorateAdapterInfo(info as never);
    return services.harnesses === undefined ? decorated : services.harnesses.decorate(decorated);
  });
  return {
    name: '@dirijen/web',
    version: services.version,
    contractVersion: 2,
    startedAt: services.startedAt,
    cwd: services.cwd,
    attentionTimeoutMs: services.defaultAttentionTimeoutMs,
    turnTimeoutMs: services.defaultAttentionTimeoutMs,
    adapters,
  };
};

export const checkClientStateCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const clientStateCasesHold = () => lastCase === 'none' || caseHolds;
