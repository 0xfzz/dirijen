/**
 * DIRECT — exercises the web-sdk UI surface that plugins render through:
 * `packages/web-sdk/src/ui/runtime/plugin-runtime-registry.ts`
 * (`registerComponentOverride`/`getComponentOverrides` priority+pluginId
 * ordering and idempotent unregister, refusal of protected targets, per-target
 * `versionOf` scoping, `registerSlotItem`/`getSlotItems`
 * order+id ordering, `when` filtering with per-item error isolation,
 * `subscribePluginUiRuntime`/`getPluginUiRuntimeSnapshot` version emission),
 * `packages/web-sdk/src/ui/lib/typography.ts` (role -> utility mapping is total
 * and distinct), `packages/web-sdk/src/ui/lib/control-classes.ts` and
 * `ui/lib/ui-geometry.ts` (dialog/floating/bottom-sheet geometry tokens agree,
 * including `computeFloatingGeometry`), `packages/web-sdk/src/ui/lib/format.ts` (path, time,
 * size and title helpers), `packages/web-sdk/src/ui/lib/schema-validation.ts`
 * (shared field validators) and `packages/web-sdk/src/ui/lib/utils.ts` (`cn`
 * merge behaviour). It also exercises `src/display/registry.ts` and
 * `src/ui/runtime/display-runtime.ts` (translator error reporting with pluginId
 * and fallback, per-runtime enhancer isolation, and node-renderer registry
 * registration/unregistration/isolation).
 *
 * State: registry version/listener counter, resolved override ids, resolved
 * slot ids, `when`-error reporting, and one-shot disposal flags; plus display
 * adapter error events, enhancer probe outputs, and node-renderer registration
 * snapshots.
 * Bounds: 2 component overrides over 1 target, 3 slot items over 1 slot, one
 * listener; each disposal action runs once; fixed display adapter/translator,
 * node-renderer, and runtime fixtures.
 * No constraints or symmetry reductions.
 * Exclusions: the equal-priority/equal-order `localeCompare` tie-breaks in
 * `getComponentOverrides`/`getSlotItems` (TLA-ts's Node realm has no Intl);
 * `resolvePortalContainer` needs a live `document` (DOM realm);
 * `copyToClipboard` needs `navigator.clipboard`; the `format: 'uri'` validator
 * needs `URL`; `formatRelativeTime`'s `toLocaleDateString` branch (>= 7 days)
 * needs Intl/Date formatting; React rendering of node renderers/error boundaries
 * (`display-renderer.tsx`) is covered by unit tests.
 */

import { createDisplayAdapter, createDisplayNodeRendererRegistry } from '../src/display/registry.ts';
import {
  BOTTOM_SHEET_SURFACE,
  CHOICE_CONTROL_SURFACE,
  FIELD_CONTROL_SURFACE,
  SEGMENTED_THUMB_ACTIVE,
  SEGMENTED_TRACK,
} from '../src/ui/lib/control-classes.ts';
import { computeFloatingGeometry } from '../src/ui/lib/floating-geometry.ts';
import {
  capitalize,
  deriveTitleFromText,
  folderName,
  formatFileSize,
  formatRelativeTime,
  shortPath,
} from '../src/ui/lib/format.ts';
import { shouldShowFieldError, validateSchemaValue } from '../src/ui/lib/schema-validation.ts';
import { TYPOGRAPHY_ROLES, typographyClass } from '../src/ui/lib/typography.ts';
import {
  DIALOG_SIZE_CLASSES,
  DIALOG_SIZE_GEOMETRY,
  FLOATING_MIN_HEIGHT_PX,
} from '../src/ui/lib/ui-geometry.ts';
import { cn } from '../src/ui/lib/utils.ts';
import { createDisplayRuntime } from '../src/ui/runtime/display-runtime.ts';
import { createPluginUiRegistry } from '../src/ui/runtime/plugin-runtime-registry.ts';

// --- plugin runtime registry -------------------------------------------------

const ui = createPluginUiRegistry();

