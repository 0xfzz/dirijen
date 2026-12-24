/**
 * MODELED — mirrors `packages/exec/src/adapter-loader.ts` (`isAdapter`,
 * `isExecSpec`, `toAdapter`, `resolveAdapterExports`,
 * `invalidAdapterExportMessage`). The module imports `@dirijen/platform`,
 * whose `node:fs`/`node:crypto` imports TLA-ts cannot load, so the export
 * convention and factory-fallback rules are reproduced here.
 *
 * State: `moduleCase` selects a module export shape; `settingsMode` selects
 * whether `resolveAdapterExports` receives `settings`.
 * Bounds: 19 module shapes, settings omitted or provided.
 * No constraints or symmetry reductions.
 * Exclusions: module import/containment (`module-loader.tla.ts`), real
 * `defineExecAdapter` spec validation and `createCtx` construction, invalid
 * exec specs whose conversion throws outside the factory try/catch, caller
 * error-taxonomy wrapping.
 */
type SettingsMode = 'omitted' | 'provided';

type ModuleCase =
  | 'factory_direct_adapter'
  | 'factory_exec_spec'
  | 'factory_mixed_array'
  | 'factory_empty_array_default_adapter'
  | 'factory_invalid_default_adapter'
  | 'factory_invalid_default_function_adapter'
  | 'factory_direct_adapter_default_function'
  | 'factory_throws_default_adapter'
  | 'factory_invalid_default_function_throws'
  | 'no_factory_default_adapter'
  | 'no_factory_default_exec_spec'
  | 'no_factory_default_mixed_array'
  | 'no_factory_default_invalid'
  | 'no_factory_default_function_adapter'
  | 'factory_invalid_default_invalid'
  | 'factory_invalid_default_function_invalid'
  | 'factory_invalid_empty_id_default_adapter'
  | 'factory_invalid_missing_run_default_adapter'
  | 'no_exports';

type CallArg = 'not_called' | 'no_args' | 'provided';

interface ModeledAdapter {
  readonly id: string;
  readonly source: 'direct' | 'exec';
}

interface ResolutionResult {
  readonly ok: boolean;
  readonly reason: 'ok' | 'factory-failed' | 'no-adapters';
  readonly cause: 'none' | 'factory_throw' | 'default_throw';
  readonly adapters: readonly ModeledAdapter[];
  readonly invalidCount: number;
  readonly exportedTags: readonly string[];
  readonly factoryCalls: number;
  readonly defaultCalls: number;
  readonly factoryArg: CallArg;
  readonly defaultArg: CallArg;
}

interface CaseData {
  readonly createAdapter: unknown;
  readonly default: unknown;
}

interface InvokeOutcome {
  readonly threw: boolean;
  readonly value: unknown;
  readonly arg: CallArg;
}

const SETTINGS = { setting: 'on' };

const directAdapter = (id: string) => ({ id, run: () => undefined });

const ADAPTER_A = directAdapter('adapter-a');
const ADAPTER_B = directAdapter('adapter-b');
const INVALID_OBJECT = { id: 'invalid-obj' };
const INVALID_EMPTY_ID = { id: '   ', run: () => undefined };
const INVALID_MISSING_RUN = { id: 'missing-run' };
const INVALID_FALLBACK = { id: 'invalid-fallback' };
const INVALID_PRIMITIVE = 42;
const EXEC_SPEC_1 = { id: 'exec-spec', launch: { argv: ['tool'] }, rules: [] };

const throwsFactory = () => {
  throw new Error('factory boom');
};

const throwsDefault = () => {
  throw new Error('default boom');
};

let moduleCase: ModuleCase = 'factory_direct_adapter';
let settingsMode: SettingsMode = 'omitted';

export const chooseModuleCase = (next: ModuleCase) => {
  moduleCase = next;
};

export const chooseSettingsMode = (next: SettingsMode) => {
  settingsMode = next;
};

