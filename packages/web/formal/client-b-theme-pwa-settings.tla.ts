/**
 * DIRECT/MODELED — exercises client theme preference, PWA registration/update
 * policy, and settings-section catalog/selection seams:
 * `src/client/lib/theme-preference.ts` (delegate of `theme/index.ts`),
 * `src/client/pwa/service-worker-policy.ts` (pure policy of `pwa/register.ts`),
 * `src/client/lib/settings-sections.ts` (delegate of
 * `settings/sections.tsx` and `settings/settings-dialog.tsx`). Also imports
 * `theme/index.ts` directly to check its re-exported `resolveTheme`, and
 * `pwa/register.ts` directly to exercise its no-DOM `registerServiceWorker` /
 * `dispose` guard.
 *
 * Blocking reason / source mapping: the controller-change listener in
 * `pwa/register.ts` (`onControllerChange`) is wired to browser globals
 * (`window`, `document.activeElement`, `navigator.serviceWorker`,
 * `window.location.reload`, `setInterval`/`focus`/`visibilitychange`). Those
 * DOM/browser globals and async update timers are unavailable in the TLA-ts
 * realm, so the small controller-change state machine below is modeled from
 * `register.ts` lines 47-63 using the directly imported pure
 * `controllerChangeDecision` policy (`service-worker-policy.ts`); the
 * registration gate `shouldRegisterServiceWorker` is imported directly.
 *
 * State: `lastCase` selects one of the theme/pwa/settings fixture scenarios;
 * `caseHolds` records the result; plus a controller-change state machine:
 * `controlled`, `reloading`, `unsavedInput`, `reloads` (0..1).
 * Actions: `checkThemePwaSettingsCase`, `controllerChange`, `setUnsavedInput`.
 * Bounds: fixed preference/system/theme lists, gate booleans, controller state.
 * Properties: theme preference resolves explicit choices over OS theme and
 * falls back to system; stored bare/system/invalid values become no preference;
 * storage action removes for system and writes explicit values; registered
 * theme class plans remove all registered classes and add only the selected
 * existing class; the theme option/prepaint contract stays single-sourced;
 * service-worker registration requires browser + SW + production
 * + not already registered and its no-DOM entry is a safe no-throw no-op;
 * controller change adopts the first controller, skips while reloading or an
 * editable field has text, and otherwise reloads at most once; built-in
 * settings ids/orders are unique and ascending with non-empty labels, selection
 * preserves contributed entries and falls back to the first section, section id
 * constants/frame metadata agree, and the selected id falls back to uncontrolled
 * only when no sections exist.
 * Exclusions: DOM classList/storage/matchMedia mutations, MutationObserver,
 * actual ServiceWorker registration/update timers, window reload, React
 * icon/render contributions, extension point contribution delivery, CSS.
 *
 * @covers packages/web/src/client/lib/theme-preference.ts
 * @covers packages/web/src/client/theme/index.ts
 * @covers packages/web/src/client/theme/theme-contract.ts
 * @covers packages/web/src/client/pwa/service-worker-policy.ts
 * @covers packages/web/src/client/pwa/register.ts
 * @covers packages/web/src/client/lib/settings-sections.ts
 * @covers packages/web/src/client/settings/sections.tsx
 * @covers packages/web/src/client/settings/settings-dialog.tsx
 */
import {
  BUILTIN_SETTINGS_SECTION_IDS,
  BUILTIN_SETTINGS_SECTIONS,
  DEFAULT_SETTINGS_SECTION_ID,
  SETTINGS_SECTION_IDS,
  settingsSectionFrameMode,
  settingsSectionSelected,
} from '../src/client/lib/settings-sections.ts';
import {
  parseStoredThemePreference,
  type RegisteredThemeLike,
  registeredThemeClassPlan,
  resolveTheme,
  type Theme,
  type ThemePreference,
  themeStorageAction,
} from '../src/client/lib/theme-preference.ts';
import { dispose, registerServiceWorker } from '../src/client/pwa/register.ts';
import {
  controllerChangeDecision,
  shouldRegisterServiceWorker,
} from '../src/client/pwa/service-worker-policy.ts';
import { resolveTheme as themeIndexResolveTheme } from '../src/client/theme/index.ts';
import { PREPAINT_CONTRACT, THEME_OPTIONS, themeOptionLabel } from '../src/client/theme/theme-contract.ts';