let listenerCalls = 0;
const unsubscribeListener = ui.subscribe(() => {
  listenerCalls += 1;
});

const unregisterLow = ui.registerComponentOverride({
  id: 'low',
  targetId: 'btn',
  mode: 'wrap',
  priority: 0,
  pluginId: 'a',
});
const unregisterHigh = ui.registerComponentOverride({
  id: 'high',
  targetId: 'btn',
  mode: 'replace',
  priority: 1,
  pluginId: 'b',
});
// A protected target takes no override and emits nothing.
ui.registerComponentOverride({
  id: 'blocked',
  targetId: 'app.login',
  mode: 'disable',
  priority: 9,
  pluginId: 'a',
});
const unregisterSlotLate = ui.registerSlotItem({
  id: 'late',
  slotId: 'slot',
  order: 1,
  pluginId: 'b',
  render: () => 'late',
});
ui.registerSlotItem({
  id: 'early',
  slotId: 'slot',
  order: 0,
  pluginId: 'a',
  render: () => 'early',
});
ui.registerSlotItem({
  id: 'throwing',
  slotId: 'slot',
  order: 2,
  pluginId: 'a',
  when: () => {
    throw new Error('boom');
  },
  render: () => 'throwing',
});

let overrideIds: string[] = ui.getComponentOverrides('btn').map((entry) => entry.id);
let slotIds: string[] = ui.getSlotItems('slot', undefined).map((entry) => entry.id);
let errorPlugin = '';
let errorCount = 0;

let lowDisposed = false;
let lowDisposedTwice = false;
let lowRemovalOk = false;
let idsBeforeSecondDispose: string[] = [];
let slotLateDisposed = false;
let slotRemovalOk = false;
let listenerRemoved = false;
let callsAtRemoval = -1;
let probeVersionDelta = -1;

export const disposeLow = () => {
  if (lowDisposed) return;
  lowDisposed = true;
  const before = ui.getComponentOverrides('btn').map((entry) => entry.id);
  unregisterLow();
  overrideIds = ui.getComponentOverrides('btn').map((entry) => entry.id);
  lowRemovalOk = overrideIds.length === before.length - 1 && !overrideIds.includes('low');
};

export const disposeLowAgain = () => {
  if (!lowDisposed || lowDisposedTwice) return;
  lowDisposedTwice = true;
  idsBeforeSecondDispose = ui.getComponentOverrides('btn').map((entry) => entry.id);
  unregisterLow();
  overrideIds = ui.getComponentOverrides('btn').map((entry) => entry.id);
};

export const disposeSlotLate = () => {
  if (slotLateDisposed) return;
  slotLateDisposed = true;
  const before = ui.getSlotItems('slot', undefined).map((entry) => entry.id);
  unregisterSlotLate();
  slotIds = ui.getSlotItems('slot', undefined).map((entry) => entry.id);
  slotRemovalOk = slotIds.length === before.length - 1 && !slotIds.includes('late');
};

export const collectSlotErrors = () => {
  if (errorCount > 0) return;
  const items = ui.getSlotItems('slot', undefined, (event) => {
    errorPlugin = event.pluginId;
    errorCount += 1;
  });
  slotIds = items.map((entry) => entry.id);
};

export const removeListener = () => {
  if (listenerRemoved) return;
  listenerRemoved = true;
  unsubscribeListener();
  callsAtRemoval = listenerCalls;
  const versionBefore = ui.getSnapshot();
  unregisterHigh();
  probeVersionDelta = ui.getSnapshot() - versionBefore;
};

export const listenerReceivesEveryChange = () =>
  listenerRemoved ? listenerCalls === callsAtRemoval : listenerCalls === ui.getSnapshot();

// The dispose closure rewrites the target list and emits even when the entry was
// already removed (another override keeps the list non-empty), so a second dispose
// is content-idempotent but not emission-idempotent; only resolution stability is
// asserted here.
const sameIds = (a: string[], b: string[]): boolean => {
  if (a.length !== b.length) return false;
  if (a.length === 0) return true;
  if (a.length === 1) return a[0] === b[0];
  return a[0] === b[0] && a[1] === b[1];
};

