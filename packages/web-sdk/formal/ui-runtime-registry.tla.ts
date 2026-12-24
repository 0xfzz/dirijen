/**
 * DIRECT — exercises the web-sdk UI surface that plugins render through:
 * `packages/web-sdk/src/ui/runtime/plugin-runtime-registry.ts`
 * (`registerComponentOverride`/`getComponentOverrides` priority+pluginId
 * ordering and idempotent unregister, `registerSlotItem`/`getSlotItems`
 * order+id ordering, `when` filtering with per-item error isolation,
 * `subscribePluginUiRuntime`/`getPluginUiRuntimeSnapshot` version emission),
 * `packages/web-sdk/src/ui/lib/typography.ts` (role -> utility mapping is total
 * and distinct), `packages/web-sdk/src/ui/lib/control-classes.ts` (bottom-sheet
 * geometry tokens agree), `packages/web-sdk/src/ui/lib/format.ts` (path, time,
 * size and title helpers), `packages/web-sdk/src/ui/lib/schema-validation.ts`
 * (shared field validators) and `packages/web-sdk/src/ui/lib/utils.ts` (`cn`
 * merge behaviour).
 *
 * State: registry version/listener counter, resolved override ids, resolved
 * slot ids, `when`-error reporting, and one-shot disposal flags.
 * Bounds: 2 component overrides over 1 target, 3 slot items over 1 slot, one
 * listener; each disposal action runs once.
 * No constraints or symmetry reductions.
 * Exclusions: the equal-priority/equal-order `localeCompare` tie-breaks in
 * `getComponentOverrides`/`getSlotItems` (TLA-ts's Node realm has no Intl);
 * `resolvePortalContainer` needs a live `document` (DOM realm);
 * `copyToClipboard` needs `navigator.clipboard`; the `format: 'uri'` validator
 * needs `URL`; `formatRelativeTime`'s `toLocaleDateString` branch (>= 7 days)
 * needs Intl/Date formatting.
 */

import {
  BOTTOM_SHEET_SURFACE,
  CHOICE_CONTROL_SURFACE,
  FIELD_CONTROL_SURFACE,
  SEGMENTED_THUMB_ACTIVE,
  SEGMENTED_TRACK,
} from '../src/ui/lib/control-classes.ts';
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
import { cn } from '../src/ui/lib/utils.ts';
import {
  getComponentOverrides,
  getPluginUiRuntimeSnapshot,
  getSlotItems,
  registerComponentOverride,
  registerSlotItem,
  subscribePluginUiRuntime,
} from '../src/ui/runtime/plugin-runtime-registry.ts';

// --- plugin runtime registry -------------------------------------------------

let listenerCalls = 0;
const unsubscribeListener = subscribePluginUiRuntime(() => {
  listenerCalls += 1;
});

const unregisterLow = registerComponentOverride({
  id: 'low',
  targetId: 'btn',
  mode: 'wrap',
  priority: 0,
  pluginId: 'a',
});
const unregisterHigh = registerComponentOverride({
  id: 'high',
  targetId: 'btn',
  mode: 'replace',
  priority: 1,
  pluginId: 'b',
});
const unregisterSlotLate = registerSlotItem({
  id: 'late',
  slotId: 'slot',
  order: 1,
  pluginId: 'b',
  render: () => 'late',
});
registerSlotItem({
  id: 'early',
  slotId: 'slot',
  order: 0,
  pluginId: 'a',
  render: () => 'early',
});
registerSlotItem({
  id: 'throwing',
  slotId: 'slot',
  order: 2,
  pluginId: 'a',
  when: () => {
    throw new Error('boom');
  },
  render: () => 'throwing',
});

let overrideIds: string[] = getComponentOverrides('btn').map((entry) => entry.id);
let slotIds: string[] = getSlotItems('slot', undefined).map((entry) => entry.id);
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
  const before = getComponentOverrides('btn').map((entry) => entry.id);
  unregisterLow();
  overrideIds = getComponentOverrides('btn').map((entry) => entry.id);
  lowRemovalOk = overrideIds.length === before.length - 1 && !overrideIds.includes('low');
};

export const disposeLowAgain = () => {
  if (!lowDisposed || lowDisposedTwice) return;
  lowDisposedTwice = true;
  idsBeforeSecondDispose = getComponentOverrides('btn').map((entry) => entry.id);
  unregisterLow();
  overrideIds = getComponentOverrides('btn').map((entry) => entry.id);
};

export const disposeSlotLate = () => {
  if (slotLateDisposed) return;
  slotLateDisposed = true;
  const before = getSlotItems('slot', undefined).map((entry) => entry.id);
  unregisterSlotLate();
  slotIds = getSlotItems('slot', undefined).map((entry) => entry.id);
  slotRemovalOk = slotIds.length === before.length - 1 && !slotIds.includes('late');
};

export const collectSlotErrors = () => {
  if (errorCount > 0) return;
  const items = getSlotItems('slot', undefined, (event) => {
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
  const versionBefore = getPluginUiRuntimeSnapshot();
  unregisterHigh();
  probeVersionDelta = getPluginUiRuntimeSnapshot() - versionBefore;
};

export const listenerReceivesEveryChange = () =>
  listenerRemoved ? listenerCalls === callsAtRemoval : listenerCalls === getPluginUiRuntimeSnapshot();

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
  const list = getComponentOverrides('btn');
  if (list.length < 2) return true;
  return (list[0]?.priority ?? 0) > (list[1]?.priority ?? 0);
};

export const disposeRemovedExactlyLow = () => !lowDisposed || lowRemovalOk;

export const slotDisposeRemovedExactlyLate = () => !slotLateDisposed || slotRemovalOk;

export const slotOrderHolds = () => {
  const orders = getSlotItems('slot', undefined).map((entry) => entry.order);
  if (orders.length < 2) return true;
  if (orders.length === 2) return (orders[0] ?? 0) <= (orders[1] ?? 0);
  return (orders[0] ?? 0) <= (orders[1] ?? 0) && (orders[1] ?? 0) <= (orders[2] ?? 0);
};

export const throwingWhenIsIsolated = () => {
  if (errorCount === 0) return true;
  const ids = getSlotItems('slot', undefined).map((entry) => entry.id);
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
  FIELD_CONTROL_SURFACE.includes('focus-visible:ring') &&
  FIELD_CONTROL_SURFACE.includes('aria-invalid:border-destructive') &&
  SEGMENTED_TRACK.includes('bg-muted/75') &&
  SEGMENTED_THUMB_ACTIVE.includes('shadow-elev-1') &&
  CHOICE_CONTROL_SURFACE.includes('hover:bg-control-hover') &&
  BOTTOM_SHEET_SURFACE.formGuard === '[&>form]:flex-auto' &&
  BOTTOM_SHEET_SURFACE.bottomOffset.length > 0 &&
  BOTTOM_SHEET_SURFACE.maxHeight.length > 0 &&
  BOTTOM_SHEET_SURFACE.bottom.includes(BOTTOM_SHEET_SURFACE.bottomOffset) &&
  BOTTOM_SHEET_SURFACE.bottom.includes(BOTTOM_SHEET_SURFACE.maxHeight) &&
  BOTTOM_SHEET_SURFACE.compact.includes(BOTTOM_SHEET_SURFACE.bottomOffset);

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
