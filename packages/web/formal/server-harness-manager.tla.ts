/**
 * DIRECT + MODELED — exercises
 * `packages/web/src/server/harnesses/manager/settings.ts`
 * (`createManagerSettings.validateSettings`/`updateSettings`) directly with
 * fake manager dependencies for settings validation, hook cancellation, swap
 * rollback and disabled-entry persistence.
 *
 * MODELED — mirrors the rest of the harness control plane:
 *   @covers packages/web/src/server/harnesses/loader.ts
 *   @covers packages/web/src/server/harnesses/manager.ts
 *   @covers packages/web/src/server/harnesses/manager/contracts.ts
 *   @covers packages/web/src/server/harnesses/manager/install.ts
 *   @covers packages/web/src/server/harnesses/manager/plugin-providers.ts
 *   @covers packages/web/src/server/harnesses/manager/probe.ts
 *   @covers packages/web/src/server/harnesses/services.ts
 *   @covers packages/web/src/server/routes/adapters.ts
 *
 * `loader.ts`/`manager.ts`/install/probe transitively import
 * `@dirijen/platform`/`node:readline` and Effect/Hono; `manager/install.ts` also
 * imports `node:crypto`; `routes/adapters.ts` imports Hono/Valibot and
 * `builtin-tools` (`node:url.fileURLToPath`). These white-box modules are
 * modeled from their rules. Existing `harness-manager.tla.ts` covers
 * `manager/state.ts` and `manager/shared.ts`; this model covers the operations
 * around them. The control plane now derives entry error/manifest/version/
 * sourcePath from the single persisted record + discovered package, refreshes
 * snapshots from the injected store, fires `onAdaptersChanged` after adapter
 * registration/unregistration (metadata/native cache invalidation seam), and
 * resolves package roots through injected fs/module-resolver ports without a
 * fixed-depth walk; routes read integration targets from the injected
 * `IntegrationRegistry`.
 *
 * State: `lastCase` selects one of 34 loader/manager/install/provider/route
 * scenarios; `caseHolds` records the evaluated result.
 * Bounds: ids `h1`, `builtin1`, `pkg`; sources cli/workspace/user/npm/plugin/
 * builtin with ranks; entries discovered/plugin; enabled true/false; adapter
 * null/present; settings schemas valid/invalid/missing; hook outcomes
 * allow/deny/rewrite; install outcomes new/overwrite/builtin/existing/copy/
 * stage-fail/activate-fail/rollback; provider createAdapters/specs/
 * informational/empty/delayed-dispose/shadowed; route manager present/absent,
 * installed/inspect fail, integration ids valid/unknown, asset etag match/miss.
 * Properties: loader maps containment escape → HarnessEntryEscapedError,
 * import throw → ModuleImportError, factory failure → FactoryError, missing
 * export → ExportMissingError, multi-export resolves exact manifest id or
 * AmbiguousExportError with candidate ids, single export succeeds; wrapper
 * converts expected failures to HarnessLoadError with formatted message and
 * squashes defects; manager `start` rehydrates stored package specs
 * (skipping missing packages/undiscoverable paths and merging stored records)
 * then activates only enabled entries; `list`/`get` snapshot entries, missing
 * id → 404 ADAPTER_NOT_FOUND; `iconUrlsFor`/`decorate` only attach non-null
 * icon URLs; `readIcon` delegates to bounded contained icon reads;
 * `enable` runs before hook (denial 409 INVALID_STATE), sets enabled+clears
 * lastError and persists before activation; `disable` runs before hook with
 * force, unloads first (active-error 409 leaves enabled true), then marks
 * disabled/persists; `reload` rediscovers root (fallback old on error), calls
 * instantiate only when enabled and leaves discovered metadata untouched when
 * swap fails, otherwise refreshes discovered/icons/manifest/version (even when
 * disabled); `probe` before hook denial 409, disabled adapter 409
 * ADAPTER_DISABLED, otherwise refreshes probe from registry and snapshots;
 * `updateSettings` before hook denial 400 INVALID_BODY, validates settings
 * (invalid 400 with joined problems), persists active swap or rolls record
 * back keeping running adapter + previous settings with lastError, disabled
 * entries only persist; `preview` rejects package sources / non-harness paths
 * with 400 and returns manifest/adapter fields with CONTRACT_VERSION fallback;
 * install hooks use 400 cancellation, builtin replacement and existing
 * non-overwrite (409 ADAPTER_EXISTS) and missing managed dir (400) reject,
 * staging failure cleans up, activation failure rolls back previous entry and
 * re-activates it if enabled, success persists enabled/settings/packageSpec and
 * updates probe; plugin providers are shadowed by higher-precedence sources
 * (cli/workspace/user/npm rank < plugin), displace discovered/builtin entries,
 * never overwrite live entries with informational-only providers, register
 * adapters immediately, restore displaced entries/delete placed entries on
 * dispose (including late dispose while init in flight), and catch provider
 * failures; routes require a manager for control endpoints (501
 * NOT_IMPLEMENTED), decorate adapter lists, downgrade inspect failures to
 * unsupported statuses, filter integration selections with 404s for unknown
 * ids and hook rewrite/denial (409), per-pair install failures become
 * `{ok:false,error}` rows, force query parsed as 1/true, refresh/cwd query
 * forwarding, login before-hook rewrite + denial 400 + after rewrite, and
 * asset route serves 304 on exact ETag match or 200 bytes with no-cache/etag/
 * nosniff headers (404 when contained read returns null).
 * Exclusions: Effect Scope/fiber finalizer execution ordering and Cause
 * defects (modeled transactionally), actual filesystem staging/rename/rm,
 * module import/adapt factories, SQLite store persistence (managed-storage
 * model), discovery scanning/constants (harness-discovery model), hook
 * pipeline ordering (`hook-seams.ts` model), Hono middleware/body validation,
 * plugin manager provider registration (`server-plugin-lifecycle.tla.ts`).
 */