export const doubleDisposeResolutionStable = () =>
  !lowDisposedTwice || sameIds(overrideIds, idsBeforeSecondDispose);

export const removedListenerIsNotCalled = () =>
  !listenerRemoved || (listenerCalls === callsAtRemoval && probeVersionDelta === 1);

export const overridePriorityOrderHolds = () => {
  const list = ui.getComponentOverrides('btn');
  if (list.length < 2) return true;
  return (list[0]?.priority ?? 0) > (list[1]?.priority ?? 0);
};

export const protectedTargetStaysUntouched = () =>
  ui.getComponentOverrides('app.login').length === 0 && ui.versionOf('app.login') === 0;

export const targetVersionsAreScoped = () =>
  ui.versionOf('other') === 0 && ui.versionOf('btn') >= 2 && ui.versionOf('btn') <= ui.getSnapshot();

export const disposeRemovedExactlyLow = () => !lowDisposed || lowRemovalOk;

export const slotDisposeRemovedExactlyLate = () => !slotLateDisposed || slotRemovalOk;

export const slotOrderHolds = () => {
  const orders = ui.getSlotItems('slot', undefined).map((entry) => entry.order);
  if (orders.length < 2) return true;
  if (orders.length === 2) return (orders[0] ?? 0) <= (orders[1] ?? 0);
  return (orders[0] ?? 0) <= (orders[1] ?? 0) && (orders[1] ?? 0) <= (orders[2] ?? 0);
};

export const throwingWhenIsIsolated = () => {
  if (errorCount === 0) return true;
  const ids = ui.getSlotItems('slot', undefined).map((entry) => entry.id);
  return errorPlugin === 'a' && errorCount === 1 && !ids.includes('throwing') && ids.includes('early');
};

// --- typography -------------------------------------------------------------

const TYPOGRAPHY_ROLES_LIST = [
  'hero',
  'page-title',
  'dialog-title',
  'section-title',
  'section-title-compact',
  'body',
  'body-secondary',
  'caption',
  'label',
  'control',
  'control-compact',
  'control-touch',
  'control-input',
  'control-input-compact',
  'control-input-touch',
  'badge',
  'overline',
  'code',
  'code-prose',
  'code-inline',
  'identifier',
  'kbd',
  'dense-table',
] as const;

export const typographyRolesResolve = () =>
  TYPOGRAPHY_ROLES_LIST.map((role) => typographyClass(role)).every((value) => value !== '') &&
  new Set(TYPOGRAPHY_ROLES_LIST.map((role) => typographyClass(role))).size === TYPOGRAPHY_ROLES_LIST.length &&
  typographyClass('body') === 'type-body' &&
  typographyClass('control-input-touch') === 'type-control-input-touch' &&
  TYPOGRAPHY_ROLES.hero === 'type-hero' &&
  TYPOGRAPHY_ROLES['dense-table'] === 'type-dense-table';

// --- control-class tokens ---------------------------------------------------

export const controlTokensAgree = () =>
  FIELD_CONTROL_SURFACE.includes('focus-visible:border-ring') &&
  FIELD_CONTROL_SURFACE.includes('aria-invalid:border-destructive') &&
  SEGMENTED_TRACK.includes('bg-surface-subtle') &&
  SEGMENTED_THUMB_ACTIVE.includes('shadow-elev-1') &&
  CHOICE_CONTROL_SURFACE.includes('hover:bg-control-hover') &&
  BOTTOM_SHEET_SURFACE.formGuard === '[&>form]:flex-auto' &&
  BOTTOM_SHEET_SURFACE.bottomOffset.length > 0 &&
  BOTTOM_SHEET_SURFACE.maxHeight.length > 0 &&
  BOTTOM_SHEET_SURFACE.bottom.includes(BOTTOM_SHEET_SURFACE.bottomOffset) &&
  BOTTOM_SHEET_SURFACE.bottom.includes(BOTTOM_SHEET_SURFACE.maxHeight) &&
  BOTTOM_SHEET_SURFACE.compact.includes(BOTTOM_SHEET_SURFACE.bottomOffset) &&
  DIALOG_SIZE_GEOMETRY.default.width === 560 &&
  DIALOG_SIZE_GEOMETRY.default.maxHeight === 640 &&
  DIALOG_SIZE_GEOMETRY.wide.width === 780 &&
  DIALOG_SIZE_GEOMETRY.wide.maxHeight === 720 &&
  DIALOG_SIZE_CLASSES.default.includes('560px') &&
  DIALOG_SIZE_CLASSES.wide.includes('780px') &&
  computeFloatingGeometry({
    anchor: { top: 100, bottom: 130, left: 200, right: 280 },
    content: { width: 300, height: 200 },
    viewport: { top: 0, left: 0, width: 800, height: 600 },
    align: 'start',
    side: 'auto',
    sideOffset: 6,
    margin: 8,
    minHeight: FLOATING_MIN_HEIGHT_PX,
  }).top === 136;

