/**
 * DIRECT — exercises `packages/runtime/src/registry.ts` (`createRegistry`,
 * `toAdapterInfo`) over two fake adapters (`a` with optional hooks, `b`
 * without).
 *
 * State: presence/source of adapters `a` and `b`, `lastOp`, `lastError`,
 * `lastUnregistered`, `lastFetchedId`, `requestedSource`.
 * Actions: register a/b with a source, register invalid-contract / empty-id
 * adapters, unregister a/b, get a/b/missing.
 * Bounds: two adapter ids (`a|b`), 6 adapter sources, contract values 2
 * (valid) and 99 (mismatch), one action per step.
 * Properties: registry mirrors presence/sources; ids/list/infos are sorted
 * and aligned with sourceOf; valid register stores source and preserves the
 * other adapter; invalid contract/empty id are rejected with
 * `CONTRACT_MISMATCH` and leave state untouched; unregister returns presence
 * and clears the source; get returns the adapter or throws
 * `ADAPTER_NOT_FOUND`; `toAdapterInfo` derives model/quota/permission/effort/
 * session flags from the adapter hooks and reports source/probe null.
 * Exclusions: adapter loading/discovery, real adapter I/O, error message text.
 */

import type { AdapterSource, AgentAdapter } from '@dirijen/protocol';
import { CONTRACT_VERSION } from '@dirijen/protocol';
import { TLA } from 'tla-ts';
import { createRegistry, type Registry } from '../src/registry.ts';

type Id = 'a' | 'b';
type Op =
  | 'none'
  | 'register_a'
  | 'register_b'
  | 'register_bad_contract'
  | 'register_empty_id'
  | 'unregister_a'
  | 'unregister_b'
  | 'get_a'
  | 'get_b'
  | 'get_missing';
type ErrorCode = 'none' | 'CONTRACT_MISMATCH' | 'ADAPTER_NOT_FOUND' | 'OTHER';

const adapter = (id: string, contract: number, withHooks: boolean): AgentAdapter =>
  ({
    id,
    name: `name-${id}`,
    description: `desc-${id}`,
    tier: 'T2',
    contract,
    capabilities: { streaming: true, resume: false, mcp: false, images: false, selectModel: true },
    auth: { allowed: [], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    attention: {
      structured: false,
      kinds: [],
      outcomes: [],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: false,
    },
    ...(withHooks
      ? {
          models: async () => [],
          quota: async () => [],
          permissionModes: () => ['m1'],
          effortLevels: () => ['e1'],
          openSession: async () => {
            throw new Error('unsupported');
          },
          listNativeSessions: async () => [],
          readNativeHistory: async () => {
            throw new Error('unsupported');
          },
        }
      : {}),
    run: async () => {
      throw new Error('unsupported');
    },
    probe: async () => {
      throw new Error('unsupported');
    },
  }) as unknown as AgentAdapter;

const errorCodeOf = (error: unknown): ErrorCode => {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (code === 'CONTRACT_MISMATCH') return 'CONTRACT_MISMATCH';
    if (code === 'ADAPTER_NOT_FOUND') return 'ADAPTER_NOT_FOUND';
  }
  return 'OTHER';
};

let aPresent = false;
let bPresent = false;
let aSource: AdapterSource = 'user';
let bSource: AdapterSource = 'user';
let requestedSource: AdapterSource = 'user';
let lastOp: Op = 'none';
let lastError: ErrorCode = 'none';
let lastUnregistered = false;
let lastFetchedId: Id | 'none' = 'none';

const build = (): Registry => {
  const registry = createRegistry();
  if (aPresent) registry.register(adapter('a', CONTRACT_VERSION, true), aSource);
  if (bPresent) registry.register(adapter('b', CONTRACT_VERSION, false), bSource);
  return registry;
};

export const registerA = (source: AdapterSource) => {
  const registry = build();
  requestedSource = source;
  registry.register(adapter('a', CONTRACT_VERSION, true), source);
  aPresent = registry.has('a');
  aSource = registry.sourceOf('a');
  lastOp = 'register_a';
  lastError = 'none';
};

export const registerB = (source: AdapterSource) => {
  const registry = build();
  requestedSource = source;
  registry.register(adapter('b', CONTRACT_VERSION, false), source);
  bPresent = registry.has('b');
  bSource = registry.sourceOf('b');
  lastOp = 'register_b';
  lastError = 'none';
};

export const registerBadContract = () => {
  const registry = build();
  lastOp = 'register_bad_contract';
  lastError = 'none';
  try {
    registry.register(adapter('x', 99, false), 'user');
  } catch (error) {
    lastError = errorCodeOf(error);
  }
};

export const registerEmptyId = () => {
  const registry = build();
  lastOp = 'register_empty_id';
  lastError = 'none';
  try {
    registry.register(adapter('', CONTRACT_VERSION, false), 'user');
  } catch (error) {
    lastError = errorCodeOf(error);
  }
};

export const unregisterA = () => {
  const registry = build();
  const removed = registry.unregister('a');
  aPresent = registry.has('a');
  aSource = registry.sourceOf('a');
  lastUnregistered = removed;
  lastOp = 'unregister_a';
  lastError = 'none';
};

export const unregisterB = () => {
  const registry = build();
  const removed = registry.unregister('b');
  bPresent = registry.has('b');
  bSource = registry.sourceOf('b');
  lastUnregistered = removed;
  lastOp = 'unregister_b';
  lastError = 'none';
};

