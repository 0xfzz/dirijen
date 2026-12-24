/**
 * DIRECT — exercises `packages/web/src/client/lib/sessions-store.ts`
 * (`SessionsStore`: `upsert`, `patch`, `remove`, `get`, `getVersion`, `has`, `size`).
 *
 * State: one `SessionsStore`, two session ids, updatedAt 0..2, archived boolean.
 * Bounds: at most 2 sessions; timestamps 0..2.
 * No constraints or symmetry reductions.
 * Exclusions: listener delivery/batching, snapshot cache hits, React hooks.
 */
import type { Session } from '@dirijen/web-sdk';
import { SessionsStore } from '../src/client/lib/sessions-store.ts';

type Id = 's1' | 's2';

const store = new SessionsStore();
let steps = 0;

const sessionFor = (id: Id, updatedAt: 0 | 1 | 2, archived: boolean): Session => ({
  id,
  workspaceId: 'w1',
  adapterId: 'a1',
  parentSessionId: null,
  cwd: '/workspace',
  state: 'idle',
  nativeId: null,
  forkFrom: null,
  commands: [],
  availableModes: [],
  availableEfforts: [],
  createdAt: 0,
  updatedAt,
  lastSeq: 0,
  pendingAttention: [],
  generation: 0,
  preAuthorized: false,
  onNoAnswer: 'deny',
  preAuthorize: null,
  seen: false,
  archived,
});

export const upsert = (id: Id, updatedAt: 0 | 1 | 2, archived: boolean) => {
  if (steps >= 3) return;
  if (store.size >= 2 && !store.has(id)) return;
  steps += 1;
  store.upsert(sessionFor(id, updatedAt, archived));
};

export const patchArchived = (id: Id, archived: boolean) => {
  if (steps >= 3) return;
  const prev = store.get(id);
  if (prev === undefined) return;
  steps += 1;
  store.patch(id, { ...prev, archived });
};

export const remove = (id: Id) => {
  if (steps >= 3) return;
  if (!store.has(id)) return;
  steps += 1;
  store.remove(id);
};

export const storeSizeBounded = () => store.size >= 0 && store.size <= 2;

export const versionsExistOnlyForPresentSessions = () =>
  (store.has('s1') ? store.getVersion('s1') >= 1 : store.getVersion('s1') === 0) &&
  (store.has('s2') ? store.getVersion('s2') >= 1 : store.getVersion('s2') === 0);

export const storedSessionsKeepTheirIdentity = () => {
  const one = store.get('s1');
  const two = store.get('s2');
  return (one === undefined || one.id === 's1') && (two === undefined || two.id === 's2');
};

export const removedSessionIsAbsentAndVersionZero = () => {
  if (store.has('s1')) return true;
  return store.get('s1') === undefined && store.getVersion('s1') === 0;
};
