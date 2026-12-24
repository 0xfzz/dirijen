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
 */
import { createExtensionPoint } from '../src/shared/extension-registry.ts';

type Spec = { readonly tag: string };

const point = createExtensionPoint<Spec>({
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

export const priorityAndLayerDedupeHolds = () =>
  resolutionIs('x-high', 'x-low', xHighDisposed, xLowDisposed) &&
  resolutionIs('y-user', 'y-builtin', yUserDisposed, yBuiltinDisposed) &&
  resolutionIs('z-new', 'z-old', zNewDisposed, zOldDisposed);

export const disposeIsIdempotent = () => {
  if (!xHighDisposed) return true;
  return (
    versionAfterFirst === versionBefore + 1 &&
    versionAfterSecond === versionAfterFirst &&
    notifyAfterFirst === notifyBefore + 1 &&
    notifyAfterSecond === notifyAfterFirst
  );
};