export const getA = () => {
  const registry = build();
  lastOp = 'get_a';
  lastError = 'none';
  lastFetchedId = 'none';
  try {
    const found = registry.get('a');
    lastFetchedId = found.id as Id;
  } catch (error) {
    lastError = errorCodeOf(error);
  }
};

export const getB = () => {
  const registry = build();
  lastOp = 'get_b';
  lastError = 'none';
  lastFetchedId = 'none';
  try {
    const found = registry.get('b');
    lastFetchedId = found.id as Id;
  } catch (error) {
    lastError = errorCodeOf(error);
  }
};

export const getMissing = () => {
  const registry = build();
  lastOp = 'get_missing';
  lastError = 'none';
  lastFetchedId = 'none';
  try {
    registry.get('missing');
  } catch (error) {
    lastError = errorCodeOf(error);
  }
};

const expectedIds = (): Id[] => {
  const ids: Id[] = [];
  if (aPresent) ids.push('a');
  if (bPresent) ids.push('b');
  return ids;
};

const sameIds = (actual: readonly string[], expected: readonly Id[]): boolean => {
  if (actual.length !== expected.length) return false;
  for (let i = 0; i < actual.length; i += 1) {
    if (actual[i] !== expected[i]) return false;
  }
  return true;
};

export const registryMirrorsState = () => {
  const registry = build();
  if (registry.has('a') !== aPresent || registry.has('b') !== bPresent) return false;
  if (registry.sourceOf('a') !== aSource || registry.sourceOf('b') !== bSource) return false;
  if (!sameIds(registry.ids(), expectedIds())) return false;
  const listed = registry.list().map((item) => item.id);
  if (!sameIds(listed, expectedIds())) return false;
  const infos = registry.infos();
  if (infos.length !== expectedIds().length) return false;
  for (const info of infos) {
    if (info.probe !== null) return false;
    if (info.source !== registry.sourceOf(info.id)) return false;
  }
  return true;
};

export const infoDerivesAdapterShape = () => {
  const registry = build();
  const infos = registry.infos();
  for (const info of infos) {
    if (info.id === 'a') {
      if (
        info.name !== 'name-a' ||
        info.description !== 'desc-a' ||
        info.tier !== 'T2' ||
        !info.models.selectable ||
        !info.models.listable ||
        !info.quota.reportable ||
        !info.session.longLived ||
        !info.session.importable ||
        !info.session.history ||
        info.permissions.modes.join(',') !== 'm1' ||
        info.effort.levels.join(',') !== 'e1'
      ) {
        return false;
      }
    }
    if (info.id === 'b') {
      if (
        info.models.listable ||
        info.quota.reportable ||
        info.session.longLived ||
        info.session.importable ||
        info.session.history ||
        info.permissions.modes.length !== 0 ||
        info.effort.levels.length !== 0
      ) {
        return false;
      }
    }
  }
  return true;
};

export const validRegisterStoresSource = TLA.always(
  (before: { aPresent: boolean; bPresent: boolean; aSource: AdapterSource; bSource: AdapterSource }) => {
    if (lastOp === 'register_a') {
      return (
        aPresent &&
        aSource === requestedSource &&
        bPresent === before.bPresent &&
        bSource === before.bSource &&
        lastError === 'none'
      );
    }
    if (lastOp === 'register_b') {
      return (
        bPresent &&
        bSource === requestedSource &&
        aPresent === before.aPresent &&
        aSource === before.aSource &&
        lastError === 'none'
      );
    }
    return true;
  },
);

export const invalidRegistrationIsRejected = TLA.always(
  (before: { aPresent: boolean; bPresent: boolean; aSource: AdapterSource; bSource: AdapterSource }) => {
    if (lastOp !== 'register_bad_contract' && lastOp !== 'register_empty_id') return true;
    return (
      lastError === 'CONTRACT_MISMATCH' &&
      aPresent === before.aPresent &&
      bPresent === before.bPresent &&
      aSource === before.aSource &&
      bSource === before.bSource
    );
  },
);

export const unregisterMatchesPresence = TLA.always((before: { aPresent: boolean; bPresent: boolean }) => {
  if (lastOp === 'unregister_a') {
    return (
      !aPresent && aSource === 'user' && lastUnregistered === before.aPresent && bPresent === before.bPresent
    );
  }
  if (lastOp === 'unregister_b') {
    return (
      !bPresent && bSource === 'user' && lastUnregistered === before.bPresent && aPresent === before.aPresent
    );
  }
  return true;
});

export const getOutcomeMatchesPresence = TLA.always((before: { aPresent: boolean; bPresent: boolean }) => {
  if (lastOp === 'get_a') {
    if (before.aPresent) return lastFetchedId === 'a' && lastError === 'none';
    return lastFetchedId === 'none' && lastError === 'ADAPTER_NOT_FOUND';
  }
  if (lastOp === 'get_b') {
    if (before.bPresent) return lastFetchedId === 'b' && lastError === 'none';
    return lastFetchedId === 'none' && lastError === 'ADAPTER_NOT_FOUND';
  }
  if (lastOp === 'get_missing') return lastFetchedId === 'none' && lastError === 'ADAPTER_NOT_FOUND';
  return true;
});
