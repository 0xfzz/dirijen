/**
 * MODELED — mirrors source precedence and layer derivation in
 * `packages/web/src/server/plugins/discovery.ts` (`layerForSource`,
 * `discoverInSource`, `discoverPlugins`, `defaultPluginSources`) against the
 * real `PLUGIN_SOURCE_RANK` table from `@dirijen/web-sdk`
 * (`plugins/manifest.ts`). `discovery.ts` transitively imports
 * `platform/ctx/fs` -> `node:readline`, which TLA-ts cannot load, so the scan
 * order is replicated over bounded source/candidate fixtures.
 *
 * Also models the web host's safe-mode boot policy built on top of those source
 * tiers: only plugins discovered from the trusted `builtin` source tier carry
 * `layer === 'builtin'` and boot under `--safe-mode`; bundled plugins (even
 * with a manifest `layer: 'user'`) are builtin, while workspace/user plugins
 * (even declaring `layer: 'builtin'`) stay user and are skipped.
 *
 * State: `scenario`, `emitted` (source-ordered discovered plugin list),
 * `safetyMode` (`normal|safe`), `bootedIds`, `hasBooted` (ids activated in
 * that mode).
 * Bounds: scenarios over at most 5 sources and 4 candidates per source; source
 * types `builtin|cli|workspace|user|npm`; layers
 * `kernel|builtin|harness|user|override`.
 * No constraints or symmetry reductions.
 * Exclusions: filesystem stat/readdir, `readJsonFile` real FS reads,
 * manifest validation/diagnostics, package-relative host resource resolution
 * (`server-host-resources.tla.ts`), builtin/npm package roots,
 * `packageVersion` fallback, `resolvePluginOrder` (which receives the emitted
 * list and keeps its first occurrence), plugin module loading/hooks.
 */
import type { PluginLayer, PluginSourceType } from '@dirijen/web-sdk';
import { PLUGIN_SOURCE_RANK } from '@dirijen/web-sdk';

type Scenario =
  | 'none'
  | 'reverse_all_tiers_duplicate'
  | 'same_rank_input_order'
  | 'within_source_sort_and_invalid'
  | 'cli_workspace_user_duplicate'
  | 'builtin_overrides_manifest_layer'
  | 'default_bundled_tiers'
  | 'default_sources_deduped';

type SafetyMode = 'normal' | 'safe';

interface Candidate {
  id: string;
  order: number;
  valid: boolean;
  declaredLayer: PluginLayer;
}

interface SourceFixture {
  type: PluginSourceType;
  inputIndex: number;
  candidates: Candidate[];
}

interface EmittedPlugin {
  id: string;
  source: PluginSourceType;
  inputIndex: number;
  order: number;
  layer: PluginLayer;
  manifestLayer: PluginLayer;
}

let scenario: Scenario = 'none';
let emitted: EmittedPlugin[] = [];
let safetyMode: SafetyMode = 'normal';
let bootedIds: string[] = [];
let hasBooted = false;

const SOURCE_TYPES: PluginSourceType[] = ['builtin', 'cli', 'workspace', 'user', 'npm'];

/** Mirrors `defaultPluginSources` tier tagging/dedupe without filesystem checks. */
const defaultSourcesModel = (bundledIsWorkspacePlugins: boolean, includeCli: boolean): SourceFixture[] => {
  const sources: SourceFixture[] = [];
  let index = 0;
  sources.push(sourceFixture('builtin', index, [candidate('bundled', 0, true, 'user')]));
  index += 1;
  if (includeCli) {
    sources.push(sourceFixture('cli', index, [candidate('cli-only', 0, true, 'user')]));
    index += 1;
  }
  if (!bundledIsWorkspacePlugins) {
    sources.push(sourceFixture('workspace', index, [candidate('workspace', 0, true, 'builtin')]));
    index += 1;
  }
  sources.push(sourceFixture('workspace', index, [candidate('legacy', 0, true, 'builtin')]));
  index += 1;
  sources.push(sourceFixture('user', index, [candidate('user', 0, true, 'builtin')]));
  return sources;
};

const layerForSourceModel = (source: PluginSourceType): PluginLayer => {
  if (source === 'builtin') return 'builtin';
  return 'user';
};

const expectedLayer = (source: PluginSourceType): PluginLayer => {
  if (source === 'builtin') return 'builtin';
  if (source === 'cli') return 'user';
  if (source === 'workspace') return 'user';
  if (source === 'user') return 'user';
  return 'user';
};

const candidate = (id: string, order: number, valid: boolean, declaredLayer: PluginLayer): Candidate => ({
  id,
  order,
  valid,
  declaredLayer,
});

const sourceFixture = (
  type: PluginSourceType,
  inputIndex: number,
  candidates: Candidate[],
): SourceFixture => ({ type, inputIndex, candidates });

