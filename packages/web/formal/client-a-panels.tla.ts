/**
 * DIRECT — exercises `packages/web/src/client/panels/plugin-registry.ts`
 * (`createInspectorPanelRegistry`) over inspector panel plugin metadata.
 *
 * State: `lastCase` selects one of 6 registry scenarios; `caseHolds` records
 * the evaluated result.
 * Actions: `checkPanelCase`.
 * Bounds: fixed panel id set `a|b|c|d`, six panel metadata tables covering
 * session-only, wide, pinned and fallback combinations.
 * Properties: `panelCasesHold` — `plugins` preserves input order and identity;
 * `get` resolves only declared ids; `isWide` is true only for explicit
 * `wide: true`; `resolveActiveId` keeps a declared id when it is not
 * session-only or a session exists, otherwise falls back to the first
 * non-session-only panel, then the first panel, then the explicit fallback,
 * then the requested id; explicit fallback wins over the inferred default;
 * an empty registry returns the requested id and never reports wide.
 * Exclusions: React icon/body rendering, panel-pins visibility/cap logic
 * (`panel-pins.tla.ts`), inspector panel plugin registration via extension
 * points.
 */
import type { RightPanelId } from '../src/client/panels/panel-pins.ts';
import {
  createInspectorPanelRegistry,
  type InspectorPanelPlugin,
} from '../src/client/panels/plugin-registry.ts';

type PanelId = 'a' | 'b' | 'c' | 'd';
type CaseId =
  | 'empty_registry'
  | 'get_and_order'
  | 'is_wide_strict'
  | 'resolve_declared'
  | 'resolve_session_only'
  | 'resolve_fallbacks';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const panel = (
  id: PanelId,
  options?: { sessionOnly?: boolean; wide?: boolean },
): InspectorPanelPlugin<PanelId> =>
  ({
    id,
    label: id.toUpperCase(),
    order: 0,
    sessionOnly: options?.sessionOnly ?? false,
    ...(options?.wide !== undefined ? { wide: options.wide } : {}),
    renderIcon: () => null,
    renderBody: () => null,
  }) as unknown as InspectorPanelPlugin<PanelId>;

const evaluate = (id: CaseId): boolean => {
  if (id === 'empty_registry') {
    const registry = createInspectorPanelRegistry<PanelId>([]);
    return (
      registry.plugins.length === 0 &&
      registry.get('a') === undefined &&
      registry.isWide('a') === false &&
      registry.resolveActiveId('a', true) === 'a' &&
      registry.resolveActiveId('b', false) === 'b'
    );
  }
  if (id === 'get_and_order') {
    const plugins = [panel('c'), panel('a'), panel('b')];
    const registry = createInspectorPanelRegistry<PanelId>(plugins);
    return (
      registry.plugins.length === 3 &&
      registry.plugins[0] === plugins[0] &&
      registry.plugins[1] === plugins[1] &&
      registry.plugins[2] === plugins[2] &&
      registry.get('a') === plugins[1] &&
      registry.get('c') === plugins[0] &&
      registry.get('d') === undefined
    );
  }
  if (id === 'is_wide_strict') {
    const registry = createInspectorPanelRegistry<PanelId>([
      panel('a', { wide: true }),
      panel('b', { wide: false }),
      panel('c'),
    ]);
    return (
      registry.isWide('a') === true &&
      registry.isWide('b') === false &&
      registry.isWide('c') === false &&
      registry.isWide('d') === false
    );
  }
  if (id === 'resolve_declared') {
    const registry = createInspectorPanelRegistry<PanelId>([
      panel('a', { wide: true }),
      panel('b', { sessionOnly: true }),
    ]);
    return (
      registry.resolveActiveId('a', true) === 'a' &&
      registry.resolveActiveId('a', false) === 'a' &&
      registry.resolveActiveId('b', true) === 'b' &&
      registry.resolveActiveId('b', false) === 'a'
    );
  }
  if (id === 'resolve_session_only') {
    const registry = createInspectorPanelRegistry<PanelId>([panel('a', { sessionOnly: true })]);
    const withExplicit = createInspectorPanelRegistry<PanelId>(
      [panel('a', { sessionOnly: true }), panel('c')],
      'c',
    );
    return (
      registry.resolveActiveId('a', false) === 'a' &&
      registry.resolveActiveId('a', true) === 'a' &&
      registry.resolveActiveId('d', false) === 'a' &&
      withExplicit.resolveActiveId('a', false) === 'c' &&
      withExplicit.resolveActiveId('d', true) === 'c'
    );
  }
  if (id === 'resolve_fallbacks') {
    const allSessionOnly = createInspectorPanelRegistry<PanelId>(
      [panel('a', { sessionOnly: true }), panel('b', { sessionOnly: true })],
      'd',
    );
    const firstDefaults = createInspectorPanelRegistry<PanelId>([
      panel('a', { sessionOnly: true }),
      panel('b'),
      panel('c'),
    ]);
    const explicitOverridesDefault = createInspectorPanelRegistry<PanelId>(
      [panel('a', { sessionOnly: true }), panel('b'), panel('c')],
      'c',
    );
    return (
      allSessionOnly.resolveActiveId('a', false) === 'd' &&
      allSessionOnly.resolveActiveId('b', false) === 'd' &&
      allSessionOnly.resolveActiveId('d', true) === 'd' &&
      firstDefaults.resolveActiveId('a', false) === 'b' &&
      firstDefaults.resolveActiveId('c', false) === 'c' &&
      explicitOverridesDefault.resolveActiveId('a', false) === 'c' &&
      explicitOverridesDefault.resolveActiveId('b', false) === 'b' &&
      explicitOverridesDefault.resolveActiveId('zzz' as PanelId, false) === 'c'
    );
  }
  return false;
};

export const checkPanelCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluate(id);
};

export const panelCasesHold = () => lastCase === 'none' || caseHolds;

export type _PanelCovers = RightPanelId;
