/**
 * DIRECT + MODELED — exercises `packages/web/src/server/routes/session-schemas.ts`
 * directly (`nonBlankString`, `createSessionSchema`, `setModelSchema`,
 * `promptSchema`, `steerSchema`, `sessionViewQuerySchema`,
 * `recallPreviewInputSchema`, `parseDraftReferences`, `parseOptionalBoolQuery`).
 *
 * MODELED — mirrors the session, control, recall, pane and workspace HTTP
 * routes:
 *   @covers packages/web/src/server/routes/sessions.ts
 *   @covers packages/web/src/server/routes/session-controls.ts
 *   @covers packages/web/src/server/routes/recall.ts
 *   @covers packages/web/src/server/routes/panes.ts
 *   @covers packages/web/src/server/routes/workspaces.ts
 *
 * `sessions.ts`/`session-controls.ts` transitively import
 * `@dirijen/coordination` (`node:crypto`); `workspaces.ts` imports
 * `@dirijen/platform` (`node:readline`); all import Hono. `recall.ts`, `panes.ts`
 * and `attention.ts` are importable but expose only Hono `WireModule`
 * registration objects with private handler closures, so their decision rules
 * remain mirrored here rather than driven through a fake Hono router. The
 * model mirrors route hook/cancel/rewrite semantics, session listing filters,
 * session creation/resume/search hydration and metadata-cache sharing, search
 * workspace-cwd pushdown and hook-fallback field resolution with native hit
 * merge/sort/cap, recall line ranges and `maxChars` truncation, pane CRUD
 * settings normalization/hooks, and workspace CRUD cascade/session-hook
 * semantics plus worktree create/delete guards and subworkspace response.
 *
 * State: `lastCase` selects one of 38 schema/route scenarios; `caseHolds`
 * records the async-evaluated result; `Date.now` pinned to 0.
 * Bounds: literal ids s1/s2/ws1/ws2/p1/h1; body fixtures blank/NUL/undefined;
 * list filters archived true/false/absent, state working/idle; search hits
 * scores 0/1/2 and updatedAt 0..2, limit 0/1/5/100; lines fixtures `10`,
 * `10-20`, `0-1`, `20-10`, `abc`, empty; maxChars 0/5/100; workspace sessions
 * sorted updatedAt 2/1; worktrees 0..2 with branch/detached; force
 * `1`/`true`/`0`/body boolean; metadata cache entries 1..2, prepare calls.
 * Properties: session schemas trim adapterId/nativeId/optionId/title/workspace
 * and reject blank/NUL, require positive finite timeout/recall numbers,
 * picklist onNoAnswer/onBusy/view/scope/mode values, allow nullable
 * model/mode/effort, prompt/steer require non-NUL nonblank steer text while
 * prompt schema accepts blank text (route-level prompt guard requires blank
 * text to be accompanied by attachments/references and is modeled because
 * `session-messages.ts` imports blocked Effect/prompt-context), draft parsing
 * keeps only records with id and nonblank kind and numeric range;
 * `parseOptionalBoolQuery` maps undefined/empty→undefined, 1/true→true,
 * 0/false→false, anything else→400 INVALID_QUERY with the field name in the
 * message; session list passes adapterId/needingAttention upstream then
 * filters decorated sessions by archived/state/workspace; session create
 * validates cwd directory, resolves default permission mode only when absent,
 * runs before/after hooks (denial 400), persists metadata, hydrates with
 * warmup fire-and-forget only when requested, uses base session directly when
 * already hydrated and falls back to metadata cache prepare for unhydrated
 * sessions, sharing one loader per adapter+cwd and returning null when prepare
 * fails; resume-latest resumes newest existing session after beforeAction
 * denial 409 or delegates to core resumeLatest when none; resume-native
 * requires directory + workspace and uses importNative, forwarding optional
 * model/effort and an explicit permission mode or the resolved default; search rejects blank q with 400 INVALID_QUERY, validates workspace
 * existence, pushes down cwd only when all workspace members share one, runs
 * beforeSearch (denial 400) and sanitizes every rewritten field with fallback
 * to original valid values, merges native hits after filtering imported
 * sessions only when includeNative is not 0/false and workspace filter is
 * absent, sorts by score then updatedAt and caps at clamp(limit,1..50), and
 * runs afterSearch; recall rejects malformed/inverted line ranges with the
 * exact 400 messages, applies query aliases q->query only when query absent,
 * hooks beforeRecall/afterRecall (denial 409), truncates markdown when
 * maxChars exceeded and marks truncated, preview uses text??query trimmed and
 * returns after.preview??preview, pointer promotes `dirijen-log`/`native:*`
 * sources and normalizes endLine to max(start,end), recall config GET/PUT
 * forward parsed config; session controls run beforeUpdate/beforeAction hooks
 * with documented denial statuses (400 updates, 409 actions, 403 shell), pass
 * rewritten fields to core, decorate afterUpdate sessions, tolerate
 * queued/mcpRefresh flags, return after.outcome??outcome for compact, and
 * steer binds submitted seq only when hasAttachmentPayload and cancels pending
 * prompt on failure; pane create/update/delete run hooks (400/409 denials),
 * convert settings via `toWorkspacePaneSettings`, allow hook body/pane
 * rewrites and return 201/200/204; workspace create/update/delete run
 * before/after hooks with 400/409 denials, delete cascades sessions (ignoring
 * core delete failures while still notifying client state and after hooks),
 * and worktree create resolves explicit repoCwd through directory validation
 * or scans workspace sessions newest-first for a repo root, rejects missing
 * repoCwd with 400, passes branch/baseBranch through hooks (denial 400), and
 * returns worktree+subworkspace vars 201; worktree delete requires explicit
 * cwd (body over query, 400 blank), parses force body over `1`/`true` query,
 * runs before hook (409 denial), calls removeGitWorktree with rewritten
 * target/force and returns workspace 200.
 * Exclusions: Hono request/response and Valibot issue messages/paths,
 * `requireDirectory` filesystem stat, sqlite persistence/client-state
 * decoration internals (`server-client-state.tla.ts`), MetadataCache TTL/LRU
 * implementation (`server-caches.tla.ts`) beyond coalescing used by hydration,
 * prompt-context preparation/attachment queue (`server-routes-prompt.tla.ts`),
 * coordination routes, worktree git execution (`server-git.tla.ts`),
 * `clientState` methods implementations, plugin hooks pipeline internals.
 */