function caseDataFor(selected: ModuleCase): CaseData {
  if (selected === 'factory_direct_adapter') {
    return { createAdapter: () => ADAPTER_A, default: ADAPTER_B };
  }
  if (selected === 'factory_exec_spec') {
    return { createAdapter: () => EXEC_SPEC_1, default: ADAPTER_A };
  }
  if (selected === 'factory_mixed_array') {
    return { createAdapter: () => [ADAPTER_A, INVALID_OBJECT, EXEC_SPEC_1], default: ADAPTER_B };
  }
  if (selected === 'factory_empty_array_default_adapter') {
    return { createAdapter: () => [], default: ADAPTER_A };
  }
  if (selected === 'factory_invalid_default_adapter') {
    return { createAdapter: () => INVALID_OBJECT, default: ADAPTER_A };
  }
  if (selected === 'factory_invalid_default_function_adapter') {
    return { createAdapter: () => INVALID_OBJECT, default: () => ADAPTER_A };
  }
  if (selected === 'factory_direct_adapter_default_function') {
    return { createAdapter: () => ADAPTER_A, default: () => ADAPTER_B };
  }
  if (selected === 'factory_throws_default_adapter') {
    return { createAdapter: throwsFactory, default: ADAPTER_A };
  }
  if (selected === 'factory_invalid_default_function_throws') {
    return { createAdapter: () => INVALID_OBJECT, default: throwsDefault };
  }
  if (selected === 'no_factory_default_adapter') {
    return { createAdapter: undefined, default: ADAPTER_A };
  }
  if (selected === 'no_factory_default_exec_spec') {
    return { createAdapter: undefined, default: EXEC_SPEC_1 };
  }
  if (selected === 'no_factory_default_mixed_array') {
    return {
      createAdapter: undefined,
      default: [ADAPTER_A, INVALID_OBJECT, EXEC_SPEC_1],
    };
  }
  if (selected === 'no_factory_default_invalid') {
    return { createAdapter: undefined, default: INVALID_OBJECT };
  }
  if (selected === 'no_factory_default_function_adapter') {
    return { createAdapter: undefined, default: () => ADAPTER_B };
  }
  if (selected === 'factory_invalid_default_invalid') {
    return { createAdapter: () => INVALID_OBJECT, default: INVALID_PRIMITIVE };
  }
  if (selected === 'factory_invalid_default_function_invalid') {
    return { createAdapter: () => INVALID_OBJECT, default: () => INVALID_FALLBACK };
  }
  if (selected === 'factory_invalid_empty_id_default_adapter') {
    return { createAdapter: () => INVALID_EMPTY_ID, default: ADAPTER_A };
  }
  if (selected === 'factory_invalid_missing_run_default_adapter') {
    return { createAdapter: () => INVALID_MISSING_RUN, default: ADAPTER_A };
  }
  return { createAdapter: undefined, default: undefined };
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
}

function isAdapterModeled(value: unknown): boolean {
  const record = recordOf(value);
  if (record === undefined) return false;
  const id = record['id'];
  return typeof id === 'string' && id.trim() !== '' && typeof record['run'] === 'function';
}

function isExecSpecModeled(value: unknown): boolean {
  const record = recordOf(value);
  return record !== undefined && 'launch' in record && 'rules' in record;
}

function toAdapterModeled(value: unknown): ModeledAdapter | null {
  if (isAdapterModeled(value)) {
    const record = recordOf(value);
    const id = record === undefined ? undefined : record['id'];
    if (typeof id !== 'string') return null;
    return { id, source: 'direct' };
  }
  if (isExecSpecModeled(value)) {
    const record = recordOf(value);
    const id = record === undefined ? undefined : record['id'];
    if (typeof id !== 'string') return null;
    return { id, source: 'exec' };
  }
  return null;
}

function tagOf(value: unknown): string {
  if (value === undefined) return 'undefined';
  const record = recordOf(value);
  if (record === undefined) return typeof value === 'number' ? 'primitive' : 'other';
  const id = record['id'];
  if (typeof id !== 'string') return 'record-without-id';
  return id.trim() === '' ? 'empty-id' : id;
}

function toList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [value];
}

function invoke(factory: unknown, settings: SettingsMode): InvokeOutcome {
  const arg: CallArg = settings === 'provided' ? 'provided' : 'no_args';
  try {
    const value =
      settings === 'provided'
        ? (factory as (settingsArg: Record<string, unknown>) => unknown)(SETTINGS)
        : (factory as () => unknown)();
    return { threw: false, value, arg };
  } catch {
    return { threw: true, value: undefined, arg };
  }
}

interface Conversion {
  readonly adapters: readonly ModeledAdapter[];
  readonly invalid: readonly unknown[];
}

function convert(values: readonly unknown[]): Conversion {
  const adapters: ModeledAdapter[] = [];
  const invalid: unknown[] = [];
  for (const item of values) {
    const adapter = toAdapterModeled(item);
    if (adapter === null) invalid.push(item);
    else adapters.push(adapter);
  }
  return { adapters, invalid };
}

function exportTags(values: readonly unknown[]): string[] {
  const tags: string[] = [];
  for (const value of values) tags.push(tagOf(value));
  return tags;
}

