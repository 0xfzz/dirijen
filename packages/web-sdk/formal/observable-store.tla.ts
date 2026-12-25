/**
 * DIRECT — exercises `packages/web-sdk/src/shared/observable-store.ts`
 * (`createObservableStore`, `createEventBus`): per-instance snapshot/version,
 * subscribe/notify/unsubscribe, idempotent dispose, and isolated instances.
 *
 * State: run flag and checked-result flags.
 * Bounds: one deterministic script per primitive with two isolated instances.
 * Properties: store versions only effective changes; listeners receive
 * `(snapshot, version)`; unsubscribe is idempotent; dispose ignores writes;
 * event bus increments version per publish, preserves subscription order, and
 * drops listeners on dispose; `dedupe: true` shares one slot per callback and
 * drops it on unsubscribe; `setSilent` advances snapshot/version without
 * notifying; separate instances share no state.
 * Exclusions: throwing-listener isolation and dispatch-time unsubscription
 * (covered by unit tests; TLA-ts strict checks cannot model caught throws
 * cleanly), `equals` callback customization.
 * @covers packages/web-sdk/src/shared/observable-store.ts
 */
import { createEventBus, createObservableStore } from '../src/shared/observable-store.ts';

let ran = false;
let storeHolds = true;
let busHolds = true;

export const observablePrimitivesRun = () => {
  if (ran) return;
  ran = true;

  const store = createObservableStore({ count: 0 });
  const storeEvents: string[] = [];
  const unsubscribe = store.subscribe((snapshot, version) => {
    storeEvents.push(`${snapshot.count}@${version}`);
  });
  const one = { count: 1 };
  const changed = store.set(one);
  const noop = store.set(one);
  const updated = store.update((previous) => ({ count: previous.count + 1 }));
  unsubscribe();
  unsubscribe();
  const afterUnsubscribe = store.set({ count: 3 });
  const snapshotBeforeDispose = store.getSnapshot().count;
  const versionBeforeDispose = store.getVersion();
  store.dispose();
  const afterDispose = store.set({ count: 9 });
  const isolated = createObservableStore({ count: 0 });
  const dedupeStore = createObservableStore(0, { dedupe: true });
  let dedupeStoreCalls = 0;
  const dedupeStoreListener = () => {
    dedupeStoreCalls += 1;
  };
  const unsubDedupeStoreA = dedupeStore.subscribe(dedupeStoreListener);
  const unsubDedupeStoreB = dedupeStore.subscribe(dedupeStoreListener);
  const dedupeStoreSingleSlot = dedupeStore.listenerCount() === 1;
  dedupeStore.set(1);
  unsubDedupeStoreA();
  unsubDedupeStoreB();
  dedupeStore.set(2);

  const silentStore = createObservableStore({ count: 0 });
  let silentStoreCalls = 0;
  silentStore.subscribe(() => {
    silentStoreCalls += 1;
  });
  const silentOne = { count: 1 };
  const silentChanged = silentStore.setSilent(silentOne);
  const silentSame = silentStore.setSilent(silentOne);
  const silentVersionBeforeNotify = silentStore.getVersion();
  const silentSnapshot = silentStore.getSnapshot().count;
  const notifyAfterSilent = silentStore.set({ count: 2 });
  storeHolds =
    changed &&
    !noop &&
    updated &&
    afterUnsubscribe &&
    !afterDispose &&
    storeSnapshotMatches(storeEvents) &&
    snapshotBeforeDispose === 3 &&
    versionBeforeDispose === 3 &&
    store.listenerCount() === 0 &&
    store.disposed &&
    store.getVersion() === versionBeforeDispose &&
    isolated.getSnapshot().count === 0 &&
    isolated.getVersion() === 0 &&
    dedupeStoreSingleSlot &&
    dedupeStoreCalls === 1 &&
    dedupeStore.listenerCount() === 0 &&
    silentChanged &&
    !silentSame &&
    silentVersionBeforeNotify === 1 &&
    silentSnapshot === 1 &&
    notifyAfterSilent &&
    silentStoreCalls === 1 &&
    silentStore.getVersion() === 2 &&
    silentStore.getSnapshot().count === 2;

  const bus = createEventBus<string>();
  const busEvents: string[] = [];
  const firstBusUnsub = bus.subscribe((event, version) => {
    busEvents.push(`${event}:${version}`);
  });
  bus.subscribe((event, version) => {
    busEvents.push(`last:${event}:${version}`);
  });
  bus.publish('a');
  firstBusUnsub();
  firstBusUnsub();
  bus.publish('b');
  const versionBeforeBusDispose = bus.getVersion();
  bus.dispose();
  bus.dispose();
  bus.publish('ignored');
  const otherBus = createEventBus<string>();
  let otherEvents = 0;
  otherBus.subscribe(() => {
    otherEvents += 1;
  });
  otherBus.publish('other');
  const dedupeBus = createEventBus<string>({ dedupe: true });
  let dedupeBusCalls = 0;
  const dedupeBusListener = () => {
    dedupeBusCalls += 1;
  };
  const unsubDedupeBusA = dedupeBus.subscribe(dedupeBusListener);
  const unsubDedupeBusB = dedupeBus.subscribe(dedupeBusListener);
  const dedupeBusSingleSlot = dedupeBus.listenerCount() === 1;
  dedupeBus.publish('x');
  unsubDedupeBusA();
  unsubDedupeBusB();
  dedupeBus.publish('y');
  busHolds =
    versionBeforeBusDispose === 2 &&
    bus.getVersion() === versionBeforeBusDispose &&
    bus.listenerCount() === 0 &&
    bus.disposed &&
    busEvents.length === 3 &&
    busEvents[0] === 'a:1' &&
    busEvents[1] === 'last:a:1' &&
    busEvents[2] === 'last:b:2' &&
    otherEvents === 1 &&
    otherBus.getVersion() === 1 &&
    dedupeBusSingleSlot &&
    dedupeBusCalls === 1 &&
    dedupeBus.listenerCount() === 0 &&
    dedupeBus.getVersion() === 2;
};

const storeSnapshotMatches = (events: readonly string[]): boolean =>
  events.length === 2 && events[0] === '1@1' && events[1] === '2@2';

export const observableStoreBehaviorHolds = () => !ran || storeHolds;
export const eventBusBehaviorHolds = () => !ran || busHolds;