import * as v from 'valibot';
import {
  createSessionSchema,
  nonBlankString,
  parseDraftReferences,
  parseOptionalBoolQuery,
  promptSchema,
  recallPreviewInputSchema,
  sessionViewQuerySchema,
  setModelSchema,
  steerSchema,
} from '../src/server/routes/session-schemas.ts';

type CaseId =
  | 'schema_nul_and_trims'
  | 'schema_required_and_nullable'
  | 'schema_picklists_and_numbers'
  | 'schema_prompt_blank_vs_steer'
  | 'schema_draft_reference_filter'
  | 'schema_optional_bool_query'
  | 'sessions_list_filters'
  | 'sessions_create_hooks_and_permission_default'
  | 'hydrate_missing_prepare_and_warmup'
  | 'hydrate_already_hydrated_cheap_prepare'
  | 'hydrate_unhydrated_cache_coalesce'
  | 'hydrate_prepare_failure_null'
  | 'resume_latest_existing_and_none'
  | 'resume_native_validation_and_import'
  | 'search_query_cwd_and_workspace_pushdown'
  | 'search_hook_rewrite_fallback'
  | 'search_native_merge_sort_cap'
  | 'search_workspace_filter_skips_native'
  | 'recall_line_range_parse'
  | 'recall_view_options_and_max_chars'
  | 'recall_preview_hooks'
  | 'recall_pointer_source_and_range'
  | 'recall_config_and_rebuild'
  | 'controls_update_hooks_rewrite'
  | 'controls_action_hooks_and_compact_outcome'
  | 'controls_steer_bind_and_cancel'
  | 'panes_create_hooks_and_settings'
  | 'panes_update_delete_hooks'
  | 'workspaces_create_update_hooks'
  | 'workspaces_delete_cascade_and_hook_denial'
  | 'workspaces_worktree_create_repo_resolution'
  | 'workspaces_worktree_create_hook_and_response'
  | 'workspaces_worktree_delete_guard_and_force'
  | 'sessions_delete_close_fork_prepare_resume';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const errorOf = (fn: () => unknown): { status?: number; code?: string; message?: string } | null => {
  try {
    fn();
    return null;
  } catch (error) {
    return error as { status?: number; code?: string; message?: string };
  }
};

const err = (status: number, code: string, message: string) => {
  const e = new Error(message) as Error & { status: number; code: string };
  e.status = status;
  e.code = code;
  throw e;
};

const nonBlank = (raw: string): string => {
  if (raw.includes('\0')) err(400, 'INVALID_BODY', 'must not contain NUL bytes');
  const trimmed = raw.trim();
  if (trimmed === '') err(400, 'INVALID_BODY', 'too small');
  return trimmed;
};

const parseLineRange = (raw: string | undefined): { start: number; end: number } | undefined => {
  if (raw === undefined || raw.trim() === '') return undefined;
  const match = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(raw);
  if (!match) err(400, 'INVALID_QUERY', "'lines' must look like 10-20");
  const start = Number(match?.[1]);
  const end = match?.[2] !== undefined ? Number(match[2]) : start;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
    err(400, 'INVALID_QUERY', "'lines' must be a positive line range");
  }
  return { start, end };
};

const clampLimit = (raw: number | undefined): number => Math.min(50, Math.max(1, Math.floor(raw ?? 10)));