type CaseId =
  | 'theme_resolution'
  | 'theme_stored_parse'
  | 'theme_storage_action'
  | 'theme_class_plan'
  | 'theme_index_reexport'
  | 'pwa_register_gate'
  | 'pwa_register_no_dom'
  | 'pwa_controller_matrix'
  | 'settings_catalog_invariants'
  | 'settings_selection_fallback'
  | 'settings_selection_preserves';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const evaluate = (id: CaseId): boolean => {
  if (id === 'theme_resolution') {
    const prefs: readonly (ThemePreference | null)[] = ['light', 'dark', 'system', null];
    const systems: readonly Theme[] = ['light', 'dark'];
    let resolutionOk = true;
    for (const pref of prefs) {
      for (const system of systems) {
        const expected = pref === 'light' || pref === 'dark' ? pref : system;
        if (resolveTheme(pref, system) !== expected) resolutionOk = false;
      }
    }
    const optionContractOk =
      THEME_OPTIONS.length === 3 &&
      THEME_OPTIONS[0]?.value === 'light' &&
      THEME_OPTIONS[0]?.label === 'Light' &&
      THEME_OPTIONS[0]?.menuLabel === 'Light' &&
      THEME_OPTIONS[1]?.value === 'dark' &&
      THEME_OPTIONS[1]?.label === 'Dark' &&
      THEME_OPTIONS[2]?.value === 'system' &&
      THEME_OPTIONS[2]?.label === 'System' &&
      THEME_OPTIONS[2]?.menuLabel === 'System' &&
      themeOptionLabel('system', 'settings') === 'System' &&
      themeOptionLabel('system', 'menu') === 'System' &&
      PREPAINT_CONTRACT.themeStorageKey === 'dirijen-web:theme' &&
      PREPAINT_CONTRACT.animationsStorageKey === 'dirijen-web:animations' &&
      PREPAINT_CONTRACT.lightQuery === '(prefers-color-scheme: light)' &&
      PREPAINT_CONTRACT.darkClass === 'dark' &&
      PREPAINT_CONTRACT.animationsAttribute === 'data-animations';
    return resolutionOk && optionContractOk;
  }
  if (id === 'theme_stored_parse') {
    return (
      parseStoredThemePreference('light') === 'light' &&
      parseStoredThemePreference('dark') === 'dark' &&
      parseStoredThemePreference('system') === null &&
      parseStoredThemePreference('sepia') === null &&
      parseStoredThemePreference(null) === null &&
      parseStoredThemePreference('') === null
    );
  }
  if (id === 'theme_storage_action') {
    const light = themeStorageAction('light');
    const dark = themeStorageAction('dark');
    const system = themeStorageAction('system');
    return (
      light.op === 'write' &&
      light.value === 'light' &&
      dark.op === 'write' &&
      dark.value === 'dark' &&
      system.op === 'remove'
    );
  }
  if (id === 'theme_class_plan') {
    const registered: readonly RegisteredThemeLike[] = [
      { id: 'sepia', className: 'theme-sepia' },
      { id: 'ocean' },
      { id: 'midnight', className: 'theme-midnight' },
    ];
    const none = registeredThemeClassPlan(registered, null);
    const sepia = registeredThemeClassPlan(registered, 'sepia');
    const ocean = registeredThemeClassPlan(registered, 'ocean');
    const missing = registeredThemeClassPlan(registered, 'missing');
    return (
      none.remove.length === 2 &&
      none.remove.includes('theme-sepia') &&
      none.remove.includes('theme-midnight') &&
      none.add === null &&
      sepia.add === 'theme-sepia' &&
      ocean.add === null &&
      missing.add === null &&
      registeredThemeClassPlan([], 'sepia').remove.length === 0
    );
  }
  if (id === 'theme_index_reexport') {
    return (
      themeIndexResolveTheme('dark', 'light') === 'dark' && themeIndexResolveTheme(null, 'dark') === 'dark'
    );
  }
  if (id === 'pwa_register_gate') {
    return (
      shouldRegisterServiceWorker({
        browser: false,
        hasServiceWorker: true,
        nodeEnv: 'production',
        alreadyRegistered: false,
      }) === false &&
      shouldRegisterServiceWorker({
        browser: true,
        hasServiceWorker: false,
        nodeEnv: 'production',
        alreadyRegistered: false,
      }) === false &&
      shouldRegisterServiceWorker({
        browser: true,
        hasServiceWorker: true,
        nodeEnv: 'development',
        alreadyRegistered: false,
      }) === false &&
      shouldRegisterServiceWorker({
        browser: true,
        hasServiceWorker: true,
        nodeEnv: undefined,
        alreadyRegistered: false,
      }) === false &&
      shouldRegisterServiceWorker({
        browser: true,
        hasServiceWorker: true,
        nodeEnv: 'production',
        alreadyRegistered: true,
      }) === false &&
      shouldRegisterServiceWorker({
        browser: true,
        hasServiceWorker: true,
        nodeEnv: 'production',
        alreadyRegistered: false,
      }) === true
    );
  }
  if (id === 'pwa_controller_matrix') {
    return (
      controllerChangeDecision({ controlled: false, reloading: false, hasUnsavedInput: false }) === 'adopt' &&
      controllerChangeDecision({ controlled: false, reloading: true, hasUnsavedInput: true }) === 'adopt' &&
      controllerChangeDecision({ controlled: true, reloading: true, hasUnsavedInput: false }) === 'skip' &&
      controllerChangeDecision({ controlled: true, reloading: false, hasUnsavedInput: true }) === 'skip' &&
      controllerChangeDecision({ controlled: true, reloading: false, hasUnsavedInput: false }) === 'reload'
    );
  }
  if (id === 'pwa_register_no_dom') {
    registerServiceWorker();
    dispose();
    return true;
  }
  if (id === 'settings_catalog_invariants') {
    const ids = new Set<string>();
    const orders = new Set<number>();
    let previousOrder = 0;
    for (const section of BUILTIN_SETTINGS_SECTIONS) {
      if (ids.has(section.id) || orders.has(section.order)) return false;
      if (section.order <= previousOrder) return false;
      if (section.title.trim() === '' || section.description.trim() === '') return false;
      ids.add(section.id);
      orders.add(section.order);
      previousOrder = section.order;
    }
    const frameContractOk =
      DEFAULT_SETTINGS_SECTION_ID === 'general' &&
      SETTINGS_SECTION_IDS.general === 'general' &&
      SETTINGS_SECTION_IDS.coordinationCatalog === 'coordination-catalog' &&
      settingsSectionFrameMode('harnesses') === 'self' &&
      settingsSectionFrameMode('plugins') === 'self' &&
      settingsSectionFrameMode('general') === 'overridable' &&
      settingsSectionFrameMode('plugin:custom') === 'overridable';
    return (
      BUILTIN_SETTINGS_SECTIONS.length === 9 &&
      BUILTIN_SETTINGS_SECTION_IDS.length === 9 &&
      BUILTIN_SETTINGS_SECTION_IDS[0] === 'general' &&
      BUILTIN_SETTINGS_SECTION_IDS[8] === 'shortcuts' &&
      !Object.keys(SETTINGS_SECTION_IDS).includes('tools') &&
      ids.has('coordination-catalog') &&
      ids.has('coordination-recipes') &&
      frameContractOk
    );
  }
  if (id === 'settings_selection_fallback') {
    const sections = [{ id: 'general' }, { id: 'appearance' }];
    return (
      settingsSectionSelected(sections, 'general')?.id === 'general' &&
      settingsSectionSelected(sections, 'missing')?.id === 'general' &&
      settingsSectionSelected([], 'general') === undefined
    );
  }
  if (id === 'settings_selection_preserves') {
    const custom = { id: 'plugin:custom', pluginId: 'p1', sdk: null, spec: { title: 'Custom' } };
    const sections = [{ id: 'general', pluginId: 'host' }, custom];
    const found = settingsSectionSelected(sections, 'plugin:custom');
    return (
      found === custom &&
      found.pluginId === 'p1' &&
      custom.spec.title === 'Custom' &&
      settingsSectionSelected(sections, 'missing')?.pluginId === 'host'
    );
  }
  return false;
};

export const checkThemePwaSettingsCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

/** Controller-change state machine mirroring the production registration listener. */
let controlled = false;
let reloading = false;
let unsavedInput = false;
let reloads: 0 | 1 = 0;

export const controllerChange = () => {
  if (reloads >= 1 && controlled && reloading) return;
  const decision = controllerChangeDecision({ controlled, reloading, hasUnsavedInput: unsavedInput });
  if (decision === 'adopt') controlled = true;
  else if (decision === 'reload' && reloads === 0) {
    reloading = true;
    reloads = 1;
  }
};

export const setUnsavedInput = (value: boolean) => {
  unsavedInput = value;
};

export const themePwaSettingsCasesHold = () => lastCase === 'none' || caseHolds;
export const pwaReloadsAtMostOnce = () => reloads <= 1;
export const controllerChangeInvariants = () =>
  (!reloading || controlled) && (reloads === 0 || (reloading && reloads === 1));