const sourcesFor = (which: Scenario): SourceFixture[] => {
  if (which === 'reverse_all_tiers_duplicate') {
    return [
      sourceFixture('user', 0, [candidate('dup', 0, true, 'override')]),
      sourceFixture('npm', 1, [candidate('dup', 0, true, 'kernel')]),
      sourceFixture('workspace', 2, [candidate('dup', 0, true, 'builtin')]),
      sourceFixture('builtin', 3, [candidate('dup', 0, true, 'user')]),
      sourceFixture('cli', 4, [candidate('dup', 0, true, 'builtin')]),
    ];
  }
  if (which === 'same_rank_input_order') {
    return [
      sourceFixture('npm', 0, [candidate('n1', 0, true, 'user')]),
      sourceFixture('user', 1, [candidate('u1', 0, true, 'user')]),
      sourceFixture('user', 2, [candidate('u2', 0, true, 'user')]),
    ];
  }
  if (which === 'within_source_sort_and_invalid') {
    return [
      sourceFixture('workspace', 0, [
        candidate('b', 2, true, 'builtin'),
        candidate('bad', 3, false, 'builtin'),
        candidate('direct', 0, true, 'builtin'),
        candidate('a', 1, true, 'builtin'),
      ]),
    ];
  }
  if (which === 'cli_workspace_user_duplicate') {
    return [
      sourceFixture('workspace', 0, [candidate('shared', 0, true, 'builtin')]),
      sourceFixture('user', 1, [candidate('user-only', 0, true, 'kernel')]),
      sourceFixture('cli', 2, [candidate('shared', 0, true, 'builtin')]),
    ];
  }
  if (which === 'builtin_overrides_manifest_layer') {
    return [
      sourceFixture('builtin', 0, [candidate('host', 0, true, 'user')]),
      sourceFixture('user', 1, [candidate('host', 0, true, 'builtin')]),
    ];
  }
  if (which === 'default_bundled_tiers') {
    return defaultSourcesModel(false, false);
  }
  if (which === 'default_sources_deduped') {
    return defaultSourcesModel(true, false);
  }
  return [];
};

const discoverModel = (which: Scenario): EmittedPlugin[] => {
  const ordered = [...sourcesFor(which)].sort(
    (a, b) => PLUGIN_SOURCE_RANK[a.type] - PLUGIN_SOURCE_RANK[b.type],
  );
  const out: EmittedPlugin[] = [];
  for (const source of ordered) {
    const sortedCandidates = [...source.candidates].sort((a, b) => a.order - b.order);
    const layer = layerForSourceModel(source.type);
    for (const entry of sortedCandidates) {
      if (!entry.valid) continue;
      out.push({
        id: entry.id,
        source: source.type,
        inputIndex: source.inputIndex,
        order: entry.order,
        layer,
        manifestLayer: layer,
      });
    }
  }
  return out;
};

export const discover = (which: Scenario) => {
  scenario = which;
  emitted = discoverModel(which);
  safetyMode = 'normal';
  bootedIds = [];
  hasBooted = false;
};

const firstById = (entries: EmittedPlugin[]): EmittedPlugin[] => {
  const out: EmittedPlugin[] = [];
  for (const entry of entries) {
    if (!out.some((item) => item.id === entry.id)) out.push(entry);
  }
  return out;
};

/** Boot the deduped discovered list under normal or `--safe-mode` policy. */
export const boot = (mode: SafetyMode) => {
  safetyMode = mode;
  bootedIds = firstById(emitted)
    .filter((entry) => mode === 'normal' || entry.layer === 'builtin')
    .map((entry) => entry.id);
  hasBooted = true;
};

export const layerTableIsExact = () => {
  for (const source of SOURCE_TYPES) {
    if (layerForSourceModel(source) !== expectedLayer(source)) return false;
  }
  return true;
};

export const sourceRankTableIsExact = () => {
  const builtin = PLUGIN_SOURCE_RANK['builtin'];
  const cli = PLUGIN_SOURCE_RANK['cli'];
  const workspace = PLUGIN_SOURCE_RANK['workspace'];
  const user = PLUGIN_SOURCE_RANK['user'];
  const npm = PLUGIN_SOURCE_RANK['npm'];
  return builtin === 0 && cli === 1 && workspace === 2 && user === 3 && npm === 3;
};

export const emittedLayersComeFromSourceOnly = () => {
  for (const entry of emitted) {
    if (entry.layer !== layerForSourceModel(entry.source)) return false;
    if (entry.manifestLayer !== entry.layer) return false;
  }
  return true;
};

export const nonBuiltinEntriesNeverTrustBuiltinLayer = () => {
  for (const entry of emitted) {
    if (entry.source !== 'builtin' && entry.layer === 'builtin') return false;
    if (entry.source !== 'builtin' && entry.manifestLayer === 'builtin') return false;
  }
  return true;
};

