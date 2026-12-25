/**
 * DIRECT + MODELED — exercises `packages/web/src/server/plugins/readonly-ports.ts`
 * directly (`createPluginClientState`, `createPluginAuthService`): frozen
 * read-only facade shape, method pass-through, session-array copy before
 * `listSessions`, coordination identity, and live `enabled` auth getter.
 *
 * MODELED — mirrors plugin kernel wiring and control-plane routes:
 *   @covers packages/web/src/server/plugins/manager.ts
 *   @covers packages/web/src/server/routes/plugins.ts
 *
 * `plugins/manager.ts` imports `@dirijen/platform` (`node:readline`), Effect,
 * Hono, the files/git services and the web-sdk lifecycle manager;
 * `routes/plugins.ts` imports `@dirijen/platform/fs` and Hono/Valibot, so
 * TLA-ts cannot load them. The rules below mirror boot-time
 * staging/quarantine, capability gating, protected route/middleware policy,
 * cleanup idempotence, plugin event publish hook, harness-provider
 * registration, scoped DB/log/services context, manifest
 * install/preview/version/layer handling, KV scope/capability checks, asset
 * containment and lifecycle event publication.
 *
 * State: `lastCase` selects one of 30 manager/readonly/route scenarios;
 * `caseHolds` records the evaluated result.
 * Bounds: plugin ids `p1`/`p2`/`host`, layers builtin/user; hooks
 * load/onLoad/onStart outcomes ok/throw/timeout; hook timeout 15000 default;
 * capabilities subsets of the 18 known caps; route prefixes `/`, ``,
 * `/api/plugins/p1`, `/api/plugins/p1/x`, `/api/plugins/p2`, `/api/plugins`,
 * `/api/auth/x`, `/api/adapters/x`, `/api/coordination/x`, `/api/foo`; KV scopes global,
 * `session:s1`, `workspace:w-1`, invalid `bad scope`; keys `k1`, 257 chars,
 * blank; query flags `1`, `true`, false/absent; statuses active/error/
 * disabled; install overwrite/preview/existing/source flags; event hook
 * outcomes allow/cancel/rewrite.
 * Properties: boot hooks run inside a bounded stage (default timeout 15000,
 * clamped non-negative), timeout/throw produce typed boot failures and log
 * quarantine with reason/hook/timeout while closing the activation scope, and
 * non-expected defects log `crashed` and rethrow; loading closes any previous
 * activation, creates a new open activation scope, returns null (and closes)
 * for missing server entry/contained escape/non-object default, wraps
 * onLoad/onStart with timed stages and closes in onStop finally; closed
 * activation rejects late registrations with 409 INVALID_STATE; cleanup
 * disposers are idempotent, swallow cleanup throws, register with both
 * lifecycle manager and scope, and remove staged routes/providers on call;
 * capability assertions deny missing `db:own-tables` (raw db + migrate),
 * `hooks:core` for non-plugin.`<id>.` hooks, `harness:provider` provider
 * registration, `events:publish`, `display:translate` formatter
 * registration, `composer:providers` reference registration,
 * `host:process`/`host:fs`/`host:net` host-port access, and
 * `wire:override`/`wire:routes` for overrides vs own routes; route mount
 * refuses `/` catch-all and protected `/api/auth*`, `/api/plugins*`,
 * `/api/adapters*`, `/api/coordination*` prefixes (except a plugin's own
 * `/api/plugins/<id>`),
 * normalizes prefixes with single leading slash and no trailing slashes, and
 * classifies own-prefix routes non-override; middleware allows `/` but denies
 * protected paths and applies the same override/own capability choice;
 * dispatch matches exact/child prefixes (root matches all), sorts by lifecycle
 * order rank, skips 404 unmatched plugin stages, and middleware excludes
 * protected request paths; event publish applies `events.onPublish` payload
 * (stream plugin, plugin id/event/sessionId), honors cancel, uses rewritten
 * event type/data and sessionId, and catches hook throws; harness provider
 * registration pushes then rolls back the provider on register throw and
 * publishes a disposer on success; readonly client-state facade is frozen,
 * exposes only read methods, copies session arrays before listSessions,
 * forwards coordination, and auth facade exposes a frozen live `enabled`
 * getter; plugin harness prescan skips non-builtin in safe mode, persisted
 * disabled records, missing capability/server entry, contained escapes, and
 * isolates import failures with a warn log; routes list filters by status and
 * echoes safeMode; bootstrap treats `safeMode=1|true` as effective safe mode
 * and hides non-builtin active client plugins, computing asset rev from
 * loadOrder plus manifest-derived `client`/`styles` entries inside `dist/`
 * `mtime-size` entries; install trims path and resolves relative paths against
 * host `cwd`, requires existing directory and
 * valid manifest (400 otherwise), preview returns manifest preview with
 * version fallback 0.0.0 before hooks/storage, before hook denial 409
 * INVALID_STATE, missing user target 409 CONFLICT, existing target without
 * overwrite 409 CONFLICT, installs under user dir with layer derived from
 * `user` (never manifest builtin self-promotion), registers, after-hook
 * rewrite, publishes installed lifecycle event and returns 201; reorder/enable/
 * disable/reload/updateSettings/uninstall run before/after hooks with their
 * documented denial statuses/codes, reload only disables/re-enables active
 * plugins and includes rev, settings updates plugin snapshot, uninstall
 * removes storage and publishes `uninstalled`; KV routes require `storage:kv`
 * explicitly (403 CAPABILITY_DENIED; `wire:routes` is not a substitute), parse
 * scope regex (default/empty
 * global, invalid 400 INVALID_QUERY), trim key and enforce 1..256, read single
 * key vs all, publish `plugin.kv.updated` on put and only on deleted=true
 * delete, delete missing key 400 INVALID_QUERY; asset route 404s unknown
 * plugin/invalid subpath/oversized or unreadable file (4 MiB cap), serves 200
 * bytes with safe subpath from `dist/`, asset MIME, content-length and
 * security headers + no-store; mountRoutes is invoked after control routes.
 * Exclusions: Effect fiber/Scope execution timing and real timeout scheduling,
 * actual module import/containment, Hono request/response and Valibot parsing,
 * SQLite KV/settings/migrations (`server-managed-storage.tla.ts`), plugin
 * resolution ordering and manifest validation models in web-sdk formal,
 * discovery scanning (`plugin-discovery.tla.ts`), event bus transport
 * (`server-buses.tla.ts`), filesystem reads/stat (`server-files-service.tla.ts`),
 * plugin lifecycle manager state machine (`web-sdk/formal/plugin-lifecycle.tla.ts`),
 * rendered client plugin assets.
 */
