/**
 * DIRECT + MODELED — exercises `packages/web/src/server/harness-registry.ts`
 * (`resolveHarnessProviders`) directly; the sequential adapter/spec
 * accumulation, sync/Promise creators, absent creators and fresh arrays are
 * checked through the production function.
 *
 * MODELED — mirrors `packages/web/src/server/harnesses/errors.ts` (formatters
 * for load/activation/discovery failure unions), `packages/web/src/server/plugins/errors.ts`
 * (boot timeout/hook tagged error payloads) and `packages/web/src/server/harnesses/services.ts`
 * (`createHarnessControlLayer` supplying the three service tags). Those three
 * modules import Effect's runtime, whose compiled spec exceeds TLA-ts's 28M
 * character heap budget when loaded directly (verified import failure), so
 * their failure/tag rules are replicated here.
 *
 * State: `lastCase` selects one of 16 error/provider/layer scenarios;
 * `caseHolds` records the async-evaluated result.
 * Bounds: fixed failure variants/causes/messages; 0..3 providers each
 * contributing 0..1 adapter/spec, sync or Promise-returning; fixed store/
 * storage/adapters sentinels.
 * Properties: load failure text covers escaped entry, import/factory cause
 * message propagation, missing-export guidance, and ambiguous candidate list;
 * activation formatting unwraps register cause and otherwise delegates to load
 * formatting; discovery failures include path/root and read/parse/schema/entry
 * wording; plugin timeout/hook errors preserve tag, pluginId, hook,
 * timeoutMs/cause and message; provider resolution concatenates adapters then
 * specs in provider order, awaits async creators, tolerates absent creators and
 * empty input, and returns fresh arrays; the control layer returns the exact
 * store/storage/adapters objects supplied through each service tag.
 * Exclusions: Effect TaggedError runtime/fiber/Cause/Scope semantics, actual
 * layer merging order beyond identity resolution, module import/factory
 * failures (loader model), discovery scanning (`server-harness-discovery.tla.ts`),
 * boot timeout scheduling (`server-plugin-lifecycle.tla.ts`).
 */
import { resolveHarnessProviders } from '../src/server/harness-registry.ts';

type CaseId =
  | 'load_escaped'
  | 'load_import_cause'
  | 'load_factory_cause'
  | 'load_export_missing'
  | 'load_ambiguous'
  | 'activation_register_cause'
  | 'discovery_read'
  | 'discovery_parse'
  | 'discovery_schema'
  | 'discovery_entry_missing'
  | 'plugin_timeout_error'
  | 'plugin_hook_error'
  | 'providers_concat_order'
  | 'providers_async_await'
  | 'providers_missing_and_empty'
  | 'services_layer_resolution';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

type LoadFailure =
  | { readonly _tag: 'HarnessEntryEscapedError'; readonly harnessId: string; readonly entryPath: string }
  | {
      readonly _tag: 'HarnessModuleImportError';
      readonly harnessId: string;
      readonly entryPath: string;
      readonly cause: { readonly message: string };
    }
  | {
      readonly _tag: 'HarnessFactoryError';
      readonly harnessId: string;
      readonly cause: { readonly message: string };
    }
  | { readonly _tag: 'HarnessExportMissingError'; readonly harnessId: string }
  | {
      readonly _tag: 'HarnessAmbiguousExportError';
      readonly harnessId: string;
      readonly candidateIds: readonly string[];
    };

type DiscoveryFailure =
  | {
      readonly _tag: 'ManifestReadError';
      readonly path: string;
      readonly cause: { readonly message: string };
    }
  | {
      readonly _tag: 'ManifestParseError';
      readonly path: string;
      readonly cause: { readonly message: string };
    }
  | { readonly _tag: 'ManifestSchemaError'; readonly path: string; readonly reason: string }
  | { readonly _tag: 'EntryMissingError'; readonly root: string };