// --- format helpers ---------------------------------------------------------

export const formatHelpersHold = () =>
  capitalize('') === '' &&
  capitalize('abc') === 'Abc' &&
  capitalize('ABC') === 'ABC' &&
  folderName('/workspace/pkg/') === 'pkg' &&
  folderName('pkg') === 'pkg' &&
  shortPath('/a/b/c') === '…/b/c' &&
  shortPath('/a') === '/a' &&
  shortPath('/a/b/c', 3) === '/a/b/c' &&
  formatRelativeTime(undefined, 0) === '' &&
  formatRelativeTime(0, 100) === '' &&
  formatRelativeTime(Number.NaN, 100) === '' &&
  formatRelativeTime(1000, 1000) === 'now' &&
  formatRelativeTime(1000, 1000 + 44_000) === 'now' &&
  formatRelativeTime(1000, 1000 + 60_000) === '1m' &&
  formatRelativeTime(1000, 1000 + 3_600_000) === '1h' &&
  formatRelativeTime(1000, 1000 + 86_400_000) === '1d' &&
  formatRelativeTime(2000, 1000) === 'now' &&
  deriveTitleFromText('') === null &&
  deriveTitleFromText('   \n  ') === null &&
  deriveTitleFromText('  hello \n world') === 'hello' &&
  deriveTitleFromText('abcdef', 4) === 'abc…' &&
  deriveTitleFromText('abcd', 4) === 'abcd' &&
  formatFileSize(undefined) === null &&
  formatFileSize(undefined, { empty: '-' }) === '-' &&
  formatFileSize(-1) === null &&
  formatFileSize(Number.POSITIVE_INFINITY) === null &&
  formatFileSize(0) === '0 B' &&
  formatFileSize(1023) === '1023 B' &&
  formatFileSize(1024) === '1 KB' &&
  formatFileSize(1024, { preciseKb: true }) === '1.0 KB' &&
  formatFileSize(1536) === '2 KB' &&
  formatFileSize(1536, { preciseKb: true }) === '1.5 KB' &&
  formatFileSize(1024 * 1024) === '1.0 MB';

// --- shared schema validation ----------------------------------------------

