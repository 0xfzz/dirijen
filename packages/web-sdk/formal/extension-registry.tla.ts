/**
 * DIRECT — exercises `packages/web-sdk/src/shared/extension-registry.ts`
 * (`createExtensionPoint`: `contribute`, `resolved`, `getSnapshot`,
 * `subscribe`; priority/layer/sequence dedupe in `compareWinner`, and the
 * once-only `invalidate` + idempotent dispose closure in `contribute`).
 *
 * State: `resolvedTags` snapshot captured from `resolved()`, dispose flags for
 * x/y/z colliding id groups, versions/notification counts around a double
 * dispose, and the extension-point listener counter.
 * Bounds: one point with 6 contributions over 3 ids (`x`, `y`, `z`); each
 * disposal action runs once. The descriptor supplies an explicit non-Intl sort
 * comparator because TLA-ts's Node realm cannot model `String.localeCompare`
 * (the default sort). `Date.now`/time are unused.
 * No constraints or symmetry reductions.
 * Exclusions: default sort's `localeCompare` tie-break, `dedupeById: false`,
 * `when` context filtering / error reporting, point catalog lookup, listener
 * unsubscription, dynamic contribution in an action (setup is top-level).
 * Shared `PLUGIN_LAYER_RANK`/`LAYER_RANK` identity and `pluginLayerRank`
 * fallback are checked once in `priorityAndLayerDedupeHolds`.
 */
import { PLUGIN_LAYER_RANK } from '../src/plugins/manifest.ts';
import {
  createExtensionPointRegistry,
  LAYER_RANK,
  pluginLayerRank,
} from '../src/shared/extension-registry.ts';

type Spec = { readonly tag: string };

const registry = createExtensionPointRegistry({ onCollision: 'error' });
const point = registry.create<Spec>({
  id: 'formal.extension-registry.point',
  dedupeById: true,
  sort: (a, b) =>
    a.order - b.order || b.priority - a.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || a.seq - b.seq,
});

let notifications = 0;
point.subscribe(() => {
  notifications += 1;
});

const handleXLow = point.contribute({
  id: 'x',
  pluginId: 'a',
  layer: 'builtin',
  priority: 0,
  spec: { tag: 'x-low' },
});
const handleXHigh = point.contribute({
  id: 'x',
  pluginId: 'b',
  layer: 'builtin',
  priority: 1,
  spec: { tag: 'x-high' },
});
const handleYBuiltin = point.contribute({
  id: 'y',
  pluginId: 'c',
  layer: 'builtin',
  priority: 1,
  spec: { tag: 'y-builtin' },
});
const handleYUser = point.contribute({
  id: 'y',
  pluginId: 'd',
  layer: 'user',
  priority: 1,
  spec: { tag: 'y-user' },
});
const handleZOld = point.contribute({
  id: 'z',
  pluginId: 'e',
  layer: 'builtin',
  priority: 1,
  spec: { tag: 'z-old' },
});
const handleZNew = point.contribute({
  id: 'z',
  pluginId: 'f',
  layer: 'builtin',
  priority: 1,
  spec: { tag: 'z-new' },
});

const tagList = (): string[] => point.resolved().map((entry) => entry.spec.tag);

let resolvedTags: string[] = tagList();
let xHighDisposed = false;
let xLowDisposed = false;
let yUserDisposed = false;
let yBuiltinDisposed = false;
let zNewDisposed = false;
let zOldDisposed = false;
let versionBefore = 0;
let versionAfterFirst = 0;
let versionAfterSecond = 0;
let notifyBefore = 0;
let notifyAfterFirst = 0;
let notifyAfterSecond = 0;

export const disposeXHighTwice = () => {
  if (xHighDisposed) return;
  xHighDisposed = true;
  versionBefore = point.getSnapshot();
  notifyBefore = notifications;
  handleXHigh();
  versionAfterFirst = point.getSnapshot();
  notifyAfterFirst = notifications;
  handleXHigh();
  versionAfterSecond = point.getSnapshot();
  notifyAfterSecond = notifications;
  resolvedTags = tagList();
};

export const disposeXLow = () => {
  if (xLowDisposed) return;
  xLowDisposed = true;
  handleXLow();
  resolvedTags = tagList();
};

export const disposeYUser = () => {
  if (yUserDisposed) return;
  yUserDisposed = true;
  handleYUser();
  resolvedTags = tagList();
};