export const emittedOrderIsRankSortedAndStable = () => {
  for (let i = 1; i < emitted.length; i += 1) {
    const prev = emitted[i - 1];
    const next = emitted[i];
    if (prev === undefined || next === undefined) return false;
    const prevRank = PLUGIN_SOURCE_RANK[prev.source];
    const nextRank = PLUGIN_SOURCE_RANK[next.source];
    if (nextRank < prevRank) return false;
    if (nextRank === prevRank && next.inputIndex < prev.inputIndex) return false;
  }
  return true;
};

export const duplicateIdsFirstOccurrenceWinsPrecedence = () => {
  for (let i = 0; i < emitted.length; i += 1) {
    const first = emitted[i];
    if (first === undefined) continue;
    for (let j = i + 1; j < emitted.length; j += 1) {
      const later = emitted[j];
      if (later !== undefined && later.id === first.id) {
        if (PLUGIN_SOURCE_RANK[later.source] < PLUGIN_SOURCE_RANK[first.source]) return false;
      }
    }
  }
  return true;
};

export const invalidManifestCandidatesAreSkipped = () => {
  for (const entry of emitted) {
    if (entry.id === 'bad') return false;
  }
  return true;
};

export const scenarioExpectations = () => {
  if (scenario === 'none') return emitted.length === 0;
  if (scenario === 'reverse_all_tiers_duplicate') {
    if (emitted.length !== 5) return false;
    const sources = emitted.map((entry) => entry.source).join(',');
    if (sources !== 'builtin,cli,workspace,user,npm') return false;
    const first = emitted[0];
    const second = emitted[1];
    return (
      first !== undefined && second !== undefined && first.layer === 'builtin' && second.layer === 'user'
    );
  }
  if (scenario === 'same_rank_input_order') {
    if (emitted.length !== 3) return false;
    const indices = emitted.map((entry) => entry.inputIndex).join(',');
    return indices === '0,1,2';
  }
  if (scenario === 'within_source_sort_and_invalid') {
    const ids = emitted.map((entry) => entry.id).join(',');
    return ids === 'direct,a,b';
  }
  if (scenario === 'cli_workspace_user_duplicate') {
    if (emitted.length !== 3) return false;
    const ids = emitted.map((entry) => entry.id).join(',');
    const layers = emitted.map((entry) => entry.layer).join(',');
    return ids === 'shared,shared,user-only' && layers === 'user,user,user';
  }
  if (scenario === 'builtin_overrides_manifest_layer') {
    if (emitted.length !== 2) return false;
    const first = emitted[0];
    const second = emitted[1];
    return (
      first !== undefined &&
      second !== undefined &&
      first.source === 'builtin' &&
      first.layer === 'builtin' &&
      second.source === 'user' &&
      second.layer === 'user'
    );
  }
  if (scenario === 'default_bundled_tiers') {
    if (emitted.length !== 4) return false;
    const sources = emitted.map((entry) => entry.source).join(',');
    const layers = emitted.map((entry) => entry.layer).join(',');
    const ids = emitted.map((entry) => entry.id).join(',');
    return (
      sources === 'builtin,workspace,workspace,user' &&
      layers === 'builtin,user,user,user' &&
      ids === 'bundled,workspace,legacy,user'
    );
  }
  if (scenario === 'default_sources_deduped') {
    if (emitted.length !== 3) return false;
    const sources = emitted.map((entry) => entry.source).join(',');
    const ids = emitted.map((entry) => entry.id).join(',');
    return sources === 'builtin,workspace,user' && ids === 'bundled,legacy,user';
  }
  return true;
};

export const bootedPluginsAreDiscoveredAndUnique = () => {
  for (let i = 0; i < bootedIds.length; i += 1) {
    const id = bootedIds[i];
    if (id === undefined) return false;
    for (let j = i + 1; j < bootedIds.length; j += 1) {
      if (bootedIds[j] === id) return false;
    }
    if (!emitted.some((entry) => entry.id === id)) return false;
  }
  return true;
};

export const safeModeBootsEveryAndOnlyBuiltinLayer = () => {
  if (!hasBooted || safetyMode !== 'safe') return true;
  for (const entry of firstById(emitted)) {
    const booted = bootedIds.includes(entry.id);
    if (entry.layer === 'builtin' && !booted) return false;
    if (entry.layer !== 'builtin' && booted) return false;
  }
  return true;
};

export const normalModeBootsEveryDiscoveredPlugin = () => {
  if (!hasBooted || safetyMode !== 'normal') return true;
  const deduped = firstById(emitted);
  if (bootedIds.length !== deduped.length) return false;
  for (const entry of deduped) {
    if (!bootedIds.includes(entry.id)) return false;
  }
  return true;
};

export const safeModeBundledBootList = () => {
  if (!hasBooted || scenario !== 'default_bundled_tiers' || safetyMode !== 'safe') return true;
  return bootedIds.join(',') === 'bundled';
};

export const normalModeBundledBootList = () => {
  if (!hasBooted || scenario !== 'default_bundled_tiers' || safetyMode !== 'normal') return true;
  return bootedIds.join(',') === 'bundled,workspace,legacy,user';
};