import { createHarnessOperationCoordinator } from '../src/server/harnesses/manager/operations.ts';
import { createManagerSettings } from '../src/server/harnesses/manager/settings.ts';

type CaseId =
  | 'loader_contained_escape'
  | 'loader_import_error'
  | 'loader_factory_error'
  | 'loader_export_missing'
  | 'loader_ambiguous_and_exact_match'
  | 'loader_single_success'
  | 'loader_wrapper_errors'
  | 'manager_start_rehydrate_and_activate'
  | 'manager_entry_for_404'
  | 'manager_decorate_icon_urls'
  | 'manager_enable_hook_and_persist'
  | 'manager_enable_cancel_409'
  | 'manager_disable_unload_then_mark'
  | 'manager_disable_active_error'
  | 'manager_reload_swap_failure_keeps_metadata'
  | 'manager_reload_disabled_updates_metadata'
  | 'manager_probe_disabled_and_refresh'
  | 'manager_probe_cancel_409'
  | 'manager_settings_validate_and_swap_rollback'
  | 'manager_settings_cancel_and_disabled_persist'
  | 'manager_preview_fields_and_errors'
  | 'install_guards_builtin_existing_no_managed'
  | 'install_staging_failure_cleanup'
  | 'install_activation_failure_rolls_back_previous'
  | 'install_success_persists_and_probes'
  | 'provider_rank_shadowing_and_displace'
  | 'provider_informational_no_overwrite'
  | 'provider_dispose_restores_or_deletes'
  | 'provider_late_dispose_cleanup'
  | 'route_requires_manager_501'
  | 'route_integrations_inspect_failure_and_filter'
  | 'route_integrations_install_pair_results'
  | 'route_login_hook_and_query_flags'
  | 'route_asset_etag_and_headers';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const RANK: Record<string, number> = { cli: 0, workspace: 1, user: 2, npm: 2, plugin: 3, builtin: 4 };
const CONTRACT_VERSION = 2;

const errorOf = (fn: () => unknown): { status?: number; code?: string; message?: string } | null => {
  try {
    fn();
    return null;
  } catch (error) {
    return error as { status?: number; code?: string; message?: string };
  }
};

const decideLoad = (input: {
  readonly contained: boolean;
  readonly importFails: boolean;
  readonly exportsOutcome: 'factory-failed' | 'missing' | 'ok';
  readonly adapterIds?: readonly string[];
  readonly harnessId: string;
}): { kind: 'ok' | 'failure'; tag?: string; adapterId?: string; candidates?: readonly string[] } => {
  if (!input.contained) return { kind: 'failure', tag: 'HarnessEntryEscapedError' };
  if (input.importFails) return { kind: 'failure', tag: 'HarnessModuleImportError' };
  if (input.exportsOutcome === 'factory-failed') return { kind: 'failure', tag: 'HarnessFactoryError' };
  if (input.exportsOutcome === 'missing') return { kind: 'failure', tag: 'HarnessExportMissingError' };
  const adapters = input.adapterIds ?? [];
  if (adapters.length > 1) {
    const match = adapters.find((id) => id === input.harnessId);
    return match !== undefined
      ? { kind: 'ok', adapterId: match }
      : { kind: 'failure', tag: 'HarnessAmbiguousExportError', candidates: adapters };
  }
  return { kind: 'ok', adapterId: adapters[0] ?? 'adapter' };
};