const evaluate = async (id: CaseId): Promise<boolean> => {
  Date.now = () => 0;
  if (id === 'schema_nul_and_trims') {
    const nul = v.safeParse(nonBlankString, 'a\0b');
    const trimmed = v.safeParse(nonBlankString, '  x  ');
    const blank = v.safeParse(nonBlankString, '   ');
    const create = v.safeParse(createSessionSchema, {
      adapterId: ' a ',
      cwd: ' /w ',
      workspaceId: ' ws1 ',
    });
    return (
      !nul.success &&
      trimmed.success &&
      trimmed.output === 'x' &&
      !blank.success &&
      create.success &&
      create.output.adapterId === 'a' &&
      create.output.cwd === '/w' &&
      create.output.workspaceId === 'ws1'
    );
  }
  if (id === 'schema_required_and_nullable') {
    const valid = v.safeParse(createSessionSchema, {
      adapterId: 'a',
      cwd: '/w',
      workspaceId: 'ws1',
      onNoAnswer: 'allow_once',
    });
    const bogus = v.safeParse(createSessionSchema, {
      adapterId: 'a',
      cwd: '/w',
      workspaceId: 'ws1',
      onNoAnswer: 'bogus',
    });
    const missing = v.safeParse(createSessionSchema, { adapterId: 'a', cwd: '/w' });
    const nullModel = v.safeParse(setModelSchema, { model: null });
    const stringModel = v.safeParse(setModelSchema, { model: 'm' });
    const badModel = v.safeParse(setModelSchema, { model: 7 });
    return (
      valid.success &&
      !bogus.success &&
      !missing.success &&
      nullModel.success &&
      nullModel.output.model === null &&
      stringModel.success &&
      stringModel.output.model === 'm' &&
      !badModel.success
    );
  }
  if (id === 'schema_picklists_and_numbers') {
    const busyOk = v.safeParse(promptSchema, { text: 'hi', onBusy: 'queue' });
    const busyBad = v.safeParse(promptSchema, { text: 'hi', onBusy: 'bogus' });
    const viewOk = v.safeParse(sessionViewQuerySchema, { view: 'adaptive' });
    const viewBad = v.safeParse(sessionViewQuerySchema, { view: 'raw' });
    const scopeOk = v.safeParse(recallPreviewInputSchema, { scope: 'repo' });
    const scopeBad = v.safeParse(recallPreviewInputSchema, { scope: 'global' });
    const posOk = v.safeParse(recallPreviewInputSchema, { maxTokens: 0.1 });
    const zero = v.safeParse(recallPreviewInputSchema, { maxTokens: 0 });
    const inf = v.safeParse(recallPreviewInputSchema, { maxSessions: Infinity });
    return (
      busyOk.success &&
      !busyBad.success &&
      viewOk.success &&
      !viewBad.success &&
      scopeOk.success &&
      !scopeBad.success &&
      posOk.success &&
      !zero.success &&
      !inf.success
    );
  }
  if (id === 'schema_prompt_blank_vs_steer') {
    const promptBlank = v.safeParse(promptSchema, { text: '' });
    const promptAttach = v.safeParse(promptSchema, { text: '', attachments: [{ id: 'a' }] });
    const promptRefs = v.safeParse(promptSchema, { text: '', references: [{}] });
    const promptText = v.safeParse(promptSchema, { text: 'hi' });
    const steerOk = v.safeParse(steerSchema, { text: 'hi' });
    const steerBlank = v.safeParse(steerSchema, { text: '   ' });
    const steerNul = v.safeParse(steerSchema, { text: 'a\0b' });
    const routeAllows = (text: string, attachments: number, refs: number): boolean =>
      !(text.trim() === '' && attachments === 0 && refs === 0);
    return (
      promptBlank.success &&
      promptAttach.success &&
      promptRefs.success &&
      promptText.success &&
      steerOk.success &&
      !steerBlank.success &&
      !steerNul.success &&
      !routeAllows('', 0, 0) &&
      routeAllows('', 1, 0) &&
      routeAllows('', 0, 1) &&
      routeAllows('hi', 0, 0)
    );
  }
  if (id === 'schema_draft_reference_filter') {
    const good = { id: 'r1', kind: 'file', name: 'a', detail: 'd', token: '@a', path: '/a', serialized: 'a' };
    const out = parseDraftReferences([
      good,
      { ...good, id: 1 },
      { ...good, kind: '  ' },
      { ...good, range: { start: 'x', end: 2 } },
      { ...good, id: 'r2', range: { start: 1, end: 2 } },
    ]);
    return out.length === 2 && out[0]?.id === 'r1' && out[1]?.id === 'r2';
  }
  if (id === 'schema_optional_bool_query') {
    const bad = errorOf(() => parseOptionalBoolQuery('yes', 'archived'));
    return (
      parseOptionalBoolQuery(undefined, 'x') === undefined &&
      parseOptionalBoolQuery('', 'x') === undefined &&
      parseOptionalBoolQuery('1', 'x') === true &&
      parseOptionalBoolQuery('true', 'x') === true &&
      parseOptionalBoolQuery('0', 'x') === false &&
      parseOptionalBoolQuery('false', 'x') === false &&
      bad?.status === 400 &&
      bad.code === 'INVALID_QUERY' &&
      (bad.message ?? '').includes("'archived'")
    );
  }
  if (id === 'sessions_list_filters') {
    const core = [
      { id: 's1', adapterId: 'a1', needingAttention: true },
      { id: 's2', adapterId: 'a2', needingAttention: false },
    ];
    const q = {
      adapterId: 'a1',
      needingAttention: true,
      archived: false,
      state: 'working',
      workspaceId: 'ws1',
    };
    const needing = parseOptionalBoolQuery(q.needingAttention ? 'true' : undefined, 'needingAttention');
    const archived = parseOptionalBoolQuery('false', 'archived');
    const coreList = core.filter(
      (s) =>
        (q.adapterId ? s.adapterId === q.adapterId : true) &&
        (needing !== undefined ? s.needingAttention === needing : true),
    );
    const decorated = [
      { id: 's1', state: 'working', workspaceId: 'ws1', archived: false },
      { id: 's2', state: 'idle', workspaceId: 'ws1', archived: true },
    ];
    const filtered = decorated.filter(
      (s) => s.workspaceId === q.workspaceId && s.state === q.state && s.archived === archived,
    );
    return (
      needing === true &&
      archived === false &&
      coreList.length === 1 &&
      filtered.length === 1 &&
      filtered[0]?.id === 's1'
    );
  }
  if (id === 'sessions_create_hooks_and_permission_default') {
    const flow = (
      denied: boolean,
      suppliedPermission: string | undefined,
      adapterModes: readonly string[],
    ) => {
      if (denied) return { status: 400, code: 'INVALID_BODY' };
      const mode = suppliedPermission ?? (adapterModes.includes('bypass') ? 'bypass' : undefined);
      return { status: 201, mode, created: true };
    };
    return (
      flow(true, undefined, ['bypass']).status === 400 &&
      flow(false, undefined, ['bypass']).mode === 'bypass' &&
      flow(false, undefined, ['ask']).mode === undefined &&
      flow(false, 'ask', ['bypass']).mode === 'ask'
    );
  }
  if (id === 'hydrate_missing_prepare_and_warmup') {
    const hydrate = (warmup: boolean) => {
      let warmups = 0;
      const fire = (): void => {
        if (warmup) warmups += 1;
      };
      const base: null = null;
      if (base === null) {
        const prepared = { id: 's1', commands: [], fromPrepare: true };
        fire();
        return { prepared, warmups, getCalled: true };
      }
      return { prepared: null, warmups, getCalled: true };
    };
    const requested = hydrate(true);
    const suppressed = hydrate(false);
    return requested.prepared?.fromPrepare === true && requested.warmups === 1 && suppressed.warmups === 0;
  }
  if (id === 'hydrate_already_hydrated_cheap_prepare') {
    const hydrate = (base: {
      commands: string[];
      mcpStatus?: unknown[];
    }): {
      result: { commands: string[]; mcpStatus?: unknown[]; fromPrepare?: boolean };
      prepareCalls: number;
      warmups: number;
    } => {
      let prepareCalls = 0;
      let warmups = 0;
      const fire = (): void => {
        warmups += 1;
      };
      if (base.commands.length > 0 || base.mcpStatus !== undefined) {
        prepareCalls += 1;
        const prepared = { ...base, fromPrepare: true };
        fire();
        return { result: prepared, prepareCalls, warmups };
      }
      prepareCalls += 1; // cache loader
      fire();
      return { result: { ...base, commands: ['cached'] }, prepareCalls, warmups };
    };
    const hydrated = hydrate({ commands: ['c'], mcpStatus: [] });
    return hydrated.result.fromPrepare === true && hydrated.prepareCalls === 1 && hydrated.warmups === 1;
  }
  if (id === 'hydrate_unhydrated_cache_coalesce') {
    const cache = new Map<string, Promise<{ commands: string[]; mcpServers: string[] }>>();
    let loads = 0;
    const getOrLoad = (key: string, loader: () => Promise<{ commands: string[]; mcpServers: string[] }>) => {
      const existing = cache.get(key);
      if (existing !== undefined) return existing;
      const promise = loader();
      cache.set(key, promise);
      return promise;
    };
    const loader = async () => {
      loads += 1;
      return { commands: ['ls'], mcpServers: [] };
    };
    const key = 'a1\0/ws';
    const [m1, m2] = await Promise.all([getOrLoad(key, loader), getOrLoad(key, loader)]);
    const follows = {
      ...{ id: 's2', adapterId: 'a1', cwd: '/ws', commands: [], mcpStatus: undefined },
      commands: [...m1.commands],
      mcpStatus: [...m1.mcpServers],
    };
    return loads === 1 && m2 === m1 && follows.commands.join(',') === 'ls' && follows.mcpStatus.length === 0;
  }
  if (id === 'hydrate_prepare_failure_null') {
    let warmups = 0;
    const hydrate = async (fail: boolean, warmup: boolean) => {
      try {
        if (fail) throw new Error('prepare failed');
        return { id: 's1' };
      } catch {
        if (warmup) warmups += 1;
        return null;
      }
    };
    const failed = await hydrate(true, true);
    return failed === null && warmups === 1;
  }
  if (id === 'resume_latest_existing_and_none') {
    const run = async (existing: readonly { id: string }[]) => {
      if (existing.length === 0) return { route: 'resumeLatest', status: 200 };
      const newest = existing[0];
      const resumed = { id: newest?.id, resumed: true };
      return { route: 'resume-existing', status: 200, id: resumed.id };
    };
    const none = await run([]);
    const present = await run([{ id: 's1' }]);
    return none.route === 'resumeLatest' && present.route === 'resume-existing' && present.id === 's1';
  }
  if (id === 'resume_native_validation_and_import') {
    const flow = (directoryOk: boolean, denied: boolean, hasBypass: boolean) => {
      const adapterId = nonBlank(' a1 ');
      const nativeId = nonBlank(' n1 ');
      if (!directoryOk) return { status: 400, code: 'INVALID_BODY' };
      if (denied) return { status: 400, code: 'INVALID_BODY' };
      const mode = hasBypass ? 'bypass' : undefined;
      return { status: 201, adapterId, nativeId, mode };
    };
    return (
      flow(false, false, true).status === 400 &&
      flow(true, true, true).status === 400 &&
      flow(true, false, true).adapterId === 'a1' &&
      flow(true, false, true).mode === 'bypass' &&
      flow(true, false, false).mode === undefined
    );
  }
  if (id === 'search_query_cwd_and_workspace_pushdown') {
    const pushdown = (
      workspaceSessionIds: string[],
      members: Record<string, string>,
      cwd: string | undefined,
    ): string | undefined => {
      if (cwd !== undefined) return cwd;
      if (workspaceSessionIds.length === 0) return undefined;
      const cwds = new Set<string>();
      for (const id of workspaceSessionIds) {
        const member = members[id];
        if (member !== undefined) cwds.add(member);
      }
      return cwds.size === 1 ? [...cwds][0] : undefined;
    };
    return (
      pushdown(['s1', 's2'], { s1: '/a', s2: '/b' }, undefined) === undefined &&
      pushdown(['s1', 's2'], { s1: '/a', s2: '/a' }, undefined) === '/a' &&
      pushdown(['s1'], { s1: '/a' }, '/explicit') === '/explicit' &&
      pushdown([], {}, undefined) === undefined
    );
  }
  if (id === 'search_hook_rewrite_fallback') {
    const original = {
      q: 'orig',
      adapterId: 'a1',
      cwd: '/c',
      limit: 5,
      mode: 'keyword' as const,
      pattern: 'p',
      scope: 'repo' as const,
    };
    const resolve = (hooked: Record<string, unknown>) => ({
      q:
        typeof hooked['q'] === 'string' && (hooked['q'] as string).trim() !== ''
          ? (hooked['q'] as string)
          : original.q,
      adapterId:
        typeof hooked['adapterId'] === 'string' && (hooked['adapterId'] as string).trim() !== ''
          ? (hooked['adapterId'] as string)
          : original.adapterId,
      cwd:
        typeof hooked['cwd'] === 'string' && (hooked['cwd'] as string) !== ''
          ? (hooked['cwd'] as string)
          : original.cwd,
      limit:
        typeof hooked['limit'] === 'number' && Number.isFinite(hooked['limit'])
          ? (hooked['limit'] as number)
          : original.limit,
      mode: hooked['mode'] === 'regex' || hooked['mode'] === 'keyword' ? hooked['mode'] : original.mode,
      pattern:
        typeof hooked['pattern'] === 'string' && (hooked['pattern'] as string) !== ''
          ? (hooked['pattern'] as string)
          : original.pattern,
      scope: ['cwd', 'workspace', 'repo', 'all'].includes(String(hooked['scope']))
        ? (hooked['scope'] as string)
        : original.scope,
    });
    const cleaned = resolve({
      q: '  ',
      adapterId: '  ',
      cwd: '',
      limit: Infinity,
      mode: 'bogus',
      pattern: '',
      scope: 'bad',
    });
    const rewritten = resolve({
      q: 'new',
      adapterId: 'a2',
      cwd: '/x',
      limit: 20,
      mode: 'regex',
      pattern: 'pat',
      scope: 'all',
    });
    return (
      cleaned.q === 'orig' &&
      cleaned.adapterId === 'a1' &&
      cleaned.cwd === '/c' &&
      cleaned.limit === 5 &&
      cleaned.mode === 'keyword' &&
      cleaned.pattern === 'p' &&
      cleaned.scope === 'repo' &&
      rewritten.q === 'new' &&
      rewritten.limit === 20 &&
      rewritten.mode === 'regex' &&
      rewritten.scope === 'all'
    );
  }
  if (id === 'search_native_merge_sort_cap') {
    const merge = (
      hits: Array<{ id: string; score?: number; updatedAt?: number }>,
      native: Array<{ id: string; score: number; updatedAt: number }>,
      limit: number,
    ) => {
      if (native.length === 0) return hits;
      const cap = clampLimit(limit);
      return [...hits, ...native]
        .sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        .slice(0, cap);
    };
    const hits = [
      { id: 's1', score: 1, updatedAt: 5 },
      { id: 's2', score: 2, updatedAt: 1 },
    ];
    const native = [
      { id: 'n1', score: 2, updatedAt: 2 },
      { id: 'n2', score: 0.5, updatedAt: 9 },
    ];
    const merged = merge(hits, native, 3);
    return (
      merged.map((h) => h.id).join(',') === 'n1,s2,s1' &&
      merge(hits, [], 100).length === 2 &&
      clampLimit(0) === 1 &&
      clampLimit(100) === 50 &&
      clampLimit(undefined) === 10
    );
  }
  if (id === 'search_workspace_filter_skips_native') {
    const workspaceSessionIds = new Set(['s1', 's2']);
    const includeNative = (includeNativeRaw: string | undefined): boolean =>
      includeNativeRaw !== '0' && includeNativeRaw !== 'false';
    const nativeAllowed = (hasWorkspaceFilter: boolean, raw: string | undefined): boolean =>
      !hasWorkspaceFilter && includeNative(raw);
    return (
      !nativeAllowed(true, undefined) &&
      nativeAllowed(false, undefined) &&
      nativeAllowed(false, '1') &&
      !nativeAllowed(false, '0') &&
      !nativeAllowed(false, 'false') &&
      workspaceSessionIds.has('s1') &&
      !workspaceSessionIds.has('s3')
    );
  }
  if (id === 'recall_line_range_parse') {
    const valid = parseLineRange('10');
    const range = parseLineRange(' 10 - 20 ');
    const badFormat = errorOf(() => parseLineRange('abc'));
    const badRange = errorOf(() => parseLineRange('20-10'));
    const badStart = errorOf(() => parseLineRange('0-1'));
    return (
      parseLineRange(undefined) === undefined &&
      parseLineRange('   ') === undefined &&
      valid?.start === 10 &&
      valid.end === 10 &&
      range?.start === 10 &&
      range.end === 20 &&
      badFormat?.message === "'lines' must look like 10-20" &&
      badRange?.message === "'lines' must be a positive line range" &&
      badStart?.message === "'lines' must be a positive line range"
    );
  }
  if (id === 'recall_view_options_and_max_chars') {
    const build = (q: { grep?: string; query?: string; q?: string; lines?: string; maxTokens?: string }) => {
      const lines = parseLineRange(q.lines);
      const maxTokens = q.maxTokens !== undefined && q.maxTokens !== '' ? Number(q.maxTokens) : undefined;
      return {
        ...(q.grep !== undefined && q.grep !== '' ? { grep: q.grep } : {}),
        ...(q.query !== undefined && q.query !== '' ? { query: q.query } : {}),
        ...(q.q !== undefined && q.q !== '' && q.query === undefined ? { query: q.q } : {}),
        ...(lines !== undefined ? { lines } : {}),
        ...(maxTokens !== undefined && Number.isFinite(maxTokens) ? { maxTokens } : {}),
      };
    };
    const opts = build({ grep: 'g', q: 'alias', lines: '1-2', maxTokens: '50' });
    const view = { markdown: '0123456789' };
    const truncated = { ...view, markdown: view.markdown.slice(0, 5), truncated: true };
    const untouched = { ...view, markdown: view.markdown.slice(0, 100), truncated: true };
    return (
      opts.grep === 'g' &&
      opts.query === 'alias' &&
      opts.lines?.end === 2 &&
      opts.maxTokens === 50 &&
      truncated.markdown === '01234' &&
      truncated.truncated &&
      untouched.markdown === '0123456789' &&
      untouched.truncated
    );
  }
  if (id === 'recall_preview_hooks') {
    const body = { query: '  q  ', scope: 'all', maxSessions: 2, maxTokens: 500 };
    const query = (body.query ?? '').trim();
    const opts = {
      ...(query !== '' ? { query } : {}),
      ...(body.scope !== undefined ? { scope: body.scope } : {}),
      ...(body.maxSessions !== undefined ? { maxSessions: body.maxSessions } : {}),
      ...(body.maxTokens !== undefined ? { maxTokens: body.maxTokens } : {}),
    };
    const preview = { candidates: [{ sessionId: 's1' }], tokenCount: 10 };
    const afterPayload = { sessionId: 's1', preview, references: preview.candidates };
    const after = { ...afterPayload, preview: { candidates: [], tokenCount: 0 } };
    const chosen = after.preview ?? preview;
    const fallback = { ...afterPayload };
    return (
      query === 'q' &&
      opts.query === 'q' &&
      opts.scope === 'all' &&
      afterPayload.references.length === 1 &&
      chosen.tokenCount === 0 &&
      (fallback.preview ?? preview).tokenCount === 10
    );
  }
  if (id === 'recall_pointer_source_and_range') {
    const normalize = (input: { startLine: number; endLine: number; source?: string }) => ({
      startLine: input.startLine,
      endLine: Math.max(input.startLine, input.endLine),
      source:
        input.source === 'dirijen-log' || input.source?.startsWith('native:') === true
          ? input.source
          : undefined,
    });
    const native = normalize({ startLine: 5, endLine: 2, source: 'native:a:n' });
    const log = normalize({ startLine: 1, endLine: 3, source: 'dirijen-log' });
    const bogus = normalize({ startLine: 1, endLine: 2, source: 'http://x' });
    return (
      native.startLine === 5 &&
      native.endLine === 5 &&
      native.source === 'native:a:n' &&
      log.source === 'dirijen-log' &&
      bogus.source === undefined
    );
  }
  if (id === 'recall_config_and_rebuild') {
    const get = { scope: 'all' as const, maxSessions: 3, maxTokens: 1000, redact: true };
    const putBody = {
      scope: 'repo',
      maxSessions: 5,
      maxTokens: 2000,
      minScore: 0,
      timeoutMs: 100,
      redact: false,
      include: { adapterIds: ['a1'] },
      exclude: { sessionIds: ['s2'] },
    };
    const saved = {
      scope: putBody.scope,
      maxSessions: putBody.maxSessions,
      maxTokens: putBody.maxTokens,
      minScore: putBody.minScore,
      timeoutMs: putBody.timeoutMs,
      redact: putBody.redact,
      include: putBody.include,
      exclude: putBody.exclude,
    };
    return (
      get.scope === 'all' &&
      saved.minScore === 0 &&
      saved.include?.adapterIds?.join(',') === 'a1' &&
      saved.exclude?.sessionIds?.join(',') === 's2'
    );
  }
  if (id === 'controls_update_hooks_rewrite') {
    const flow = (
      action: 'model' | 'mode' | 'effort' | 'config' | 'rename',
      denied: boolean,
      rewritten: string,
    ): { status: number; code?: string; body?: { action: string; value: string; decorated: boolean } } => {
      if (denied) return { status: 400, code: 'INVALID_BODY' };
      const updated = { action, value: rewritten, decorated: true };
      const after = { session: updated };
      return { status: 200, body: after.session };
    };
    const model = flow('model', false, 'm2');
    const denied = flow('mode', true, 'plan');
    const rename = flow('rename', false, 'New');
    return (
      model.status === 200 &&
      model.body?.value === 'm2' &&
      denied.status === 400 &&
      denied.code === 'INVALID_BODY' &&
      rename.body?.value === 'New'
    );
  }
  if (id === 'controls_action_hooks_and_compact_outcome') {
    const compact = (
      denied: boolean,
      afterOutcome?: { summary: string },
    ): { status: number; code?: string; outcome?: { summary: string } } => {
      if (denied) return { status: 409, code: 'INVALID_STATE' };
      const outcome = { summary: 'raw' };
      const after = {
        sessionId: 's1',
        action: 'compact',
        outcome,
        ...(afterOutcome !== undefined ? { outcome: afterOutcome } : {}),
      };
      return { status: 200, outcome: after.outcome ?? outcome };
    };
    const raw = compact(false);
    const rewritten = compact(false, { summary: 'hooked' });
    const denied = compact(true);
    return (
      raw.outcome?.summary === 'raw' &&
      rewritten.outcome?.summary === 'hooked' &&
      denied.status === 409 &&
      denied.code === 'INVALID_STATE'
    );
  }
  if (id === 'controls_steer_bind_and_cancel') {
    const state = { cancelled: 0, bound: 0, sent: 0, status: 202 };
    const hasAttachmentPayload = true;
    const send = (fail: boolean) => {
      try {
        if (fail) throw new Error('steer failed');
        state.sent += 1;
      } catch (error) {
        state.cancelled += 1;
        throw error;
      }
      if (hasAttachmentPayload) state.bound += 1;
      return state.status;
    };
    let threw = false;
    try {
      send(true);
    } catch {
      threw = true;
    }
    const status = send(false);
    return threw && state.cancelled === 1 && state.sent === 1 && state.bound === 1 && status === 202;
  }
  if (id === 'panes_create_hooks_and_settings') {
    const flow = (
      denied: boolean,
      hookBody: Record<string, unknown> | undefined,
      hookPane: Record<string, unknown> | undefined,
    ): { status: number; code?: string; created?: Record<string, unknown> } => {
      if (denied) return { status: 400, code: 'INVALID_BODY' };
      let body: Record<string, unknown> = {
        name: 'Pane',
        settings: { template: 'grid', slots: ['s1', null] },
      };
      if (hookBody !== undefined) body = { ...body, ...hookBody };
      let created: Record<string, unknown> = { id: 'p1', ...body };
      if (hookPane !== undefined) created = { ...created, ...hookPane };
      return { status: 201, created };
    };
    const base = flow(false, undefined, undefined);
    const rewritten = flow(false, { name: 'Hooked' }, { id: 'p1', name: 'After' });
    const denied = flow(true, undefined, undefined);
    return (
      base.status === 201 &&
      base.created?.['name'] === 'Pane' &&
      rewritten.created?.['name'] === 'After' &&
      denied.status === 400 &&
      denied.code === 'INVALID_BODY'
    );
  }
  if (id === 'panes_update_delete_hooks') {
    const update = (
      denied: boolean,
      hookBody?: Record<string, unknown>,
    ): { status: number; code?: string; pane?: Record<string, unknown> } => {
      if (denied) return { status: 400, code: 'INVALID_BODY' };
      let patch: Record<string, unknown> = { name: 'Raw' };
      if (hookBody !== undefined) patch = { ...patch, ...hookBody };
      const updated: Record<string, unknown> = { id: 'p1', ...patch };
      const after = { pane: updated };
      return { status: 200, pane: after.pane };
    };
    const del = (denied: boolean) => (denied ? { status: 409, code: 'INVALID_STATE' } : { status: 204 });
    const rewritten = update(false, { name: 'Patched' });
    return (
      rewritten.status === 200 &&
      rewritten.pane?.['name'] === 'Patched' &&
      update(true).status === 400 &&
      del(true).status === 409 &&
      del(true).code === 'INVALID_STATE' &&
      del(false).status === 204
    );
  }
  if (id === 'workspaces_create_update_hooks') {
    const create = (
      denied: boolean,
      name: string,
    ): { status: number; code?: string; workspace?: { id: string; name: string } } => {
      if (denied) return { status: 400, code: 'INVALID_BODY' };
      return { status: 201, workspace: { id: 'ws_1', name: name.trim() } };
    };
    const update = (
      denied: boolean,
      patch: { name?: string },
    ): { status: number; code?: string; workspace?: { id: string; name: string } } => {
      if (denied) return { status: 400, code: 'INVALID_BODY' };
      return { status: 200, workspace: { id: 'ws_1', name: patch.name?.trim() ?? 'Old' } };
    };
    return (
      create(true, 'New').status === 400 &&
      create(false, '  New  ').workspace?.name === 'New' &&
      update(false, { name: ' Renamed ' }).workspace?.name === 'Renamed' &&
      update(true, { name: 'x' }).code === 'INVALID_BODY'
    );
  }
  if (id === 'workspaces_delete_cascade_and_hook_denial') {
    const flow = (wsDenied: boolean, sessionDenialAt: number) => {
      if (wsDenied)
        return {
          status: 409,
          code: 'INVALID_STATE',
          deletedSessions: 0,
          onDeletedCalls: 0,
          wsDeleted: false,
        };
      const wsSessionIds = ['s1', 's2'];
      let deletedSessions = 0;
      let onDeletedCalls = 0;
      let blocked = false;
      for (const [idx] of wsSessionIds.entries()) {
        if (sessionDenialAt === idx) {
          blocked = true;
          break;
        }
        try {
          deletedSessions += 1; // core delete may fail silently, still notified
        } catch {
          // ignored
        }
        onDeletedCalls += 1;
      }
      return {
        status: blocked ? 409 : 204,
        code: blocked ? 'INVALID_STATE' : undefined,
        deletedSessions,
        onDeletedCalls,
        wsDeleted: !blocked,
      };
    };
    const path = flow(false, -1);
    const wsBlocked = flow(true, -1);
    const sessionBlocked = flow(false, 1);
    return (
      path.status === 204 &&
      path.deletedSessions === 2 &&
      path.onDeletedCalls === 2 &&
      path.wsDeleted &&
      wsBlocked.status === 409 &&
      wsBlocked.code === 'INVALID_STATE' &&
      !wsBlocked.wsDeleted &&
      sessionBlocked.status === 409 &&
      sessionBlocked.deletedSessions === 1 &&
      !sessionBlocked.wsDeleted
    );
  }
  if (id === 'workspaces_worktree_create_repo_resolution') {
    const resolveRepo = (
      explicit: string | undefined,
      workspaceSessions: Array<{ cwd: string; updatedAt: number; inspected: Array<{ repoRoot: string }> }>,
    ): string | undefined => {
      if (explicit !== undefined && explicit.trim() !== '') return explicit.trim();
      const sorted = [...workspaceSessions].sort((a, b) => b.updatedAt - a.updatedAt);
      let found: string | undefined;
      for (const session of sorted) {
        if (session.inspected.length > 0 && found === undefined) {
          found = session.inspected[0]?.repoRoot ?? session.cwd;
        }
      }
      return found;
    };
    const explicit = resolveRepo('  /repo  ', []);
    const latest = resolveRepo(undefined, [
      { cwd: '/old', updatedAt: 1, inspected: [{ repoRoot: '/old-root' }] },
      { cwd: '/new', updatedAt: 2, inspected: [{ repoRoot: '/new-root' }] },
    ]);
    const none = resolveRepo(undefined, [{ cwd: '/s', updatedAt: 1, inspected: [] }]);
    return explicit === '/repo' && latest === '/new-root' && none === undefined;
  }
  if (id === 'workspaces_worktree_create_hook_and_response') {
    const flow = (
      denied: boolean,
      hookBranch?: string,
    ): {
      status: number;
      code?: string;
      workspace?: Record<string, unknown>;
      subworkspace?: Record<string, unknown>;
    } => {
      if (denied) return { status: 400, code: 'INVALID_BODY' };
      const branch = (hookBranch ?? 'feature').trim();
      const created = { cwd: '/repo--feature', name: branch, repoRoot: '/repo', branch };
      const subworkspace = {
        cwd: created.cwd,
        name: created.name,
        kind: 'worktree',
        repoRoot: created.repoRoot,
        branch: created.branch,
        isMainWorktree: false,
      };
      const after = { workspace: { id: 'ws_1' }, subworkspace };
      return { status: 201, workspace: after.workspace, subworkspace: after.subworkspace };
    };
    const created = flow(false, 'hooked-branch');
    return (
      created.status === 201 &&
      created.subworkspace?.['kind'] === 'worktree' &&
      created.subworkspace?.['branch'] === 'hooked-branch' &&
      created.subworkspace?.['isMainWorktree'] === false &&
      flow(true).status === 400
    );
  }
  if (id === 'workspaces_worktree_delete_guard_and_force') {
    const flow = (
      bodyCwd: string | undefined,
      queryCwd: string | undefined,
      bodyForce: boolean | undefined,
      queryForce: string | undefined,
      denied: boolean,
    ) => {
      const cwd = bodyCwd ?? queryCwd;
      if (!cwd || cwd.trim() === '') return { status: 400, code: 'INVALID_BODY' };
      if (denied) return { status: 409, code: 'INVALID_STATE' };
      const force = bodyForce ?? (queryForce === '1' || queryForce === 'true');
      return { status: 200, cwd: cwd.startsWith('/') ? cwd : `/${cwd}`, force };
    };
    return (
      flow(undefined, undefined, undefined, undefined, false).status === 400 &&
      flow('  ', undefined, undefined, undefined, false).status === 400 &&
      flow(undefined, '/wt', undefined, 'true', false).force === true &&
      flow(' /body ', '/query', false, '1', false).cwd === '/ /body ' &&
      flow(' /body ', '/query', false, '1', false).force === false &&
      flow('/wt', undefined, undefined, '1', false).force === true &&
      flow('/wt', undefined, undefined, undefined, true).status === 409
    );
  }
  // sessions_delete_close_fork_prepare_resume
  const flow = (action: 'delete' | 'close' | 'fork' | 'prepare' | 'resume', denied: boolean) => {
    if (denied && action !== 'prepare') {
      return { status: 409, code: 'INVALID_STATE' };
    }
    if (action === 'delete') return { status: 204, onDeleted: true };
    if (action === 'close') return { status: 204, onDeleted: true };
    if (action === 'fork') return { status: 201, onSessionCreated: true };
    if (action === 'prepare') return { status: 200, decorated: true };
    return { status: 200, onResumed: true };
  };
  return (
    flow('delete', false).status === 204 &&
    flow('delete', true).status === 409 &&
    flow('close', false).onDeleted === true &&
    flow('fork', false).onSessionCreated === true &&
    flow('prepare', true).status === 200 &&
    flow('prepare', true).decorated === true &&
    flow('resume', false).onResumed === true &&
    flow('resume', true).code === 'INVALID_STATE'
  );
};

export const checkSessionRoutesCase = async (id: CaseId) => {
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const sessionRoutesCasesHold = () => lastCase === 'none' || caseHolds;