function resolveModeled(data: CaseData, settings: SettingsMode): ResolutionResult {
  let factoryValues: unknown[] = [];
  let factoryCalls = 0;
  let defaultCalls = 0;
  let factoryArg: CallArg = 'not_called';
  let defaultArg: CallArg = 'not_called';

  if (typeof data.createAdapter === 'function') {
    factoryCalls = 1;
    const outcome = invoke(data.createAdapter, settings);
    factoryArg = outcome.arg;
    if (outcome.threw) {
      return {
        ok: false,
        reason: 'factory-failed',
        cause: 'factory_throw',
        adapters: [],
        invalidCount: 0,
        exportedTags: [],
        factoryCalls,
        defaultCalls,
        factoryArg,
        defaultArg,
      };
    }
    factoryValues = toList(outcome.value);
  }

  let converted = convert(factoryValues);
  let exported: unknown[] = [...factoryValues];
  if (converted.adapters.length === 0) {
    let fallbackValue: unknown;
    if (typeof data.default === 'function') {
      defaultCalls = 1;
      const outcome = invoke(data.default, settings);
      defaultArg = outcome.arg;
      if (outcome.threw) {
        return {
          ok: false,
          reason: 'factory-failed',
          cause: 'default_throw',
          adapters: [],
          invalidCount: 0,
          exportedTags: [],
          factoryCalls,
          defaultCalls,
          factoryArg,
          defaultArg,
        };
      }
      fallbackValue = outcome.value;
    } else {
      fallbackValue = data.default;
    }
    const fallbackValues = toList(fallbackValue);
    exported = [...exported, ...fallbackValues];
    converted = convert(fallbackValues);
  }

  if (converted.adapters.length === 0) {
    return {
      ok: false,
      reason: 'no-adapters',
      cause: 'none',
      adapters: [],
      invalidCount: converted.invalid.length,
      exportedTags: exportTags(exported),
      factoryCalls,
      defaultCalls,
      factoryArg,
      defaultArg,
    };
  }
  return {
    ok: true,
    reason: 'ok',
    cause: 'none',
    adapters: converted.adapters,
    invalidCount: converted.invalid.length,
    exportedTags: exportTags(exported),
    factoryCalls,
    defaultCalls,
    factoryArg,
    defaultArg,
  };
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function adapterKey(adapter: ModeledAdapter): string {
  return `${adapter.id}:${adapter.source}`;
}

function adapterKeys(adapters: readonly ModeledAdapter[]): string[] {
  const keys: string[] = [];
  for (const adapter of adapters) keys.push(adapterKey(adapter));
  return keys;
}

function issueForbiddenMessage(label: string): string {
  return `${label}: export createAdapter(), or a default adapter / exec spec (or an array of them)`;
}

const current = () => resolveModeled(caseDataFor(moduleCase), settingsMode);

export const settingsAreForwardedOnlyWhenProvided = () => {
  const result = current();
  const expected: CallArg = settingsMode === 'provided' ? 'provided' : 'no_args';
  if (result.factoryCalls > 0 && result.factoryArg !== expected) return false;
  if (result.defaultCalls > 0 && result.defaultArg !== expected) return false;
  if (result.factoryCalls === 0 && result.factoryArg !== 'not_called') return false;
  if (result.defaultCalls === 0 && result.defaultArg !== 'not_called') return false;
  return true;
};

export const factoryFailuresReturnFactoryFailedWithoutFallback = () => {
  const result = current();
  if (moduleCase === 'factory_throws_default_adapter') {
    return (
      result.ok === false &&
      result.reason === 'factory-failed' &&
      result.cause === 'factory_throw' &&
      result.adapters.length === 0 &&
      result.factoryCalls === 1 &&
      result.defaultCalls === 0
    );
  }
  if (moduleCase === 'factory_invalid_default_function_throws') {
    return (
      result.ok === false &&
      result.reason === 'factory-failed' &&
      result.cause === 'default_throw' &&
      result.adapters.length === 0 &&
      result.factoryCalls === 1 &&
      result.defaultCalls === 1
    );
  }
  return result.reason !== 'factory-failed';
};

export const factoryAdaptersSuppressDefaultFallback = () => {
  const result = current();
  if (moduleCase === 'factory_direct_adapter') {
    return (
      result.ok &&
      result.defaultCalls === 0 &&
      sameStrings(adapterKeys(result.adapters), ['adapter-a:direct'])
    );
  }
  if (moduleCase === 'factory_exec_spec') {
    return (
      result.ok && result.defaultCalls === 0 && sameStrings(adapterKeys(result.adapters), ['exec-spec:exec'])
    );
  }
  if (moduleCase === 'factory_mixed_array') {
    return (
      result.ok &&
      result.defaultCalls === 0 &&
      result.invalidCount === 1 &&
      sameStrings(adapterKeys(result.adapters), ['adapter-a:direct', 'exec-spec:exec'])
    );
  }
  if (moduleCase === 'factory_direct_adapter_default_function') {
    return (
      result.ok &&
      result.defaultCalls === 0 &&
      sameStrings(adapterKeys(result.adapters), ['adapter-a:direct'])
    );
  }
  return true;
};

export const invalidFactoryFallsBackToDefaultExport = () => {
  const result = current();
  if (moduleCase === 'factory_invalid_default_adapter') {
    return (
      result.ok &&
      sameStrings(adapterKeys(result.adapters), ['adapter-a:direct']) &&
      result.invalidCount === 0 &&
      result.defaultCalls === 0 &&
      sameStrings(result.exportedTags, ['invalid-obj', 'adapter-a'])
    );
  }
  if (moduleCase === 'factory_invalid_default_function_adapter') {
    return (
      result.ok &&
      sameStrings(adapterKeys(result.adapters), ['adapter-a:direct']) &&
      result.defaultCalls === 1 &&
      sameStrings(result.exportedTags, ['invalid-obj', 'adapter-a'])
    );
  }
  if (moduleCase === 'factory_empty_array_default_adapter') {
    return (
      result.ok &&
      sameStrings(adapterKeys(result.adapters), ['adapter-a:direct']) &&
      result.factoryCalls === 1 &&
      result.defaultCalls === 0 &&
      sameStrings(result.exportedTags, ['adapter-a'])
    );
  }
  if (
    moduleCase === 'factory_invalid_empty_id_default_adapter' ||
    moduleCase === 'factory_invalid_missing_run_default_adapter'
  ) {
    return result.ok && sameStrings(adapterKeys(result.adapters), ['adapter-a:direct']);
  }
  return true;
};

export const noFactoryResolvesDefaultExport = () => {
  const result = current();
  if (moduleCase === 'no_factory_default_adapter') {
    return result.ok && sameStrings(adapterKeys(result.adapters), ['adapter-a:direct']);
  }
  if (moduleCase === 'no_factory_default_exec_spec') {
    return result.ok && sameStrings(adapterKeys(result.adapters), ['exec-spec:exec']);
  }
  if (moduleCase === 'no_factory_default_function_adapter') {
    return (
      result.ok &&
      sameStrings(adapterKeys(result.adapters), ['adapter-b:direct']) &&
      result.defaultCalls === 1 &&
      result.factoryCalls === 0
    );
  }
  if (moduleCase === 'no_factory_default_mixed_array') {
    return (
      result.ok &&
      result.invalidCount === 1 &&
      sameStrings(adapterKeys(result.adapters), ['adapter-a:direct', 'exec-spec:exec'])
    );
  }
  return true;
};

export const noUsableAdapterReturnsExportedListInOrder = () => {
  const result = current();
  if (result.reason !== 'no-adapters') return result.ok || result.reason === 'factory-failed';
  if (moduleCase === 'no_factory_default_invalid') {
    return !result.ok && sameStrings(result.exportedTags, ['invalid-obj']);
  }
  if (moduleCase === 'factory_invalid_default_invalid') {
    return !result.ok && sameStrings(result.exportedTags, ['invalid-obj', 'primitive']);
  }
  if (moduleCase === 'factory_invalid_default_function_invalid') {
    return !result.ok && sameStrings(result.exportedTags, ['invalid-obj', 'invalid-fallback']);
  }
  if (moduleCase === 'no_exports') {
    return !result.ok && sameStrings(result.exportedTags, ['undefined']);
  }
  return result.adapters.length === 0;
};

export const okOrFailureShapeIsExclusive = () => {
  const result = current();
  if (result.ok) {
    return result.reason === 'ok' && result.adapters.length > 0 && result.cause === 'none';
  }
  if (result.reason === 'no-adapters') {
    return result.adapters.length === 0 && result.cause === 'none';
  }
  return result.adapters.length === 0 && result.cause !== 'none';
};

export const noAdapterErrorMessageCoversBothConventions = () => {
  const message = issueForbiddenMessage('adapter');
  return (
    message.startsWith('adapter:') &&
    message.includes('createAdapter()') &&
    message.includes('default adapter') &&
    message.includes('exec spec')
  );
};