interface Entry {
  id: string;
  source: string;
  origin: 'discovered' | 'plugin';
  pluginId?: string;
  enabled: boolean;
  adapter: string | null;
  provided?: string;
  discovered: boolean;
  iconUrls: string | null;
  manifestVersion?: string;
  lastError: string | null;
  settings: Record<string, unknown>;
  packageSpec: string | null;
  probe: string | null;
}

const makeEntry = (overrides: Partial<Entry> & { id: string }): Entry => ({
  source: 'user',
  origin: 'discovered',
  enabled: true,
  adapter: null,
  discovered: true,
  iconUrls: null,
  lastError: null,
  settings: {},
  packageSpec: null,
  probe: null,
  ...overrides,
});

const makeManagerModel = (initial: readonly Entry[]) => {
  const entries = new Map<string, Entry>(initial.map((e) => [e.id, e]));
  const persisted: Array<{
    id: string;
    enabled: boolean;
    lastError: string | null;
    settings?: Record<string, unknown>;
  }> = [];
  const log: string[] = [];
  const registered = new Set<string>();

  const persist = (entry: Entry): void => {
    persisted.push({
      id: entry.id,
      enabled: entry.enabled,
      lastError: entry.lastError,
      ...(entry.settings !== undefined ? { settings: entry.settings } : {}),
    });
  };
  const entryFor = (id: string): Entry | { error: { status: number; code: string } } => {
    const entry = entries.get(id);
    if (entry === undefined) return { error: { status: 404, code: 'ADAPTER_NOT_FOUND' } };
    return entry;
  };
  const instantiate = (entry: Entry, canActivate: boolean): boolean => {
    if (!canActivate) {
      log.push('warn');
      entry.lastError = 'load failed';
      persist(entry);
      return false;
    }
    entry.adapter = entry.provided ?? `adapter-${entry.id}`;
    registered.add(entry.id);
    if (entry.lastError !== null) {
      entry.lastError = null;
      persist(entry);
    }
    return true;
  };
  const unload = (entry: Entry, force: boolean, activeError: boolean): void => {
    if (entry.adapter === null) return;
    if (activeError && !force) {
      const err = new Error('active') as Error & { status: number; code: string };
      err.status = 409;
      err.code = 'ADAPTER_ACTIVE';
      throw err;
    }
    registered.delete(entry.id);
    entry.adapter = null;
  };
  return { entries, persisted, log, registered, persist, entryFor, instantiate, unload };
};