export const disposeYBuiltin = () => {
  if (yBuiltinDisposed) return;
  yBuiltinDisposed = true;
  handleYBuiltin();
  resolvedTags = tagList();
};

export const disposeZNew = () => {
  if (zNewDisposed) return;
  zNewDisposed = true;
  handleZNew();
  resolvedTags = tagList();
};

export const disposeZOld = () => {
  if (zOldDisposed) return;
  zOldDisposed = true;
  handleZOld();
  resolvedTags = tagList();
};

export const resolvedIdsAreUnique = () => new Set(resolvedTags).size === resolvedTags.length;

const resolutionIs = (
  winner: string,
  loser: string,
  winnerDisposed: boolean,
  loserDisposed: boolean,
): boolean => {
  const hasWinner = resolvedTags.includes(winner);
  const hasLoser = resolvedTags.includes(loser);
  if (!winnerDisposed) return hasWinner && !hasLoser;
  if (!loserDisposed) return !hasWinner && hasLoser;
  return !hasWinner && !hasLoser;
};

const sharedLayerRankHolds =
  LAYER_RANK === PLUGIN_LAYER_RANK &&
  pluginLayerRank('kernel') === PLUGIN_LAYER_RANK.kernel &&
  pluginLayerRank('builtin') === PLUGIN_LAYER_RANK.builtin &&
  pluginLayerRank('harness') === PLUGIN_LAYER_RANK.harness &&
  pluginLayerRank('user') === PLUGIN_LAYER_RANK.user &&
  pluginLayerRank('override') === PLUGIN_LAYER_RANK.override &&
  pluginLayerRank('unknown-layer') === PLUGIN_LAYER_RANK.user;

export const priorityAndLayerDedupeHolds = () =>
  sharedLayerRankHolds &&
  resolutionIs('x-high', 'x-low', xHighDisposed, xLowDisposed) &&
  resolutionIs('y-user', 'y-builtin', yUserDisposed, yBuiltinDisposed) &&
  resolutionIs('z-new', 'z-old', zNewDisposed, zOldDisposed);

// Catalog ownership: same-id point creation is a deterministic collision, and
// separate runtimes/catalogs can each own the same descriptor id independently.
const collisionRegistry = createExtensionPointRegistry({ onCollision: 'error' });
const replaceRegistry = createExtensionPointRegistry({ onCollision: 'replace' });
const descriptor = { id: 'formal.extension-registry.collision', dedupeById: true };
const firstPoint = collisionRegistry.create<Spec>(descriptor);
let duplicateThrew = false;
try {
  collisionRegistry.create<Spec>(descriptor);
} catch (error) {
  duplicateThrew =
    error instanceof Error &&
    error.message === 'Extension point "formal.extension-registry.collision" is already registered';
}
const replaceRegistryPoint = replaceRegistry.create<Spec>(descriptor);
const replacedPoint = replaceRegistry.create<Spec>(descriptor);
const otherRegistry = createExtensionPointRegistry({ onCollision: 'error' });
const isolatedPoint = otherRegistry.create<Spec>(descriptor);
const isolationSnapshot = {
  duplicateThrew,
  sameRegistryLookup: collisionRegistry.get(descriptor.id) === firstPoint,
  replaceChangesPoint:
    replacedPoint !== replaceRegistryPoint && replaceRegistry.get(descriptor.id) === replacedPoint,
  otherRegistrySeparate: isolatedPoint !== firstPoint && otherRegistry.get(descriptor.id) === isolatedPoint,
  firstStillLive: firstPoint.getSnapshot() === 0,
};
collisionRegistry.dispose();
replaceRegistry.dispose();
otherRegistry.dispose();

export const registryCollisionPolicyHolds = () =>
  isolationSnapshot.duplicateThrew &&
  isolationSnapshot.sameRegistryLookup &&
  isolationSnapshot.replaceChangesPoint &&
  isolationSnapshot.otherRegistrySeparate &&
  isolationSnapshot.firstStillLive;

export const disposeIsIdempotent = () => {
  if (!xHighDisposed) return true;
  return (
    versionAfterFirst === versionBefore + 1 &&
    versionAfterSecond === versionAfterFirst &&
    notifyAfterFirst === notifyBefore + 1 &&
    notifyAfterSecond === notifyAfterFirst
  );
};