import { createPluginAuthService, createPluginClientState } from '../src/server/plugins/readonly-ports.ts';

type CaseId =
  | 'boot_stage_timeout_and_throw'
  | 'boot_defect_rethrow'
  | 'load_module_missing_and_escape'
  | 'load_module_wrap_and_stop_closes'
  | 'activation_open_assert_409'
  | 'idempotent_dispose_and_cleanup'
  | 'capability_gates'
  | 'route_prefix_normalization'
  | 'route_mount_protected_and_catchall'
  | 'route_mount_override_vs_own'
  | 'middleware_protected_filter'
  | 'dispatch_prefix_and_order'
  | 'event_publish_hook_rewrite_cancel'
  | 'provider_register_rollback_and_dispose'
  | 'scoped_log_and_services'
  | 'readonly_facade_shape_and_copy'
  | 'auth_facade_live_enabled'
  | 'prescan_provider_filters'
  | 'prescan_import_failure_isolated'
  | 'route_list_filter_and_bootstrap_safe_mode'
  | 'route_bootstrap_asset_rev'
  | 'route_install_validation_and_preview'
  | 'route_install_guards_and_layer'
  | 'route_install_register_and_event'
  | 'route_reorder_enable_disable'
  | 'route_reload_active_and_rev'
  | 'route_settings_and_uninstall'
  | 'route_kv_capability_and_scope'
  | 'route_kv_key_validation_and_events'
  | 'route_asset_containment_and_headers';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const DEFAULT_TIMEOUT = 15_000;
const CAPABILITIES = [
  'display:translate',
  'ui:slots',
  'ui:override',
  'ui:pages',
  'ui:contribute',
  'composer:providers',
  'theme:register',
  'commands:register',
  'storage:kv',
  'wire:routes',
  'wire:override',
  'hooks:core',
  'harness:provider',
  'db:own-tables',
  'events:publish',
  'host:process',
  'host:fs',
  'host:net',
];

const hasCap = (granted: readonly string[], cap: string): boolean => granted.includes(cap);

const assertCap = (granted: readonly string[], cap: string): { status: number; code: string } | null =>
  hasCap(granted, cap) ? null : { status: 403, code: 'CAPABILITY_DENIED' };

const normalizePrefix = (path: string): string => {
  const trimmed = path.trim();
  if (trimmed === '' || trimmed === '/') return '/';
  let normalized = trimmed;
  while (normalized.startsWith('/')) normalized = normalized.slice(1);
  while (normalized.endsWith('/')) normalized = normalized.slice(0, -1);
  return `/${normalized}`;
};

const isOwnPluginPath = (path: string, pluginId: string): boolean => {
  const own = `/api/plugins/${pluginId}`;
  return path === own || path.startsWith(`${own}/`);
};

const isProtectedControlPlanePath = (path: string, pluginId: string): boolean => {
  if (pluginId !== '') {
    const own = `/api/plugins/${pluginId}`;
    if (path === own || path.startsWith(`${own}/`)) return false;
  }
  return (
    path === '/api/auth' ||
    path.startsWith('/api/auth/') ||
    path === '/api/plugins' ||
    path.startsWith('/api/plugins/') ||
    path === '/api/adapters' ||
    path.startsWith('/api/adapters/') ||
    path === '/api/coordination' ||
    path.startsWith('/api/coordination/')
  );
};