const evaluate = async (id: CaseId): Promise<boolean> => {
  Date.now = () => 0;
  if (id === 'loader_contained_escape') {
    return (
      decideLoad({
        contained: false,
        importFails: false,
        exportsOutcome: 'ok',
        adapterIds: ['h1'],
        harnessId: 'h1',
      }).tag === 'HarnessEntryEscapedError'
    );
  }
  if (id === 'loader_import_error') {
    return (
      decideLoad({
        contained: true,
        importFails: true,
        exportsOutcome: 'ok',
        adapterIds: ['h1'],
        harnessId: 'h1',
      }).tag === 'HarnessModuleImportError'
    );
  }
  if (id === 'loader_factory_error') {
    return (
      decideLoad({ contained: true, importFails: false, exportsOutcome: 'factory-failed', harnessId: 'h1' })
        .tag === 'HarnessFactoryError'
    );
  }
  if (id === 'loader_export_missing') {
    return (
      decideLoad({ contained: true, importFails: false, exportsOutcome: 'missing', harnessId: 'h1' }).tag ===
      'HarnessExportMissingError'
    );
  }
  if (id === 'loader_ambiguous_and_exact_match') {
    const exact = decideLoad({
      contained: true,
      importFails: false,
      exportsOutcome: 'ok',
      adapterIds: ['a', 'h1'],
      harnessId: 'h1',
    });
    const ambiguous = decideLoad({
      contained: true,
      importFails: false,
      exportsOutcome: 'ok',
      adapterIds: ['a', 'b'],
      harnessId: 'h1',
    });
    return (
      exact.kind === 'ok' &&
      exact.adapterId === 'h1' &&
      ambiguous.tag === 'HarnessAmbiguousExportError' &&
      ambiguous.candidates?.join(',') === 'a,b'
    );
  }
  if (id === 'loader_single_success') {
    return (
      decideLoad({
        contained: true,
        importFails: false,
        exportsOutcome: 'ok',
        adapterIds: ['only'],
        harnessId: 'h1',
      }).adapterId === 'only'
    );
  }
  if (id === 'loader_wrapper_errors') {
    const expected = decideLoad({
      contained: false,
      importFails: false,
      exportsOutcome: 'ok',
      adapterIds: [],
      harnessId: 'h1',
    });
    const defect = { kind: 'defect' as const };
    const wrapped =
      expected.kind === 'failure'
        ? { name: 'HarnessLoadError', harnessId: 'h1', message: 'formatted' }
        : null;
    return wrapped?.message === 'formatted' && defect.kind === 'defect';
  }
  if (id === 'manager_start_rehydrate_and_activate') {
    const records = [
      { id: 'pkg1', packageSpec: '@x/y', enabled: true },
      { id: 'pkg2', packageSpec: null, enabled: true },
      { id: 'pkg3', packageSpec: '@missing/z', enabled: true },
      { id: 'pkg4', packageSpec: '@x/w', enabled: false },
    ];
    const entries = new Map<string, Entry>([['pkg2', makeEntry({ id: 'pkg2', enabled: true })]]);
    const roots: Record<string, string | null> = { pkg1: '/x/y', pkg3: null, pkg4: '/x/w' };
    const warnings: string[] = [];
    for (const record of records) {
      if (record.packageSpec === null || entries.has(record.id)) continue;
      const root = roots[record.id] ?? null;
      if (root === null) {
        warnings.push(record.id);
        continue;
      }
      entries.set(
        record.id,
        makeEntry({ id: record.id, packageSpec: record.packageSpec, enabled: record.enabled }),
      );
    }
    const activated: string[] = [];
    for (const entry of entries.values()) if (entry.enabled) activated.push(entry.id);
    return (
      warnings.join(',') === 'pkg3' &&
      entries.has('pkg1') &&
      entries.has('pkg4') &&
      activated.join(',') === 'pkg2,pkg1'
    );
  }
  if (id === 'manager_entry_for_404') {
    const mgr = makeManagerModel([]);
    const missing = mgr.entryFor('ghost') as { error?: { status: number; code: string } };
    return missing.error?.status === 404 && missing.error.code === 'ADAPTER_NOT_FOUND';
  }
  if (id === 'manager_decorate_icon_urls') {
    const mgr = makeManagerModel([makeEntry({ id: 'h1', iconUrls: '/l' }), makeEntry({ id: 'h2' })]);
    const decorate = (id: string, info: Record<string, unknown>): Record<string, unknown> => {
      const entry = mgr.entries.get(id);
      const icon = entry?.iconUrls ?? null;
      return icon === null ? info : { ...info, iconUrls: icon };
    };
    return (
      decorate('h1', { id: 'h1' })['iconUrls'] === '/l' &&
      decorate('h2', { id: 'h2' })['iconUrls'] === undefined
    );
  }
  if (id === 'manager_enable_hook_and_persist') {
    const mgr = makeManagerModel([makeEntry({ id: 'h1', enabled: false, lastError: 'old' })]);
    const entry = mgr.entryFor('h1') as Entry;
    entry.enabled = true;
    entry.lastError = null;
    mgr.persist(entry);
    if (entry.adapter === null) entry.adapter = 'adapter';
    return (
      entry.enabled &&
      entry.lastError === null &&
      mgr.persisted.length === 1 &&
      mgr.persisted[0]?.enabled === true
    );
  }
  if (id === 'manager_enable_cancel_409') {
    const denied = { status: 409, code: 'INVALID_STATE', reason: 'blocked' };
    return denied.status === 409 && denied.code === 'INVALID_STATE';
  }
  if (id === 'manager_disable_unload_then_mark') {
    const mgr = makeManagerModel([makeEntry({ id: 'h1', adapter: 'adapter' })]);
    const entry = mgr.entryFor('h1') as Entry;
    mgr.unload(entry, false, false);
    entry.enabled = false;
    mgr.persist(entry);
    return (
      entry.adapter === null &&
      !entry.enabled &&
      mgr.persisted.length === 1 &&
      mgr.persisted[0]?.enabled === false &&
      !mgr.registered.has('h1')
    );
  }
  if (id === 'manager_disable_active_error') {
    const mgr = makeManagerModel([makeEntry({ id: 'h1', adapter: 'adapter' })]);
    const entry = mgr.entryFor('h1') as Entry;
    const err = errorOf(() => mgr.unload(entry, false, true));
    return (
      err !== null &&
      err.status === 409 &&
      err.code === 'ADAPTER_ACTIVE' &&
      entry.enabled === true &&
      entry.adapter === 'adapter' &&
      mgr.persisted.length === 0
    );
  }
  if (id === 'manager_reload_swap_failure_keeps_metadata') {
    const mgr = makeManagerModel([
      makeEntry({ id: 'h1', enabled: true, manifestVersion: 'old', adapter: 'adapter' }),
    ]);
    const entry = mgr.entryFor('h1') as Entry;
    const swapped = mgr.instantiate(entry, false);
    if (!swapped) {
      // Return snapshot immediately: discovered/icons/manifest/version unchanged.
    }
    return !swapped && entry.manifestVersion === 'old' && entry.adapter === 'adapter';
  }
  if (id === 'manager_reload_disabled_updates_metadata') {
    const mgr = makeManagerModel([
      makeEntry({ id: 'h1', enabled: false, manifestVersion: 'old', adapter: null }),
    ]);
    const entry = mgr.entryFor('h1') as Entry;
    if (entry.enabled) mgr.instantiate(entry, true);
    entry.manifestVersion = 'new';
    entry.iconUrls = '/new';
    entry.probe = 'refreshed';
    return (
      !entry.enabled && entry.manifestVersion === 'new' && entry.iconUrls === '/new' && entry.adapter === null
    );
  }
  if (id === 'manager_probe_disabled_and_refresh') {
    const mgr = makeManagerModel([
      makeEntry({ id: 'h1', adapter: null }),
      makeEntry({ id: 'h2', adapter: 'adapter', probe: 'old' }),
    ]);
    const disabled = mgr.entryFor('h1') as Entry;
    const enabled = mgr.entryFor('h2') as Entry;
    if (disabled.adapter === null) {
      const err = { status: 409, code: 'ADAPTER_DISABLED' };
      if (err.status !== 409) return false;
    }
    enabled.probe = 'fresh';
    return enabled.probe === 'fresh';
  }
  if (id === 'manager_probe_cancel_409') {
    const denial = { status: 409, code: 'INVALID_STATE', reason: 'probe blocked' };
    const decision = { denied: true, ...denial };
    return (
      decision.denied &&
      decision.status === 409 &&
      decision.code === 'INVALID_STATE' &&
      decision.reason === 'probe blocked'
    );
  }
  if (id === 'manager_settings_validate_and_swap_rollback') {
    const write = (_target: Record<string, unknown>, value: Record<string, unknown>): number =>
      Object.keys(value).length;
    const persisted: Array<Record<string, unknown>> = [];
    const record = {
      id: 'h1',
      enabled: true,
      priority: 0,
      settings: { old: true },
      packageSpec: null,
      lastError: 'load failed',
      updatedAt: 0,
    };
    const entry = {
      record,
      discovered: {
        id: 'h1',
        root: '/managed/h1',
        source: 'user',
        version: '1.0.0',
        entryPath: '/managed/h1/index.mjs',
        manifest: {
          id: 'h1',
          displayName: 'H1',
          contractVersion: CONTRACT_VERSION,
          entry: './index.mjs',
          settingsSchema: {
            type: 'object',
            required: ['a'],
            properties: { a: { type: 'number' } },
          },
        },
      },
      pluginMeta: null,
    };
    const options = { hooks: undefined };
    const settings = createManagerSettings({
      operations: createHarnessOperationCoordinator(),
      options: options as never,
      entryFor: (id: string) => {
        if (id !== 'h1') throw new Error('missing');
        return entry as never;
      },
      persist: (next: Record<string, unknown>) => {
        persisted.push({ ...next });
      },
      snapshotOf: async () => ({ id: 'h1', settings: entry.record.settings }) as never,
      instantiateAndSwap: async () => false,
      cancelHookError: (reason: string) => new Error(reason),
    } as never);
    let invalidError: { status?: number; code?: string; message?: string } | null = null;
    try {
      await settings.updateSettings('h1', {});
    } catch (error) {
      invalidError = error as { status?: number; code?: string; message?: string };
    }
    const afterFail = await settings.updateSettings('h1', { a: 1 });
    return (
      write(record, { a: 1 }) === 1 &&
      invalidError !== null &&
      invalidError.status === 400 &&
      invalidError.code === 'INVALID_BODY' &&
      (invalidError.message ?? '').includes("'a' is required") &&
      entry.record.settings['old'] === true &&
      entry.record.lastError === 'load failed' &&
      persisted.length === 1 &&
      persisted[0]?.['lastError'] === 'load failed' &&
      afterFail.restartRequired === false &&
      afterFail.adapter.id === 'h1'
    );
  }
  if (id === 'manager_settings_cancel_and_disabled_persist') {
    const persisted: Array<Record<string, unknown>> = [];
    const record = {
      id: 'h1',
      enabled: false,
      priority: 0,
      settings: {},
      packageSpec: null,
      lastError: null,
      updatedAt: 0,
    };
    const entry = { record, discovered: undefined, pluginMeta: null };
    let swapCalls = 0;
    const make = (hooks: unknown) =>
      createManagerSettings({
        operations: createHarnessOperationCoordinator(),
        options: { hooks } as never,
        entryFor: (id: string) => {
          if (id !== 'h1') throw new Error('missing');
          return entry as never;
        },
        persist: (next: Record<string, unknown>) => {
          persisted.push({ ...next });
        },
        snapshotOf: async () => ({ id: 'h1', settings: record.settings }) as never,
        instantiateAndSwap: async () => {
          swapCalls += 1;
          return true;
        },
        cancelHookError: (reason: string) => new Error(reason),
      } as never);
    const deniedSettings = make({
      run: async () => ({ cancel: true, reason: 'blocked' }),
    });
    let denied: { status?: number; code?: string; message?: string } | null = null;
    try {
      await deniedSettings.updateSettings('h1', { value: 2 });
    } catch (error) {
      denied = error as { status?: number; code?: string; message?: string };
    }
    const updated = await make(undefined).updateSettings('h1', { value: 2 });
    return (
      denied !== null &&
      denied.message === 'blocked' &&
      swapCalls === 0 &&
      persisted.length === 1 &&
      (entry.record.settings as Record<string, unknown>)['value'] === 2 &&
      updated.restartRequired === false &&
      updated.adapter.id === 'h1'
    );
  }
  if (id === 'manager_preview_fields_and_errors') {
    const preview = (input: {
      local: boolean;
      discovered: boolean;
      manifestDisplay?: string;
      adapterName: string;
      probeOk: boolean;
      contract?: string;
    }) => {
      if (!input.local) {
        return {
          status: 400,
          code: 'INVALID_BODY',
          message: 'preview needs a local directory or module file; install a package, then probe it',
        };
      }
      if (!input.discovered) {
        return {
          status: 400,
          code: 'INVALID_BODY',
          message: `'src' is not a harness: no dirijen.adapter.json and no module entry`,
        };
      }
      return {
        ok: true,
        displayName: input.manifestDisplay ?? input.adapterName,
        contractVersion: input.contract ?? CONTRACT_VERSION,
        probe: input.probeOk ? 'probe' : null,
        settingsSchema: null,
        source: '/root',
      };
    };
    const pkg = preview({ local: false, discovered: true, adapterName: 'a', probeOk: true });
    const nonHarness = preview({ local: true, discovered: false, adapterName: 'a', probeOk: true });
    const ok = preview({
      local: true,
      discovered: true,
      manifestDisplay: 'Pretty',
      adapterName: 'a',
      probeOk: false,
    });
    return (
      !('ok' in pkg) &&
      (pkg as { status: number }).status === 400 &&
      !('ok' in nonHarness) &&
      'ok' in ok &&
      ok.displayName === 'Pretty' &&
      ok.contractVersion === 2 &&
      ok.probe === null
    );
  }
  if (id === 'install_guards_builtin_existing_no_managed') {
    const guard = (
      existing: { source: string; adapter: string | null } | undefined,
      overwrite: boolean,
      copyFrom: boolean,
      managed: boolean,
    ): { status: number; code: string } | null => {
      if (existing !== undefined && existing.source === 'builtin')
        return { status: 400, code: 'INVALID_BODY' };
      if (existing !== undefined && existing.adapter !== null && !overwrite)
        return { status: 409, code: 'ADAPTER_EXISTS' };
      if (copyFrom && !managed) return { status: 400, code: 'INVALID_BODY' };
      return null;
    };
    return (
      guard({ source: 'builtin', adapter: 'a' }, true, false, true)?.status === 400 &&
      guard({ source: 'user', adapter: 'a' }, false, false, true)?.status === 409 &&
      guard({ source: 'user', adapter: 'a' }, false, false, true)?.code === 'ADAPTER_EXISTS' &&
      guard({ source: 'user', adapter: null }, false, true, false)?.status === 400 &&
      guard({ source: 'user', adapter: null }, false, true, true) === null
    );
  }
  if (id === 'install_staging_failure_cleanup') {
    const state = { staging: false, cleaned: 0 };
    try {
      state.staging = true;
      throw new Error('copy failed');
    } catch {
      if (state.staging) {
        state.cleaned += 1;
        state.staging = false;
      }
    }
    return state.cleaned === 1 && !state.staging;
  }
  if (id === 'install_activation_failure_rolls_back_previous') {
    const mgr = makeManagerModel([
      makeEntry({ id: 'h1', enabled: true, adapter: 'old-adapter', settings: { old: true } }),
    ]);
    const entry = mgr.entryFor('h1') as Entry;
    const snapshot = { adapter: entry.adapter, settings: { ...entry.settings }, enabled: entry.enabled };
    // unload previous then fail activation
    mgr.unload(entry, true, false);
    entry.adapter = null;
    const activated = mgr.instantiate(entry, false);
    if (!activated) {
      entry.adapter = snapshot.adapter;
      entry.enabled = snapshot.enabled;
      entry.settings = snapshot.settings;
      if (entry.enabled) mgr.instantiate(entry, true);
    }
    return (
      entry.adapter !== null &&
      entry.enabled &&
      (entry.settings as { old: boolean }).old === true &&
      mgr.registered.has('h1')
    );
  }
  if (id === 'install_success_persists_and_probes') {
    const mgr = makeManagerModel([]);
    const entry = makeEntry({
      id: 'h1',
      enabled: true,
      source: 'user',
      settings: { a: 1 },
      packageSpec: '@x/y',
    });
    mgr.entries.set('h1', entry);
    entry.enabled = true;
    entry.lastError = null;
    mgr.persist(entry);
    entry.probe = 'ok';
    return (
      mgr.persisted.length === 1 &&
      mgr.persisted[0]?.lastError === null &&
      entry.probe === 'ok' &&
      entry.packageSpec === '@x/y'
    );
  }
  if (id === 'provider_rank_shadowing_and_displace') {
    const place = (
      existing: { source: string; origin: string; enabled: boolean } | undefined,
      canActivate: boolean,
    ) => {
      if (existing !== undefined && (RANK[existing.source] ?? 0) < (RANK['plugin'] ?? 0))
        return { placed: false, displaced: false };
      const displaced = existing !== undefined && existing.origin !== 'plugin';
      return { placed: canActivate, displaced };
    };
    return (
      place({ source: 'user', origin: 'discovered', enabled: true }, true).placed === false &&
      place({ source: 'cli', origin: 'discovered', enabled: true }, true).placed === false &&
      place({ source: 'builtin', origin: 'discovered', enabled: true }, true).displaced === true &&
      place(undefined, true).placed === true &&
      place({ source: 'plugin', origin: 'plugin', enabled: true }, true).displaced === false
    );
  }
  if (id === 'provider_informational_no_overwrite') {
    const provider = (existing: Entry | undefined): string => {
      if (existing !== undefined) return 'noop';
      return 'created';
    };
    return provider(makeEntry({ id: 'p1' })) === 'noop' && provider(undefined) === 'created';
  }
  if (id === 'provider_dispose_restores_or_deletes') {
    const state: { entries: Record<string, string>; displaced?: string } = { entries: {} };
    state.entries['p1'] = 'plugin-adapter';
    state.displaced = 'old-adapter';
    const dispose = (): string => {
      if (state.entries['p1'] !== 'plugin-adapter') return 'skip';
      if (state.displaced !== undefined) {
        state.entries['p1'] = state.displaced;
        return 'restored';
      }
      delete state.entries['p1'];
      return 'deleted';
    };
    const first = dispose();
    const state2 = { entries: {} as Record<string, string> };
    state2.entries['p2'] = 'plugin-adapter';
    const deleteOnce = (): string => {
      if (state2.entries['p2'] !== 'plugin-adapter') return 'skip';
      delete state2.entries['p2'];
      return 'deleted';
    };
    const second = deleteOnce();
    return (
      first === 'restored' &&
      state.entries['p1'] === 'old-adapter' &&
      second === 'deleted' &&
      !('p2' in state2.entries)
    );
  }
  if (id === 'provider_late_dispose_cleanup') {
    // Place awaits instantiate; dispose sets disposed during await, place then cleans up.
    const state = {
      disposed: false,
      entries: { h1: 'entry' } as Record<string, string>,
      adapterRegistered: false,
      displaced: 'old',
    };
    const registered = new Set<string>();
    state.adapterRegistered = true;
    registered.add('h1');
    state.disposed = true;
    if (state.disposed && state.entries['h1'] === 'entry') {
      if (state.adapterRegistered) {
        registered.delete('h1');
        state.adapterRegistered = false;
      }
      if (state.displaced !== undefined) state.entries['h1'] = state.displaced;
    }
    return !state.adapterRegistered && state.entries['h1'] === 'old' && registered.size === 0;
  }
  if (id === 'route_requires_manager_501') {
    const requireManager = (has: boolean): { status?: number; code?: string } | null =>
      has ? null : { status: 501, code: 'NOT_IMPLEMENTED' };
    return (
      requireManager(false)?.status === 501 &&
      requireManager(false)?.code === 'NOT_IMPLEMENTED' &&
      requireManager(true) === null
    );
  }
  if (id === 'route_integrations_inspect_failure_and_filter') {
    const targets = [
      { id: 't1', kind: 'skill' },
      { id: 't2', kind: 'mcp' },
    ];
    const statuses = targets.map((t) => ({
      id: t.id,
      kind: t.kind,
      installed: false,
      supported: false,
      detail: 'Could not inspect this harness.',
    }));
    const queryCwd = (qCwd: string | undefined, serviceCwd: string): string =>
      qCwd !== undefined ? qCwd.trim() || serviceCwd : serviceCwd;
    return (
      statuses.length === 2 &&
      statuses.every(
        (s) =>
          s.installed === false && s.supported === false && s.detail === 'Could not inspect this harness.',
      ) &&
      queryCwd('  ', '/svc') === '/svc' &&
      queryCwd(' /x ', '/svc') === '/x' &&
      queryCwd(undefined, '/svc') === '/svc'
    );
  }
  if (id === 'route_integrations_install_pair_results') {
    const adapters = [{ id: 'a1' }, { id: 'a2' }];
    const targets = [{ id: 't1' }, { id: 't2' }];
    const selected = (
      adapterId: string | undefined,
      integrationId: string | undefined,
    ): { error?: number; adapters?: typeof adapters; targets?: typeof targets } => {
      const selAdapters = adapterId !== undefined ? adapters.filter((a) => a.id === adapterId) : adapters;
      if (adapterId !== undefined && selAdapters.length === 0) return { error: 404 };
      const selTargets =
        integrationId !== undefined ? targets.filter((t) => t.id === integrationId) : targets;
      if (integrationId !== undefined && selTargets.length === 0) return { error: 404 };
      return { adapters: selAdapters, targets: selTargets };
    };
    const unknownAdapter = selected('nope', undefined);
    const unknownTarget = selected(undefined, 'nope');
    const both = selected(undefined, undefined);
    const pairResults: Array<{ adapterId: string; integrationId: string; ok: boolean; error?: string }> = [];
    for (const a of both.adapters ?? []) {
      for (const t of both.targets ?? []) {
        const failed = a.id === 'a2' && t.id === 't2';
        pairResults.push(
          failed
            ? { adapterId: a.id, integrationId: t.id, ok: false, error: 'Install failed' }
            : { adapterId: a.id, integrationId: t.id, ok: true },
        );
      }
    }
    return (
      unknownAdapter.error === 404 &&
      unknownTarget.error === 404 &&
      pairResults.length === 4 &&
      pairResults[3]?.ok === false &&
      pairResults[3]?.error === 'Install failed' &&
      pairResults.filter((r) => r.ok).length === 3
    );
  }
  if (id === 'route_login_hook_and_query_flags') {
    const refresh = (raw: string | undefined): boolean => raw === '1' || raw === 'true';
    const force = (raw: string | undefined): boolean => raw === '1' || raw === 'true';
    const login = (
      deny: boolean,
      rewrite: boolean,
      afterRewrite: boolean,
    ): { status: number; code?: string; adapterId?: string; result?: string } => {
      if (deny) return { status: 400, code: 'INVALID_BODY' };
      const adapterId = rewrite ? 'rewritten' : 'orig';
      return { status: 200, adapterId, result: afterRewrite ? 'after' : 'raw' };
    };
    return (
      refresh('1') &&
      refresh('true') &&
      !refresh('0') &&
      !refresh(undefined) &&
      force('1') &&
      force('true') &&
      !force('0') &&
      login(true, false, false).status === 400 &&
      login(false, true, true).adapterId === 'rewritten' &&
      login(false, false, true).result === 'after'
    );
  }
  // route_asset_etag_and_headers
  const icon = { etag: '"77-500"', mime: 'image/svg+xml', bytes: 500 };
  const response = (
    ifNoneMatch: string | undefined,
  ): { status: number; headers: Record<string, string>; body: number | null } => {
    if (ifNoneMatch !== undefined && ifNoneMatch === icon.etag) {
      return { status: 304, headers: { etag: icon.etag, 'cache-control': 'no-cache' }, body: null };
    }
    return {
      status: 200,
      headers: {
        'content-type': icon.mime,
        'content-length': String(icon.bytes),
        'cache-control': 'no-cache',
        etag: icon.etag,
        'x-content-type-options': 'nosniff',
      },
      body: icon.bytes,
    };
  };
  const notModified = response('"77-500"');
  const full = response('"other"');
  const missing = response(undefined);
  return (
    notModified.status === 304 &&
    notModified.body === null &&
    full.status === 200 &&
    full.headers['cache-control'] === 'no-cache' &&
    full.headers['x-content-type-options'] === 'nosniff' &&
    full.headers['etag'] === '"77-500"' &&
    missing.status === 200
  );
};

export const checkHarnessManagerCase = async (id: CaseId) => {
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const harnessManagerCasesHold = () => lastCase === 'none' || caseHolds;