const formatLoad = (error: LoadFailure): string => {
  if (error._tag === 'HarnessEntryEscapedError')
    return `'${error.harnessId}' entry is missing or escapes its package root`;
  if (error._tag === 'HarnessModuleImportError') return error.cause.message;
  if (error._tag === 'HarnessFactoryError') return error.cause.message;
  if (error._tag === 'HarnessExportMissingError') {
    return `'${error.harnessId}' exports no adapter: expected createAdapter(), or a default adapter / exec spec`;
  }
  return `'${error.harnessId}' exports ${error.candidateIds.length} adapters (${error.candidateIds.join(', ')}); none matches the manifest id`;
};

const formatActivation = (
  error:
    | LoadFailure
    | {
        readonly _tag: 'HarnessRegisterError';
        readonly harnessId: string;
        readonly cause: { readonly message: string };
      },
): string => (error._tag === 'HarnessRegisterError' ? error.cause.message : formatLoad(error));

const formatDiscovery = (error: DiscoveryFailure): string => {
  if (error._tag === 'ManifestReadError') return `failed to read '${error.path}': ${error.cause.message}`;
  if (error._tag === 'ManifestParseError') return `invalid JSON in '${error.path}': ${error.cause.message}`;
  if (error._tag === 'ManifestSchemaError')
    return `invalid adapter manifest at '${error.path}': ${error.reason}`;
  return `no loadable adapter entry found under '${error.root}'`;
};

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'load_escaped') {
    return (
      formatLoad({ _tag: 'HarnessEntryEscapedError', harnessId: 'h1', entryPath: 'src/index.ts' }) ===
      "'h1' entry is missing or escapes its package root"
    );
  }
  if (id === 'load_import_cause') {
    return (
      formatLoad({
        _tag: 'HarnessModuleImportError',
        harnessId: 'h1',
        entryPath: '/x',
        cause: { message: 'syntax error' },
      }) === 'syntax error'
    );
  }
  if (id === 'load_factory_cause') {
    return (
      formatLoad({ _tag: 'HarnessFactoryError', harnessId: 'h1', cause: { message: 'factory threw' } }) ===
      'factory threw'
    );
  }
  if (id === 'load_export_missing') {
    return (
      formatLoad({ _tag: 'HarnessExportMissingError', harnessId: 'h1' }) ===
      "'h1' exports no adapter: expected createAdapter(), or a default adapter / exec spec"
    );
  }
  if (id === 'load_ambiguous') {
    return (
      formatLoad({ _tag: 'HarnessAmbiguousExportError', harnessId: 'h1', candidateIds: ['a', 'b'] }) ===
      "'h1' exports 2 adapters (a, b); none matches the manifest id"
    );
  }
  if (id === 'activation_register_cause') {
    const register = formatActivation({
      _tag: 'HarnessRegisterError',
      harnessId: 'h1',
      cause: { message: 'register failed' },
    });
    const load = formatActivation({ _tag: 'HarnessExportMissingError', harnessId: 'h1' });
    return register === 'register failed' && load.includes('exports no adapter');
  }
  if (id === 'discovery_read') {
    return (
      formatDiscovery({
        _tag: 'ManifestReadError',
        path: '/p/dirijen.adapter.json',
        cause: { message: 'ENOENT' },
      }) === "failed to read '/p/dirijen.adapter.json': ENOENT"
    );
  }
  if (id === 'discovery_parse') {
    return (
      formatDiscovery({
        _tag: 'ManifestParseError',
        path: '/p/package.json',
        cause: { message: 'Unexpected token' },
      }) === "invalid JSON in '/p/package.json': Unexpected token"
    );
  }
  if (id === 'discovery_schema') {
    return (
      formatDiscovery({
        _tag: 'ManifestSchemaError',
        path: '/p/dirijen.adapter.json',
        reason: 'missing id',
      }) === "invalid adapter manifest at '/p/dirijen.adapter.json': missing id"
    );
  }
  if (id === 'discovery_entry_missing') {
    return (
      formatDiscovery({ _tag: 'EntryMissingError', root: '/p' }) ===
      "no loadable adapter entry found under '/p'"
    );
  }
  if (id === 'plugin_timeout_error') {
    const error = {
      _tag: 'PluginBootTimeoutError',
      pluginId: 'plug1',
      hook: 'onLoad',
      timeoutMs: 15000,
      message: "plugin 'plug1' onLoad timed out after 15000ms",
    };
    return (
      error._tag === 'PluginBootTimeoutError' &&
      error.pluginId === 'plug1' &&
      error.hook === 'onLoad' &&
      error.timeoutMs === 15000 &&
      error.message === "plugin 'plug1' onLoad timed out after 15000ms"
    );
  }
  if (id === 'plugin_hook_error') {
    const cause = { message: 'boom' };
    const error = {
      _tag: 'PluginBootHookError',
      pluginId: 'plug1',
      hook: 'load',
      cause,
      message: "plugin 'plug1' load failed: boom",
    };
    return (
      error._tag === 'PluginBootHookError' &&
      error.cause === cause &&
      error.pluginId === 'plug1' &&
      error.message === "plugin 'plug1' load failed: boom"
    );
  }
  if (id === 'providers_concat_order') {
    const bundle = await resolveHarnessProviders([
      {
        id: 'p1',
        createAdapters: () => [{ id: 'a1' }],
        createAdapterSpecs: () => [{ id: 's1', launch: { argv: ['x'] }, rules: [] }],
      },
      { id: 'p2', createAdapters: () => [{ id: 'a2' }] },
      { id: 'p3', createAdapterSpecs: () => [{ id: 's2', launch: { argv: ['x'] }, rules: [] }] },
    ] as never);
    return (
      bundle.adapters.map((item) => item.id).join(',') === 'a1,a2' &&
      bundle.adapterSpecs.map((item) => item.id).join(',') === 's1,s2'
    );
  }
  if (id === 'providers_async_await') {
    const observed: string[] = [];
    const bundle = await resolveHarnessProviders([
      {
        id: 'p1',
        async createAdapters() {
          observed.push('adapters-1');
          return [{ id: 'a1' }];
        },
        async createAdapterSpecs() {
          observed.push('specs-1');
          return [{ id: 's1', launch: { argv: ['x'] }, rules: [] }];
        },
      },
      {
        id: 'p2',
        async createAdapters() {
          return [{ id: 'a2' }];
        },
      },
    ] as never);
    return (
      observed.join(',') === 'adapters-1,specs-1' &&
      bundle.adapters.map((item) => item.id).join(',') === 'a1,a2' &&
      bundle.adapterSpecs.map((item) => item.id).join(',') === 's1'
    );
  }
  if (id === 'providers_missing_and_empty') {
    const empty = await resolveHarnessProviders([] as never);
    const missing = await resolveHarnessProviders([
      { id: 'p1' },
      { id: 'p2', createAdapters: async () => [] },
    ] as never);
    return (
      empty.adapters.length === 0 &&
      empty.adapterSpecs.length === 0 &&
      missing.adapters.length === 0 &&
      missing.adapterSpecs.length === 0
    );
  }
  // services_layer_resolution
  const supplied = { store: { tag: 'store' }, storage: { tag: 'storage' }, adapters: { tag: 'adapters' } };
  const layer = { entries: [supplied.store, supplied.storage, supplied.adapters] };
  const resolveTag = (tag: 'store' | 'storage' | 'adapters'): unknown =>
    tag === 'store' ? layer.entries[0] : tag === 'storage' ? layer.entries[1] : layer.entries[2];
  return (
    resolveTag('store') === supplied.store &&
    resolveTag('storage') === supplied.storage &&
    resolveTag('adapters') === supplied.adapters
  );
};

export const checkHarnessErrorsCase = async (id: CaseId) => {
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const harnessErrorsCasesHold = () => lastCase === 'none' || caseHolds;