export const schemaValidationHolds = () =>
  shouldShowFieldError(false, false, 'e') === null &&
  shouldShowFieldError(true, false, 'e') === 'e' &&
  shouldShowFieldError(false, true, 'e') === 'e' &&
  shouldShowFieldError(true, true, null) === null &&
  validateSchemaValue({ kind: 'string' }, '') === null &&
  validateSchemaValue({ kind: 'string', required: true }, '') === 'This field is required.' &&
  validateSchemaValue({ kind: 'string', maxLength: 2 }, 'abc') === 'Must be at most 2 characters.' &&
  validateSchemaValue({ kind: 'string', minLength: 2 }, 'a') === 'Must be at least 2 characters.' &&
  validateSchemaValue({ kind: 'string', format: 'email' }, 'user@example.com') === null &&
  validateSchemaValue({ kind: 'string', format: 'email' }, 'nope') ===
    'Enter a valid email address (e.g. user@example.com).' &&
  validateSchemaValue({ kind: 'string', pattern: '^a+$' }, 'aaa') === null &&
  validateSchemaValue({ kind: 'string', pattern: '^a+$' }, 'b') ===
    'Value does not match the expected format.' &&
  validateSchemaValue({ kind: 'string', pattern: '[' }, 'b') === null &&
  validateSchemaValue({ kind: 'boolean', required: true, requireTrueBoolean: true }, false) ===
    'This field is required.' &&
  validateSchemaValue({ kind: 'boolean', required: true, requireTrueBoolean: true }, true) === null &&
  validateSchemaValue({ kind: 'multi-enum', required: true }, []) === 'Select at least one option.' &&
  validateSchemaValue({ kind: 'multi-enum', required: true }, ['a']) === null &&
  validateSchemaValue({ kind: 'array', required: true }, undefined) === 'This field is required.' &&
  validateSchemaValue({ kind: 'array' }, undefined) === null &&
  validateSchemaValue({ kind: 'array' }, 'x') === 'Enter a list of items (one per line).' &&
  validateSchemaValue({ kind: 'array', required: true }, []) === 'Add at least one item.' &&
  validateSchemaValue({ kind: 'array', itemType: 'string' }, ['a']) === null &&
  validateSchemaValue({ kind: 'array', itemType: 'string' }, [1]) === 'Every item must be of type string.' &&
  validateSchemaValue({ kind: 'number' }, 'abc') === 'Enter a valid number.' &&
  validateSchemaValue({ kind: 'integer' }, 1.5) === 'Enter a whole number.' &&
  validateSchemaValue({ kind: 'number', minimum: 3 }, 2) === 'Must be at least 3.' &&
  validateSchemaValue({ kind: 'number', maximum: 3 }, 4) === 'Must be at most 3.' &&
  validateSchemaValue({ kind: 'number' }, 2) === null;

// --- cn merge ---------------------------------------------------------------

let cnChecked = false;
let cnOk = false;

export const checkCn = () => {
  if (cnChecked) return;
  cnChecked = true;
  cnOk =
    cn() === '' &&
    cn('p-2', 'p-4') === 'p-4' &&
    cn('flex', undefined, false, 'gap-2') === 'flex gap-2' &&
    cn('text-ui-xs', 'text-ui-sm') === 'text-ui-sm' &&
    cn('shadow-elev-1', 'shadow-elev-2') === 'shadow-elev-2';
};

export const cnMergesConflicts = () => !cnChecked || cnOk;

// Two UI registries are isolated: an override/slot in one is invisible to the other.
const isolatedUi = createPluginUiRegistry();
isolatedUi.registerComponentOverride({
  id: 'isolated-override',
  targetId: 'btn',
  mode: 'wrap',
  priority: 0,
  pluginId: 'iso',
  wrapper: () => null,
});
isolatedUi.registerSlotItem({
  id: 'isolated-slot',
  slotId: 'slot',
  order: 0,
  pluginId: 'iso',
  render: () => null,
});
const uiIsolationSnapshot = {
  overrideAbsent: ui.getComponentOverrides('btn').every((entry) => entry.id !== 'isolated-override'),
  slotAbsent: ui.getSlotItems('slot', undefined).every((entry) => entry.id !== 'isolated-slot'),
  isolatedOwnOverride: isolatedUi
    .getComponentOverrides('btn')
    .some((entry) => entry.id === 'isolated-override'),
  isolatedOwnSlot: isolatedUi.getSlotItems('slot', undefined).some((entry) => entry.id === 'isolated-slot'),
};
isolatedUi.dispose();

export const uiRegistryIsolationHolds = () =>
  uiIsolationSnapshot.overrideAbsent &&
  uiIsolationSnapshot.slotAbsent &&
  uiIsolationSnapshot.isolatedOwnOverride &&
  uiIsolationSnapshot.isolatedOwnSlot;

// --- display adapter, enhancer isolation, and node-renderer registry --------