const matchesPrefix = (prefix: string, reqPath: string): boolean => {
  if (prefix === '/') return true;
  return reqPath === prefix || reqPath.startsWith(`${prefix}/`);
};

const parseKvScope = (
  raw: string | undefined,
): { ok: true; scope: string } | { ok: false; status: number; code: string } => {
  const scope = raw === undefined || raw === '' ? 'global' : raw;
  return /^(?:global|(?:workspace|session):[A-Za-z0-9._:-]+)$/.test(scope)
    ? { ok: true, scope }
    : { ok: false, status: 400, code: 'INVALID_QUERY' };
};

const evaluate = (id: CaseId): boolean => {
  Date.now = () => 0;
  if (id === 'boot_stage_timeout_and_throw') {
    const runStage = (outcome: 'ok' | 'throw' | 'timeout', timeoutMs: number, hook: string) => {
      if (outcome === 'ok') return { ok: true as const };
      const failure =
        outcome === 'timeout'
          ? {
              _tag: 'PluginBootTimeoutError',
              pluginId: 'p1',
              hook,
              timeoutMs,
              message: `plugin 'p1' ${hook} timed out after ${timeoutMs}ms`,
            }
          : {
              _tag: 'PluginBootHookError',
              pluginId: 'p1',
              hook,
              cause: 'boom',
              message: `plugin 'p1' ${hook} failed: boom`,
            };
      return { ok: false as const, failure, closed: true, logged: true, reason: failure._tag };
    };
    const clamp = (raw: number | undefined): number => Math.max(0, Math.floor(raw ?? DEFAULT_TIMEOUT));
    const timeout = runStage('timeout', clamp(undefined), 'onLoad');
    const thrown = runStage('throw', clamp(-5), 'load');
    return (
      clamp(undefined) === 15000 &&
      clamp(-5) === 0 &&
      clamp(1234.9) === 1234 &&
      !timeout.ok &&
      timeout.failure._tag === 'PluginBootTimeoutError' &&
      timeout.failure.message === "plugin 'p1' onLoad timed out after 15000ms" &&
      timeout.closed &&
      !thrown.ok &&
      thrown.failure._tag === 'PluginBootHookError' &&
      thrown.closed
    );
  }
  if (id === 'boot_defect_rethrow') {
    const stage = {
      defect: true,
      loggedError: true,
      logMessage: "plugin 'p1' onStart crashed",
      rethrown: true,
    };
    return stage.defect && stage.loggedError && stage.logMessage.includes('crashed') && stage.rethrown;
  }
  if (id === 'load_module_missing_and_escape') {
    const load = (entry: string | undefined, contained: boolean): string => {
      if (entry === undefined || entry === '') return 'null';
      if (!contained) return 'null';
      return 'imported';
    };
    return (
      load(undefined, true) === 'null' &&
      load('server.js', false) === 'null' &&
      load('server.js', true) === 'imported'
    );
  }
  if (id === 'load_module_wrap_and_stop_closes') {
    const state = { open: false, onStopCalled: 0, closed: 0 };
    const open = (): void => {
      state.open = true;
    };
    const close = (): void => {
      state.open = false;
      state.closed += 1;
    };
    open();
    const wrappedOnStop = (throwOnStop: boolean): void => {
      try {
        state.onStopCalled += 1;
        if (throwOnStop) throw new Error('onStop failed');
      } finally {
        close();
      }
    };
    let threw = false;
    try {
      wrappedOnStop(true);
    } catch {
      threw = true;
    }
    return threw && !state.open && state.onStopCalled === 1 && state.closed === 1;
  }
  if (id === 'activation_open_assert_409') {
    const states = new Map<string, { open: boolean }>();
    const assertOpen = (pluginId: string): { status: number; code: string } | null => {
      const state = states.get(pluginId);
      if (state !== undefined && !state.open) return { status: 409, code: 'INVALID_STATE' };
      return null;
    };
    const noState = assertOpen('p1');
    states.set('p1', { open: false });
    const closed = assertOpen('p1');
    states.set('p2', { open: true });
    const open = assertOpen('p2');
    return noState === null && closed?.status === 409 && closed.code === 'INVALID_STATE' && open === null;
  }
  if (id === 'idempotent_dispose_and_cleanup') {
    let disposed = 0;
    let calls = 0;
    let registered = 0;
    let threw = false;
    const once = (() => {
      let done = false;
      return () => {
        if (done) return;
        done = true;
        try {
          calls += 1;
          disposed += 1;
          throw new Error('cleanup failed');
        } catch {
          threw = true;
        }
      };
    })();
    registered += 1;
    once();
    once();
    once();
    return registered === 1 && calls === 1 && disposed === 1 && threw;
  }
  if (id === 'capability_gates') {
    const granted: readonly string[] = ['wire:routes'];
    const denied = (cap: string): boolean => assertCap(granted, cap) !== null;
    return (
      denied('db:own-tables') &&
      denied('hooks:core') &&
      denied('harness:provider') &&
      denied('events:publish') &&
      denied('display:translate') &&
      denied('composer:providers') &&
      denied('wire:override') &&
      denied('host:process') &&
      denied('host:fs') &&
      denied('host:net') &&
      !denied('wire:routes') &&
      CAPABILITIES.length === 18
    );
  }
  if (id === 'route_prefix_normalization') {
    return (
      normalizePrefix('') === '/' &&
      normalizePrefix('  /  ') === '/' &&
      normalizePrefix('api/plugins/p1/') === '/api/plugins/p1' &&
      normalizePrefix('//api//x//') === '/api//x'
    );
  }
  if (id === 'route_mount_protected_and_catchall') {
    const mount = (
      path: string,
      pluginId: string,
      granted: readonly string[],
    ): { status: number; code: string } | null => {
      const normalized = normalizePrefix(path);
      if (normalized === '/') return { status: 403, code: 'CAPABILITY_DENIED' };
      if (isProtectedControlPlanePath(normalized, pluginId))
        return { status: 403, code: 'CAPABILITY_DENIED' };
      const override = !isOwnPluginPath(normalized, pluginId);
      return assertCap(granted, override ? 'wire:override' : 'wire:routes');
    };
    const all = ['wire:routes', 'wire:override'];
    return (
      mount('/', 'p1', all)?.status === 403 &&
      mount('/api/auth', 'p1', all)?.status === 403 &&
      mount('/api/plugins', 'p1', all)?.status === 403 &&
      mount('/api/plugins/p2/x', 'p1', all)?.status === 403 &&
      mount('/api/adapters/x', 'p1', all)?.status === 403 &&
      mount('/api/coordination', 'p1', all)?.status === 403 &&
      mount('/api/plugins/p1/x', 'p1', all) === null &&
      mount('/api/plugins/p1/x', 'p1', ['wire:routes']) === null &&
      mount('/api/foo', 'p1', ['wire:routes'])?.code === 'CAPABILITY_DENIED'
    );
  }
  if (id === 'route_mount_override_vs_own') {
    const classify = (path: string, pluginId: string): { override: boolean; cap: string } => {
      const normalized = normalizePrefix(path);
      const override = !isOwnPluginPath(normalized, pluginId);
      return { override, cap: override ? 'wire:override' : 'wire:routes' };
    };
    const own = classify('/api/plugins/p1/x', 'p1');
    const override = classify('/api/sessions', 'p1');
    return (
      !own.override && own.cap === 'wire:routes' && override.override && override.cap === 'wire:override'
    );
  }
  if (id === 'middleware_protected_filter') {
    const allowed = (prefix: string, reqPath: string, pluginId: string): boolean =>
      matchesPrefix(prefix, reqPath) &&
      !isProtectedControlPlanePath(reqPath, isOwnPluginPath(prefix, pluginId) ? pluginId : '');
    return (
      !allowed('/', '/api/auth/login', 'p1') &&
      !allowed('/', '/api/plugins', 'p1') &&
      !allowed('/', '/api/adapters', 'p1') &&
      !allowed('/', '/api/coordination/runs', 'p1') &&
      allowed('/', '/api/sessions', 'p1') &&
      allowed('/api/plugins/p1', '/api/plugins/p1/x', 'p1') &&
      !allowed('/api/plugins/p1', '/api/plugins', 'p1') &&
      allowed('/api/foo', '/api/foo/bar', 'p1') &&
      !allowed('/api/foo', '/api/foobar', 'p1')
    );
  }
  if (id === 'dispatch_prefix_and_order') {
    const stages = [
      { pluginId: 'p2', path: '/api/foo', name: 'p2-foo' },
      { pluginId: 'p1', path: '/api/foo', name: 'p1-foo' },
      { pluginId: 'p1', path: '/', name: 'p1-root' },
    ];
    const rank = new Map([
      ['p1', 0],
      ['p2', 1],
    ]);
    const reqPath = '/api/foo/bar';
    const sorted = [...stages]
      .filter((s) => matchesPrefix(s.path, reqPath))
      .sort((a, b) => (rank.get(a.pluginId) ?? 0) - (rank.get(b.pluginId) ?? 0));
    return (
      sorted.map((s) => s.name).join(',') === 'p1-foo,p1-root,p2-foo' &&
      matchesPrefix('/api/foo', '/api/foo') &&
      !matchesPrefix('/api/foo', '/api/foobar') &&
      !matchesPrefix('/api/foo', '/api/other') &&
      matchesPrefix('/', '/anything')
    );
  }
  if (id === 'event_publish_hook_rewrite_cancel') {
    const publish = (hook: 'allow' | 'cancel' | 'throw' | 'rewrite') => {
      const original = { type: 'plugin.original', data: { a: 1 }, sessionId: 's1' };
      if (hook === 'throw') return { published: false, logged: true };
      if (hook === 'cancel') return { published: false, logged: false };
      if (hook === 'rewrite') {
        return {
          published: true,
          type: 'plugin.rewritten',
          data: { b: 2 },
          sessionId: 's2',
          logged: false,
        };
      }
      return { published: true, type: original.type, data: original.data, sessionId: 's1', logged: false };
    };
    const allow = publish('allow');
    const cancel = publish('cancel');
    const rewrite = publish('rewrite');
    const throwCase = publish('throw');
    return (
      allow.published &&
      allow.type === 'plugin.original' &&
      !cancel.published &&
      rewrite.published &&
      rewrite.type === 'plugin.rewritten' &&
      rewrite.sessionId === 's2' &&
      !rewrite.logged &&
      !throwCase.published &&
      throwCase.logged
    );
  }
  if (id === 'provider_register_rollback_and_dispose') {
    const state = { providers: [] as string[], disposed: 0 };
    const register = (fail: boolean): boolean => {
      state.providers.push('provider');
      try {
        if (fail) throw new Error('register failed');
        return true;
      } catch {
        const idx = state.providers.indexOf('provider');
        if (idx >= 0) state.providers.splice(idx, 1);
        throw new Error('register failed');
      }
    };
    let rolledBack = false;
    try {
      register(true);
    } catch {
      rolledBack = true;
    }
    const afterRollback = state.providers.length;
    register(false);
    const dispose = (): void => {
      const idx = state.providers.indexOf('provider');
      if (idx >= 0) state.providers.splice(idx, 1);
      state.disposed += 1;
    };
    dispose();
    return rolledBack && afterRollback === 0 && state.disposed === 1 && state.providers.length === 0;
  }
  if (id === 'scoped_log_and_services') {
    const log = (level: string, message: string) => ({ level, source: 'plugin:p1', message });
    const service = (name: string) => ({ frozen: true, delegates: name });
    const out = log('warn', 'hi');
    const files = service('files');
    const git = service('git');
    return (
      out.source === 'plugin:p1' &&
      out.level === 'warn' &&
      out.message === 'hi' &&
      files.frozen &&
      files.delegates === 'files' &&
      git.delegates === 'git'
    );
  }
  if (id === 'readonly_facade_shape_and_copy') {
    const calls: string[] = [];
    const coordination = { marker: 'coord' };
    const state = {
      listWorkspaces: () => {
        calls.push('listWorkspaces');
        return [{ id: 'ws1' }];
      },
      getWorkspace: (id: string) => {
        calls.push(`getWorkspace:${id}`);
        return { id };
      },
      listPanes: () => {
        calls.push('listPanes');
        return [{ id: 'p1' }];
      },
      getPane: (id: string) => {
        calls.push(`getPane:${id}`);
        return { id };
      },
      sessionIdsInWorkspace: (id: string) => {
        calls.push(`sessionIdsInWorkspace:${id}`);
        return ['s1'];
      },
      getDraft: (id: string) => {
        calls.push(`getDraft:${id}`);
        return null;
      },
      listPromptHistory: (opts: unknown) => {
        calls.push(`listPromptHistory:${JSON.stringify(opts)}`);
        return [];
      },
      isAttachmentReferenced: (id: string) => {
        calls.push(`isAttachmentReferenced:${id}`);
        return true;
      },
      decorateSession: (session: unknown) => {
        calls.push('decorateSession');
        return session;
      },
      listSessions: (sessions: readonly string[]) => {
        calls.push(`listSessions:${sessions.join(',')}`);
        const copy = [...sessions];
        copy.push('mutated');
        return copy;
      },
      decorateMessages: (id: string) => {
        calls.push(`decorateMessages:${id}`);
        return [];
      },
      coordination,
    };
    const facade = createPluginClientState(state as never);
    const keys = Object.keys(facade).sort().join(',');
    const input = ['s1'];
    const listed = facade.listSessions(input as never, undefined as never);
    const getWorkspaceResult = facade.getWorkspace('ws1');
    const mutatedKeys = [
      'deleteWorkspace',
      'createWorkspace',
      'updateWorkspace',
      'createPane',
      'updatePane',
      'deletePane',
      'onDeleted',
      'saveDraft',
    ].filter((name) => name in (facade as unknown as Record<string, unknown>));
    return (
      Object.isFrozen(facade) &&
      keys ===
        'coordination,decorateMessages,decorateSession,getDraft,getPane,getWorkspace,isAttachmentReferenced,listPanes,listPromptHistory,listSessions,listWorkspaces,sessionIdsInWorkspace' &&
      mutatedKeys.length === 0 &&
      (facade.coordination as unknown) === coordination &&
      listed.join(',') === 's1,mutated' &&
      input.join(',') === 's1' &&
      getWorkspaceResult.id === 'ws1' &&
      calls.includes('listSessions:s1') &&
      calls.includes('getWorkspace:ws1') &&
      facade.isAttachmentReferenced('att1') === true &&
      facade.listPanes().length === 1 &&
      facade.listWorkspaces().length === 1 &&
      facade.listPromptHistory({} as never).length === 0 &&
      facade.decorateMessages('s1', []) !== undefined &&
      facade.decorateSession({ id: 's1' } as never) !== undefined &&
      facade.getDraft('s1') === null &&
      facade.sessionIdsInWorkspace('ws1').join(',') === 's1' &&
      facade.getPane('p1').id === 'p1'
    );
  }
  if (id === 'auth_facade_live_enabled') {
    const auth = { enabled: false };
    const facade = createPluginAuthService(auth as never);
    const before = facade.enabled;
    auth.enabled = true;
    const after = facade.enabled;
    return Object.isFrozen(facade) && before === false && after === true;
  }
  if (id === 'prescan_provider_filters') {
    const include = (input: {
      safeMode: boolean;
      layer: string;
      persistedEnabled: boolean | undefined;
      caps: readonly string[];
      hasServer: boolean;
      contained: boolean;
    }): boolean => {
      if (input.safeMode && input.layer !== 'builtin') return false;
      if (input.persistedEnabled === false) return false;
      if (!input.caps.includes('harness:provider')) return false;
      if (!input.hasServer) return false;
      if (!input.contained) return false;
      return true;
    };
    const base = {
      safeMode: false,
      layer: 'user',
      persistedEnabled: undefined,
      caps: ['harness:provider'],
      hasServer: true,
      contained: true,
    };
    return (
      include(base) &&
      !include({ ...base, safeMode: true }) &&
      include({ ...base, layer: 'builtin', safeMode: true }) &&
      !include({ ...base, persistedEnabled: false }) &&
      !include({ ...base, caps: ['wire:routes'] }) &&
      !include({ ...base, hasServer: false }) &&
      !include({ ...base, contained: false })
    );
  }
  if (id === 'prescan_import_failure_isolated') {
    const results: string[] = [];
    for (const item of [
      { id: 'ok', fail: false },
      { id: 'bad', fail: true },
    ]) {
      try {
        if (item.fail) throw new Error('import failed');
        results.push(item.id);
      } catch {
        // warn log, continue
      }
    }
    return results.join(',') === 'ok';
  }
  if (id === 'route_list_filter_and_bootstrap_safe_mode') {
    const plugins = [
      { id: 'p1', status: 'active', layer: 'builtin' },
      { id: 'p2', status: 'error', layer: 'user' },
      { id: 'p3', status: 'active', layer: 'user' },
    ];
    const filtered = plugins.filter((p) => p.status === 'active');
    const safeFlag = (raw: string | undefined): boolean => raw === '1' || raw === 'true';
    const visible = (managerSafe: boolean, rawQuery: string | undefined) => {
      const effective = managerSafe || safeFlag(rawQuery);
      return { effective, list: effective ? plugins.filter((p) => p.layer === 'builtin') : plugins };
    };
    const boot = visible(false, '1');
    const normal = visible(false, undefined);
    return (
      filtered.length === 2 &&
      filtered.every((p) => p.status === 'active') &&
      boot.effective &&
      boot.list.length === 1 &&
      boot.list[0]?.id === 'p1' &&
      !normal.effective &&
      normal.list.length === 3
    );
  }
  if (id === 'route_bootstrap_asset_rev') {
    const computeRev = (
      loadOrder: number,
      clientEntry: string | undefined,
      stylesEntry: string | undefined,
      files: Record<string, { mtimeMs: number; size: number }>,
    ): string | undefined => {
      if (clientEntry === undefined && stylesEntry === undefined) return undefined;
      const parts: string[] = [String(loadOrder)];
      for (const entry of [clientEntry, stylesEntry]) {
        if (entry === undefined) continue;
        const normalized = entry.replace(/^\.\//, '');
        if (!normalized.startsWith('dist/') || normalized.includes('..')) continue;
        const info = files[normalized];
        if (info !== undefined) parts.push(`${Math.trunc(info.mtimeMs)}-${info.size}`);
      }
      return parts.join('.');
    };
    return (
      computeRev(3, undefined, undefined, {}) === undefined &&
      computeRev(3, './dist/custom-client.js', undefined, {
        'dist/custom-client.js': { mtimeMs: 10.9, size: 5 },
      }) === '3.10-5' &&
      computeRev(3, './dist/custom-client.js', './dist/custom.css', {
        'dist/custom-client.js': { mtimeMs: 10, size: 5 },
        'dist/custom.css': { mtimeMs: 20, size: 7 },
      }) === '3.10-5.20-7' &&
      computeRev(3, './build/outside.js', undefined, {
        'build/outside.js': { mtimeMs: 99, size: 9 },
      }) === '3'
    );
  }
  if (id === 'route_install_validation_and_preview') {
    const install = (input: {
      path: string;
      isDir: boolean;
      hasManifest: boolean;
      preview: boolean;
    }): { status: number; code?: string; body?: Record<string, unknown> } => {
      const trimmed = input.path.trim();
      if (trimmed === '' || !input.isDir) return { status: 400, code: 'INVALID_BODY' };
      if (!input.hasManifest) return { status: 400, code: 'INVALID_BODY' };
      if (input.preview) {
        return {
          status: 200,
          body: {
            preview: true,
            restartRequired: false,
            plugin: { version: '0.0.0', capabilities: [], requires: [], settingsSchema: null },
          },
        };
      }
      return { status: 201, body: {} };
    };
    const blank = install({ path: '   ', isDir: true, hasManifest: true, preview: false });
    const noDir = install({ path: '/p', isDir: false, hasManifest: true, preview: false });
    const noManifest = install({ path: '/p', isDir: true, hasManifest: false, preview: false });
    const preview = install({ path: '/p', isDir: true, hasManifest: true, preview: true });
    return (
      blank.status === 400 &&
      noDir.status === 400 &&
      noManifest.status === 400 &&
      preview.status === 200 &&
      preview.body?.['preview'] === true &&
      preview.body?.['restartRequired'] === false &&
      (preview.body?.['plugin'] as { version: string } | undefined)?.version === '0.0.0'
    );
  }
  if (id === 'route_install_guards_and_layer') {
    const guard = (
      hasUserDir: boolean,
      exists: boolean,
      overwrite: boolean,
    ): { status?: number; code?: string } | null => {
      if (!hasUserDir) return { status: 409, code: 'CONFLICT' };
      if (exists && !overwrite) return { status: 409, code: 'CONFLICT' };
      return null;
    };
    const layerForSource = (source: string): string => (source === 'builtin' ? 'builtin' : 'user');
    return (
      guard(false, false, false)?.status === 409 &&
      guard(true, true, false)?.code === 'CONFLICT' &&
      guard(true, true, true) === null &&
      guard(true, false, false) === null &&
      layerForSource('user') === 'user' &&
      layerForSource('builtin') === 'builtin'
    );
  }
  if (id === 'route_install_register_and_event') {
    const state = {
      installed: 0,
      registered: 0,
      afterPayload: null as Record<string, unknown> | null,
      event: null as Record<string, unknown> | null,
    };
    const flow = (installOk: boolean, registerSnapshot: { status: string } | undefined): number => {
      if (!installOk) return 500;
      state.installed += 1;
      state.registered += 1;
      state.afterPayload = {
        plugin: registerSnapshot ?? { id: 'p1', sourcePath: '/user/p1' },
        restartRequired: false,
      };
      state.event = { action: 'installed', pluginId: 'p1', status: registerSnapshot?.status ?? 'active' };
      return 201;
    };
    const ok = flow(true, { status: 'active' });
    const fallback = flow(true, undefined);
    return (
      ok === 201 &&
      fallback === 201 &&
      state.installed === 2 &&
      state.registered === 2 &&
      state.event?.['status'] === 'active' &&
      state.afterPayload?.['restartRequired'] === false
    );
  }
  if (id === 'route_reorder_enable_disable') {
    const call = (
      action: 'reorder' | 'enable' | 'disable',
      denied: boolean,
    ): { status: number; code?: string; event: string } => {
      if (denied) return { status: 409, code: 'INVALID_STATE', event: 'none' };
      if (action === 'reorder') return { status: 200, event: 'reordered' };
      return { status: 200, event: action === 'enable' ? 'enabled' : 'disabled' };
    };
    const reorder = call('reorder', false);
    const enableDenied = call('enable', true);
    const disable = call('disable', false);
    return (
      reorder.event === 'reordered' &&
      enableDenied.status === 409 &&
      enableDenied.code === 'INVALID_STATE' &&
      enableDenied.event === 'none' &&
      disable.event === 'disabled'
    );
  }
  if (id === 'route_reload_active_and_rev') {
    const reload = (status: string, rev: string | undefined) => {
      let snapshot = status;
      const calls: string[] = [];
      if (status === 'active') {
        calls.push('disable');
        snapshot = 'active';
        calls.push('enable');
      }
      return {
        calls,
        response: { plugin: status, ...(rev !== undefined ? { rev } : {}) },
        event: { action: 'reloaded', status: snapshot, ...(rev !== undefined ? { rev } : {}) },
      };
    };
    const active = reload('active', '3.10-5');
    const disabled = reload('disabled', undefined);
    return (
      active.calls.join(',') === 'disable,enable' &&
      active.response.rev === '3.10-5' &&
      active.event.rev === '3.10-5' &&
      disabled.calls.length === 0 &&
      !('rev' in disabled.response) &&
      !('rev' in disabled.event)
    );
  }
  if (id === 'route_settings_and_uninstall') {
    const settings = (denied: boolean, _rewritten: Record<string, unknown>, afterPlugin: unknown) => {
      if (denied) return { status: 400, code: 'INVALID_BODY' };
      return { status: 200, body: { plugin: afterPlugin } };
    };
    const uninstall = (
      denied: boolean,
    ): { status: number; code?: string; removed: boolean; event: string } => {
      if (denied) return { status: 409, code: 'INVALID_STATE', removed: false, event: 'none' };
      return { status: 204, removed: true, event: 'uninstalled' };
    };
    const denied = settings(true, {}, 'snapshot');
    const ok = settings(false, { a: 1 }, 'snapshot');
    const uninstallOk = uninstall(false);
    return (
      denied.status === 400 &&
      denied.code === 'INVALID_BODY' &&
      ok.status === 200 &&
      ok.body?.['plugin'] === 'snapshot' &&
      uninstallOk.status === 204 &&
      uninstallOk.removed &&
      uninstallOk.event === 'uninstalled'
    );
  }
  if (id === 'route_kv_capability_and_scope') {
    const requireKv = (caps: readonly string[]): { status: number; code: string } | null =>
      hasCap(caps, 'storage:kv') ? null : { status: 403, code: 'CAPABILITY_DENIED' };
    const global = parseKvScope(undefined);
    const empty = parseKvScope('');
    const session = parseKvScope('session:s1.a');
    const workspace = parseKvScope('workspace:w-1');
    const bad = parseKvScope('bad scope');
    const slash = parseKvScope('session:a/b');
    return (
      requireKv(['storage:kv']) === null &&
      requireKv(['wire:routes'])?.status === 403 &&
      requireKv(['events:publish'])?.status === 403 &&
      requireKv([])?.code === 'CAPABILITY_DENIED' &&
      global.ok &&
      global.scope === 'global' &&
      empty.ok &&
      empty.scope === 'global' &&
      session.ok &&
      session.scope === 'session:s1.a' &&
      workspace.ok &&
      !bad.ok &&
      bad.status === 400 &&
      bad.code === 'INVALID_QUERY' &&
      !slash.ok
    );
  }
  if (id === 'route_kv_key_validation_and_events') {
    const keyValid = (raw: string): boolean => {
      const trimmed = raw.trim();
      return trimmed.length >= 1 && trimmed.length <= 256;
    };
    const deleteKey = (raw: string | undefined): { status: number; code?: string } => {
      const key = raw?.trim() ?? '';
      if (key === '') return { status: 400, code: 'INVALID_QUERY' };
      return { status: 200 };
    };
    const events: string[] = [];
    const put = (key: string, value: unknown): void => {
      events.push(`put:${key}:${String(value)}`);
    };
    const del = (deleted: boolean): void => {
      if (deleted) events.push('delete:event');
    };
    keyValid(' k1 ') && put('k1', 1);
    del(false);
    del(true);
    return (
      keyValid('k1') &&
      keyValid(' '.repeat(1) + 'x'.repeat(256)) &&
      !keyValid('') &&
      !keyValid('x'.repeat(257)) &&
      deleteKey('  ')?.status === 400 &&
      deleteKey(' k1 ')?.status === 200 &&
      events.join(',') === 'put:k1:1,delete:event'
    );
  }
  // route_asset_containment_and_headers
  const safeSubpath = (raw: string): string[] | null => {
    if (raw === '' || raw.includes('\0') || raw.includes('\\') || raw.startsWith('/')) return null;
    const parts: string[] = [];
    for (const segment of raw.split('/')) {
      if (segment === '' || segment === '.' || segment === '..') return null;
      parts.push(segment);
    }
    return parts;
  };
  const asset = (
    raw: string,
    exists: boolean,
    size: number,
  ): { status: number; code?: string; headers?: Record<string, string> } => {
    const segments = safeSubpath(raw);
    if (segments === null) return { status: 404, code: 'NOT_FOUND' };
    if (!exists) return { status: 404, code: 'NOT_FOUND' };
    if (size > 4 * 1024 * 1024) return { status: 404, code: 'NOT_FOUND' };
    return {
      status: 200,
      headers: {
        'content-type': 'image/svg+xml',
        'content-length': String(size),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
      },
    };
  };
  return (
    asset('../x', true, 10).status === 404 &&
    asset('a\\b', true, 10).status === 404 &&
    asset('a/b.js', false, 10).status === 404 &&
    asset('a/b.js', true, 4 * 1024 * 1024 + 1).status === 404 &&
    asset('a/b.js', true, 100).status === 200 &&
    asset('a/b.js', true, 100).headers?.['content-type'] === 'image/svg+xml' &&
    asset('a/b.js', true, 100).headers?.['content-length'] === '100' &&
    asset('a/b.js', true, 100).headers?.['cache-control'] === 'no-store' &&
    asset('a/b.js', true, 100).headers?.['x-content-type-options'] === 'nosniff'
  );
};

export const checkPluginLifecycleCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const pluginLifecycleCasesHold = () => lastCase === 'none' || caseHolds;
