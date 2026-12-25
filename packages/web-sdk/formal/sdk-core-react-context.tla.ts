/**
 * DIRECT — exercises `packages/web-sdk/src/client/plugins/react-context.ts`'s
 * extracted pure bindings policy in `src/client/plugins/react-bindings-policy.ts`:
 * plugin-SDK wrapping gate, required-context error, host-store selection cache
 * stability, plugin storage decode/write fallback, extension-context argument
 * detection, and capability-scope merging.
 *
 * State: `lastCase` selects one of 6 binding scenarios; `caseHolds` records the
 * evaluated result (one-time evaluation from the initial state).
 * Bounds: fixed literal snapshots/scopes/raw values.
 * Properties: only undefined/null skip plugin wrapping; missing plugin context
 * throws the exact provider error; selector results keep the previous cached
 * value reference when `isEqual`, replace it otherwise; storage fallback uses
 * defaults for absent/invalid values and resolves functional updaters against
 * the decoded base; extension context args count only when present; extra scope
 * merges over ambient scope while omitting it preserves identity.
 * Exclusions: React hooks/providers/DOM (`<PluginProvider>`, `useSyncExternalStore`
 * wiring, JSX render calls), actual React state batching; these are thin
 * bindings over the modeled policy.
 */

import type { ClientPluginSdk } from '../src/client/plugins/context.ts';
import {
  decodePluginStorageValue,
  extensionContributionsUseContext,
  initialHostStoreSelectionCache,
  PLUGIN_CONTEXT_ERROR,
  requirePluginContext,
  resolveCapabilityScope,
  resolveClientRuntime,
  resolvePluginStorageNextValue,
  selectHostStoreCached,
  shouldWrapWithPluginSdk,
} from '../src/client/plugins/react-bindings-policy.ts';
import type { ScopeSnapshot } from '../src/client/plugins/scope-tree.ts';

type CaseId =
  | 'wrap_gate'
  | 'require_context'
  | 'host_selection_cache'
  | 'storage_decode_write'
  | 'extension_context_detect'
  | 'capability_scope_merge'
  | 'runtime_resolution';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const evaluate = (id: CaseId): boolean => {
  if (id === 'wrap_gate') {
    return (
      shouldWrapWithPluginSdk(undefined) === false &&
      shouldWrapWithPluginSdk(null) === false &&
      shouldWrapWithPluginSdk({}) === true &&
      shouldWrapWithPluginSdk(0) === true &&
      shouldWrapWithPluginSdk('') === true
    );
  }
  if (id === 'require_context') {
    let threwMessage = '';
    try {
      requirePluginContext(null);
    } catch (error) {
      threwMessage = error instanceof Error ? error.message : '';
    }
    const fakeSdk = { marker: true } as unknown as ClientPluginSdk;
    return (
      PLUGIN_CONTEXT_ERROR === 'usePluginContext must be used inside <PluginProvider>' &&
      threwMessage === PLUGIN_CONTEXT_ERROR &&
      requirePluginContext(fakeSdk) === fakeSdk
    );
  }
  if (id === 'host_selection_cache') {
    const raw = { value: 5, other: 1 };
    const initial = initialHostStoreSelectionCache<number>();
    const first = selectHostStoreCached(
      raw,
      (state) => state.value,
      (a, b) => a === b,
      initial,
    );
    const second = selectHostStoreCached(
      { value: 5 },
      (state) => state.value,
      (a, b) => a === b,
      first,
    );
    const third = selectHostStoreCached(
      { value: 6 },
      (state) => state.value,
      (a, b) => a === b,
      second,
    );
    const raw2 = { value: undefined };
    const undef = selectHostStoreCached(raw2, (state) => state.value, Object.is, third);
    const undefAgain = selectHostStoreCached(raw2, (state) => state.value, Object.is, undef);
    const passThrough = selectHostStoreCached(
      raw,
      undefined,
      Object.is,
      initialHostStoreSelectionCache<typeof raw>(),
    );
    const customEqual = selectHostStoreCached(
      { value: 7 },
      (state) => state.value,
      (a, b) => Math.abs(a - b) <= 2,
      third,
    );
    return (
      initial.hasValue === false &&
      first.hasValue === true &&
      first.value === 5 &&
      second === first &&
      third !== second &&
      third.value === 6 &&
      undef.hasValue === true &&
      undef.value === undefined &&
      undefAgain === undef &&
      (passThrough.value as typeof raw) === raw &&
      customEqual === third &&
      customEqual.value === 6
    );
  }
  if (id === 'storage_decode_write') {
    const defaultValue = 'default';
    const normalize = (raw: unknown): string | undefined =>
      typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined;
    return (
      decodePluginStorageValue(undefined, defaultValue, normalize) === 'default' &&
      decodePluginStorageValue('', defaultValue, normalize) === 'default' &&
      decodePluginStorageValue('  ok  ', defaultValue, normalize) === 'ok' &&
      decodePluginStorageValue(null, defaultValue, normalize) === 'default' &&
      resolvePluginStorageNextValue('next', 'base') === 'next' &&
      resolvePluginStorageNextValue((prev) => `${prev}!`, 'base') === 'base!' &&
      resolvePluginStorageNextValue((prev) => `${prev}?`, 'x') === 'x?'
    );
  }
  if (id === 'extension_context_detect') {
    return (
      extensionContributionsUseContext([]) === false &&
      extensionContributionsUseContext([undefined]) === false &&
      extensionContributionsUseContext([null]) === true &&
      extensionContributionsUseContext([0]) === true &&
      extensionContributionsUseContext(['x']) === true
    );
  }
  if (id === 'runtime_resolution') {
    const ambient = { marker: 'ambient' };
    const fallback = { marker: 'fallback' };
    const other = { marker: 'other-ambient' };
    return (
      resolveClientRuntime(ambient, fallback) === ambient &&
      resolveClientRuntime(null, fallback) === fallback &&
      resolveClientRuntime(undefined, fallback) === fallback &&
      resolveClientRuntime(other, fallback) === other &&
      resolveClientRuntime(ambient, fallback) !== resolveClientRuntime(other, fallback)
    );
  }
  const ambient: ScopeSnapshot = { workspaceId: 'w1', sessionId: 's1', paneId: 'p1' };
  const merged = resolveCapabilityScope(ambient, { sessionId: 's2', surface: 'composer' });
  const same = resolveCapabilityScope(ambient, undefined);
  const emptyExtra = resolveCapabilityScope(ambient, {});
  return (
    same === ambient &&
    emptyExtra.workspaceId === 'w1' &&
    merged !== ambient &&
    merged.workspaceId === 'w1' &&
    merged.paneId === 'p1' &&
    merged.sessionId === 's2' &&
    merged.surface === 'composer'
  );
};

export const checkReactBindingCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluate(id);
};

export const reactBindingCasesHold = () => lastCase === 'none' || caseHolds;