const displayErrors: string[] = [];
const displayAdapter = createDisplayAdapter([
  {
    id: 'builtin',
    pluginId: 'builtin',
    priority: 0,
    translate: () => ({
      id: 'display-unit',
      sourcePluginId: 'builtin',
      title: 'base',
      body: { type: 'text' as const, text: 'base' },
    }),
  },
  {
    id: 'exploding',
    pluginId: 'plugin-a',
    priority: 10,
    translate: () => {
      throw new Error('boom');
    },
  },
]);
const displayRuntimeA = createDisplayRuntime({
  adapter: displayAdapter,
  enhancers: { renderMarkdown: (content) => `A:${content}` },
  nodeRenderers: { sparkline: () => 'a-sparkline' },
  onError: (event) => {
    displayErrors.push(`${event.pluginId ?? ''}:${event.error.message}`);
  },
});
const displayRuntimeB = createDisplayRuntime({
  enhancers: { renderMarkdown: (content) => `B:${content}` },
});
const displayInput = {
  id: 'display-input',
  domain: 'transcript.block' as const,
  kind: 'text',
  surface: 'transcript' as const,
  payload: null,
  context: { compact: false },
};
const displayTranslated = displayRuntimeA.adapter.translate(displayInput);
displayRuntimeA.reportError({ pluginId: 'plugin-report', error: new Error('reported') });
const displayErrorsWithReport = displayErrors.length;
const displayEnhancerA = displayRuntimeA.getEnhancers().renderMarkdown?.('x');
const displayEnhancerB = displayRuntimeB.getEnhancers().renderMarkdown?.('x');
const displayEnhancerIsolation =
  displayEnhancerA === 'A:x' &&
  displayEnhancerB === 'B:x' &&
  displayRuntimeA.getEnhancers().renderMarkdown !== displayRuntimeB.getEnhancers().renderMarkdown;
const displayNodeIsolatedFromB = !displayRuntimeB.nodeRenderers.has('sparkline');
const displayNodeStop = displayRuntimeA.registerNodeRenderer('custom-node', () => null, {
  pluginId: 'plugin-node',
});
const displayNodePluginId = displayRuntimeA.nodeRenderers.resolve('custom-node')?.pluginId ?? '';
displayNodeStop();
const displayNodeStopped = !displayRuntimeA.nodeRenderers.has('custom-node');

const displayRegistry = createDisplayNodeRendererRegistry({
  builtin: () => null,
});
const displayRegistryVersionBefore = displayRegistry.getSnapshot();
const displayRegistryStop = displayRegistry.register('sparkline', () => null, {
  pluginId: 'plugin-b',
});
const displayRegistryIsolated =
  !displayRuntimeA.nodeRenderers.has('builtin') && displayRegistry.has('builtin');
const displayRegistryResolved = displayRegistry.resolve('sparkline')?.pluginId === 'plugin-b';
const displayRegistryVersionBumped = displayRegistry.getSnapshot() === displayRegistryVersionBefore + 1;
displayRegistryStop();
const displayRegistryRemoved = !displayRegistry.has('sparkline') && displayRegistry.has('builtin');

displayRuntimeA.dispose();
displayAdapter.translate(displayInput);
const displayErrorsAfterDispose = displayErrors.length;

export const displayTranslatorErrorReported = () =>
  displayTranslated?.title === 'base' &&
  displayErrorsWithReport === 2 &&
  displayErrors[0] === 'plugin-a:boom' &&
  displayErrors[1] === 'plugin-report:reported';

export const displayRuntimeEnhancerIsolationHolds = () => displayEnhancerIsolation;

export const displayNodeRendererRegistryHolds = () =>
  displayNodePluginId === 'plugin-node' &&
  displayNodeStopped &&
  displayNodeIsolatedFromB &&
  displayRegistryIsolated &&
  displayRegistryResolved &&
  displayRegistryVersionBumped &&
  displayRegistryRemoved;

export const displayRuntimeDisposeDetachesAdapter = () =>
  displayErrorsAfterDispose === displayErrorsWithReport;
