/**
 * MODELED + DIRECT TIER METADATA — mirrors the catalog merge/precedence,
 * anti-downgrade, recommend selection and tier-trust permission-mode rules in
 * `packages/coordination/src/catalog.ts` (`loadMergedRaw`, `sortEntries`,
 * `minCostTier`/`maxCostTier`, `recommend`, `allowedPermissionMode`). Direct
 * import of `catalog.ts` is blocked: it pulls `authority.ts`, which imports
 * `node:crypto` (TLA-ts cannot load), and also uses `node:path`,
 * `@dirijen/platform` JSON/atomic writes and live `Dirijen` enrichment. The
 * pure declarative tier registry/specs ARE imported directly from
 * `packages/coordination/src/catalog/tiers.ts` (`CatalogTierRegistry`,
 * `BUILTIN_CATALOG_TIERS`) plus `COST_TIER_RANK` from `types.ts`; the
 * built-in merge/selection rules are replicated here against bounded catalog
 * presets and checked against the imported tier metadata/precedence/trust.
 *
 * State: `entries` (ordered raw catalog rows up to length 3, distinct presets
 * from 8: db/user/workspace tiers across profile ids `p1|p2|p3`, adapters
 * `a1|a2`, models `m1|m2`, cost tiers, capability sets, priorities, enabled
 * and resolved readiness).
 * Actions: `addEntry(preset)` (append until 3 distinct presets).
 * Bounds: 8 raw presets, at most 3 entries; profile ids `p1|p2|p3` (used as
 * the deterministic lexicographic tie-break equivalent of `localeCompare` for
 * these literals); readiness/enabled/priority are encoded directly on presets
 * instead of live adapter/model enrichment; 12 curated recommend match
 * presets covering capability requirements, default/explicit maxCostTier,
 * preferredCostTier, adapterId and excludeProfiles; direct registry checks
 * cover a data-only custom `team` tier registration and duplicate rejection.
 * No constraints or symmetry reductions.
 * Exclusions: JSON parse errors/strict validation, file locks/atomic writes,
 * slug validation, `upsert`/`remove` scopes, `list` filter options other than
 * recommend's, `get`, `discoverAdapterModels`, live adapter probe/auth/model
 * resolution (`enrichEntry`), `resolveSpawnTarget` cost/uncataloged/profile
 * branches (only its permission-mode suppression helper is modeled),
 * `localeCompare` tie-break beyond ids `p1|p2|p3`, filesystem path rendering
 * for custom tiers.
 */
import { BUILTIN_CATALOG_TIERS, CatalogTierRegistry } from '../src/catalog/tiers.ts';
import { COST_TIER_RANK, CoordError } from '../src/types.ts';

type Source = 'db' | 'user' | 'workspace';
type ProfileId = 'p1' | 'p2' | 'p3';
type AdapterId = 'a1' | 'a2';
type ModelId = 'm1' | 'm2';
type CostTier = 'free' | 'economy' | 'standard' | 'frontier';
type Capability = 'code' | 'review';
type PermissionPreset = 'none' | 'ask' | 'accept' | 'bypass';

type EntryPreset =
  | 'db_p1_frontier_a1m1_code'
  | 'user_p1_economy_a2m2_review'
  | 'ws_p1_free_a1m1_code'
  | 'ws_p1_free_a2m2_both'
  | 'db_p2_standard_a1m2_review'
  | 'ws_p2_free_a1m2_both'
  | 'ws_p3_free_a1m1_code_prio9'
  | 'db_p3_frontier_a2m2_disabled';

type MatchPreset =
  | 'none_caps_default_any'
  | 'code_caps_default_any'
  | 'review_caps_default_any'
  | 'both_caps_default_any'
  | 'code_caps_frontier_any'
  | 'code_caps_pref_frontier_any'
  | 'review_caps_pref_economy_any'
  | 'code_caps_default_adapter_a1'
  | 'review_caps_default_adapter_a2'
  | 'code_caps_default_exclude_p1'
  | 'review_caps_default_exclude_p2'
  | 'both_caps_free_any';

interface EntryView {
  readonly id: ProfileId;
  readonly source: Source;
  readonly adapterId: AdapterId;
  readonly model: ModelId;
  readonly costTier: CostTier;
  readonly capabilities: readonly Capability[];
  readonly priority: number;
  readonly enabled: boolean;
  readonly ready: boolean;
  readonly permissionMode: PermissionPreset;
}

interface MatchView {
  readonly capabilities: readonly Capability[];
  readonly maxCostTier: CostTier;
  readonly preferredCostTier: CostTier | 'none';
  readonly adapterId: AdapterId | 'any';
  readonly excludeProfiles: ProfileId | 'none';
}

const PROFILE_IDS: readonly ProfileId[] = ['p1', 'p2', 'p3'];

let entries: EntryPreset[] = [];

const entryOf = (preset: EntryPreset): EntryView => {
  if (preset === 'user_p1_economy_a2m2_review') {
    return {
      id: 'p1',
      source: 'user',
      adapterId: 'a2',
      model: 'm2',
      costTier: 'economy',
      capabilities: ['review'],
      priority: 1,
      enabled: true,
      ready: true,
      permissionMode: 'accept',
    };
  }
  if (preset === 'ws_p1_free_a1m1_code') {
    return {
      id: 'p1',
      source: 'workspace',
      adapterId: 'a1',
      model: 'm1',
      costTier: 'free',
      capabilities: ['code'],
      priority: 0,
      enabled: true,
      ready: true,
      permissionMode: 'bypass',
    };
  }
  if (preset === 'ws_p1_free_a2m2_both') {
    return {
      id: 'p1',
      source: 'workspace',
      adapterId: 'a2',
      model: 'm2',
      costTier: 'free',
      capabilities: ['code', 'review'],
      priority: 2,
      enabled: true,
      ready: true,
      permissionMode: 'bypass',
    };
  }
  if (preset === 'db_p2_standard_a1m2_review') {
    return {
      id: 'p2',
      source: 'db',
      adapterId: 'a1',
      model: 'm2',
      costTier: 'standard',
      capabilities: ['review'],
      priority: 3,
      enabled: true,
      ready: true,
      permissionMode: 'ask',
    };
  }
  if (preset === 'ws_p2_free_a1m2_both') {
    return {
      id: 'p2',
      source: 'workspace',
      adapterId: 'a1',
      model: 'm2',
      costTier: 'free',
      capabilities: ['code', 'review'],
      priority: 0,
      enabled: true,
      ready: true,
      permissionMode: 'bypass',
    };
  }
  if (preset === 'ws_p3_free_a1m1_code_prio9') {
    return {
      id: 'p3',
      source: 'workspace',
      adapterId: 'a1',
      model: 'm1',
      costTier: 'free',
      capabilities: ['code'],
      priority: 9,
      enabled: true,
      ready: true,
      permissionMode: 'bypass',
    };
  }
  if (preset === 'db_p3_frontier_a2m2_disabled') {
    return {
      id: 'p3',
      source: 'db',
      adapterId: 'a2',
      model: 'm2',
      costTier: 'frontier',
      capabilities: ['code', 'review'],
      priority: 0,
      enabled: false,
      ready: false,
      permissionMode: 'ask',
    };
  }
  return {
    id: 'p1',
    source: 'db',
    adapterId: 'a1',
    model: 'm1',
    costTier: 'frontier',
    capabilities: ['code'],
    priority: 0,
    enabled: true,
    ready: true,
    permissionMode: 'ask',
  };
};

const minCostTier = (a: CostTier, b: CostTier): CostTier => (COST_TIER_RANK[a] <= COST_TIER_RANK[b] ? a : b);
const maxCostTier = (a: CostTier, b: CostTier): CostTier => (COST_TIER_RANK[a] >= COST_TIER_RANK[b] ? a : b);
const idOrder = (id: ProfileId): number => (id === 'p1' ? 0 : id === 'p2' ? 1 : 2);

const lastOfSource = (source: Source, id: ProfileId): EntryPreset | 'none' => {
  let found: EntryPreset | 'none' = 'none';
  for (const preset of entries) {
    const view = entryOf(preset);
    if (view.source === source && view.id === id) found = preset;
  }
  return found;
};

const sortEntries = (list: readonly EntryView[], preferredCostTier: CostTier | 'none'): EntryView[] => {
  return [...list].sort((a, b) => {
    if (preferredCostTier !== 'none') {
      const aPref = a.costTier === preferredCostTier ? 0 : 1;
      const bPref = b.costTier === preferredCostTier ? 0 : 1;
      if (aPref !== bPref) return aPref - bPref;
    }
    const costDiff = COST_TIER_RANK[a.costTier] - COST_TIER_RANK[b.costTier];
    if (costDiff !== 0) return costDiff;
    if (b.priority !== a.priority) return b.priority - a.priority;
    return idOrder(a.id) - idOrder(b.id);
  });
};

const trustedEntries = (): EntryView[] => {
  const trusted: EntryView[] = [];
  for (const id of PROFILE_IDS) {
    const user = lastOfSource('user', id);
    const db = lastOfSource('db', id);
    const chosen = user !== 'none' ? user : db;
    if (chosen !== 'none') trusted.push(entryOf(chosen));
  }
  return trusted;
};

const mergedEntries = (): EntryView[] => {
  const trusted = trustedEntries();
  const merged: EntryView[] = [];
  for (const id of PROFILE_IDS) {
    const workspace = lastOfSource('workspace', id);
    if (workspace !== 'none') {
      const raw = entryOf(workspace);
      let floor: CostTier | 'none' = 'none';
      for (const row of trusted) {
        if (row.adapterId !== raw.adapterId || row.model !== raw.model) continue;
        floor = floor === 'none' ? row.costTier : minCostTier(floor, row.costTier);
      }
      const costTier = floor === 'none' ? raw.costTier : maxCostTier(raw.costTier, floor);
      merged.push({
        id: raw.id,
        source: raw.source,
        adapterId: raw.adapterId,
        model: raw.model,
        costTier,
        capabilities: raw.capabilities,
        priority: raw.priority,
        enabled: raw.enabled,
        ready: raw.ready,
        permissionMode: raw.permissionMode,
      });
      continue;
    }
    const user = lastOfSource('user', id);
    const db = lastOfSource('db', id);
    const chosen = user !== 'none' ? user : db;
    if (chosen !== 'none') {
      const raw = entryOf(chosen);
      merged.push(raw);
    }
  }
  return sortEntries(merged, 'none');
};

const matchViewOf = (preset: MatchPreset): MatchView => {
  if (preset === 'none_caps_default_any') {
    return {
      capabilities: [],
      maxCostTier: 'standard',
      preferredCostTier: 'none',
      adapterId: 'any',
      excludeProfiles: 'none',
    };
  }
  if (preset === 'code_caps_default_any') {
    return {
      capabilities: ['code'],
      maxCostTier: 'standard',
      preferredCostTier: 'none',
      adapterId: 'any',
      excludeProfiles: 'none',
    };
  }
  if (preset === 'review_caps_default_any') {
    return {
      capabilities: ['review'],
      maxCostTier: 'standard',
      preferredCostTier: 'none',
      adapterId: 'any',
      excludeProfiles: 'none',
    };
  }
  if (preset === 'both_caps_default_any') {
    return {
      capabilities: ['code', 'review'],
      maxCostTier: 'standard',
      preferredCostTier: 'none',
      adapterId: 'any',
      excludeProfiles: 'none',
    };
  }
  if (preset === 'code_caps_frontier_any') {
    return {
      capabilities: ['code'],
      maxCostTier: 'frontier',
      preferredCostTier: 'none',
      adapterId: 'any',
      excludeProfiles: 'none',
    };
  }
  if (preset === 'code_caps_pref_frontier_any') {
    return {
      capabilities: ['code'],
      maxCostTier: 'frontier',
      preferredCostTier: 'frontier',
      adapterId: 'any',
      excludeProfiles: 'none',
    };
  }
  if (preset === 'review_caps_pref_economy_any') {
    return {
      capabilities: ['review'],
      maxCostTier: 'standard',
      preferredCostTier: 'economy',
      adapterId: 'any',
      excludeProfiles: 'none',
    };
  }
  if (preset === 'code_caps_default_adapter_a1') {
    return {
      capabilities: ['code'],
      maxCostTier: 'standard',
      preferredCostTier: 'none',
      adapterId: 'a1',
      excludeProfiles: 'none',
    };
  }
  if (preset === 'review_caps_default_adapter_a2') {
    return {
      capabilities: ['review'],
      maxCostTier: 'standard',
      preferredCostTier: 'none',
      adapterId: 'a2',
      excludeProfiles: 'none',
    };
  }
  if (preset === 'code_caps_default_exclude_p1') {
    return {
      capabilities: ['code'],
      maxCostTier: 'standard',
      preferredCostTier: 'none',
      adapterId: 'any',
      excludeProfiles: 'p1',
    };
  }
  if (preset === 'review_caps_default_exclude_p2') {
    return {
      capabilities: ['review'],
      maxCostTier: 'standard',
      preferredCostTier: 'none',
      adapterId: 'any',
      excludeProfiles: 'p2',
    };
  }
  return {
    capabilities: ['code', 'review'],
    maxCostTier: 'free',
    preferredCostTier: 'none',
    adapterId: 'any',
    excludeProfiles: 'none',
  };
};

const eligibleFor = (match: MatchView): EntryView[] => {
  const eligible: EntryView[] = [];
  for (const entry of mergedEntries()) {
    if (!entry.ready) continue;
    if (match.excludeProfiles !== 'none' && entry.id === match.excludeProfiles) continue;
    if (COST_TIER_RANK[entry.costTier] > COST_TIER_RANK[match.maxCostTier]) continue;
    if (match.adapterId !== 'any' && entry.adapterId !== match.adapterId) continue;
    let missing = false;
    for (const cap of match.capabilities) {
      if (!entry.capabilities.includes(cap)) missing = true;
    }
    if (missing) continue;
    eligible.push(entry);
  }
  return eligible;
};

const recommendModel = (match: MatchView): EntryView | 'none' => {
  const eligible = eligibleFor(match);
  const sorted = sortEntries(eligible, match.preferredCostTier);
  const winner = sorted[0];
  return winner === undefined ? 'none' : winner;
};

const beforeOrder = (a: EntryView, b: EntryView, preferred: CostTier | 'none'): boolean => {
  const aPref = preferred !== 'none' && a.costTier === preferred;
  const bPref = preferred !== 'none' && b.costTier === preferred;
  if (aPref !== bPref) return aPref;
  const rankA = COST_TIER_RANK[a.costTier];
  const rankB = COST_TIER_RANK[b.costTier];
  if (rankA !== rankB) return rankA < rankB;
  if (a.priority !== b.priority) return a.priority > b.priority;
  return idOrder(a.id) < idOrder(b.id);
};

const effectiveForId = (id: ProfileId): EntryView | 'none' => {
  for (const entry of mergedEntries()) {
    if (entry.id === id) return entry;
  }
  return 'none';
};

const permissionModeFor = (entry: EntryView, callerKind: 'coordinator' | 'participant'): PermissionPreset => {
  if (entry.source === 'workspace' && callerKind !== 'coordinator') return 'none';
  return entry.permissionMode;
};

export const addEntry = (preset: EntryPreset) => {
  if (entries.length >= 3) return;
  if (entries.includes(preset)) return;
  entries = [...entries, preset];
};

export const mergedPrecedenceRules = () => {
  for (const id of PROFILE_IDS) {
    const effective = effectiveForId(id);
    const workspace = lastOfSource('workspace', id);
    const user = lastOfSource('user', id);
    const db = lastOfSource('db', id);
    const expectedSource: Source | 'none' =
      workspace !== 'none' ? 'workspace' : user !== 'none' ? 'user' : db !== 'none' ? 'db' : 'none';
    if (expectedSource === 'none') {
      if (effective !== 'none') return false;
      continue;
    }
    if (effective === 'none') return false;
    if (effective.source !== expectedSource) return false;
    if (effective.source === 'workspace') {
      if (workspace === 'none') return false;
      const raw = entryOf(workspace);
      if (effective.adapterId !== raw.adapterId || effective.model !== raw.model) return false;
      if (COST_TIER_RANK[effective.costTier] < COST_TIER_RANK[raw.costTier]) return false;
      let floor: CostTier | 'none' = 'none';
      for (const row of trustedEntries()) {
        if (row.adapterId !== raw.adapterId || row.model !== raw.model) continue;
        floor = floor === 'none' ? row.costTier : minCostTier(floor, row.costTier);
      }
      if (floor !== 'none' && COST_TIER_RANK[effective.costTier] < COST_TIER_RANK[floor]) return false;
      if (floor !== 'none' && effective.costTier !== maxCostTier(raw.costTier, floor)) return false;
      if (floor === 'none' && effective.costTier !== raw.costTier) return false;
    } else {
      const chosen = effective.source === 'user' ? user : db;
      if (chosen === 'none') return false;
      const raw = entryOf(chosen);
      if (
        effective.id !== raw.id ||
        effective.source !== raw.source ||
        effective.adapterId !== raw.adapterId ||
        effective.model !== raw.model ||
        effective.costTier !== raw.costTier ||
        effective.priority !== raw.priority ||
        effective.ready !== raw.ready ||
        effective.enabled !== raw.enabled ||
        effective.permissionMode !== raw.permissionMode
      ) {
        return false;
      }
    }
  }
  return true;
};

export const enabledImpliesReadyOnlyWhenEnabled = () => {
  for (const entry of mergedEntries()) {
    if (entry.ready && !entry.enabled) return false;
  }
  return true;
};

export const recommendSelectionRules = () => {
  const presets: readonly MatchPreset[] = [
    'none_caps_default_any',
    'code_caps_default_any',
    'review_caps_default_any',
    'both_caps_default_any',
    'code_caps_frontier_any',
    'code_caps_pref_frontier_any',
    'review_caps_pref_economy_any',
    'code_caps_default_adapter_a1',
    'review_caps_default_adapter_a2',
    'code_caps_default_exclude_p1',
    'review_caps_default_exclude_p2',
    'both_caps_free_any',
  ];
  for (const preset of presets) {
    const match = matchViewOf(preset);
    const winner = recommendModel(match);
    const eligible = eligibleFor(match);
    if (winner === 'none') {
      if (eligible.length > 0) return false;
      continue;
    }
    if (!winner.ready) return false;
    if (winner.enabled === false) return false;
    if (match.excludeProfiles !== 'none' && winner.id === match.excludeProfiles) return false;
    if (COST_TIER_RANK[winner.costTier] > COST_TIER_RANK[match.maxCostTier]) return false;
    if (match.adapterId !== 'any' && winner.adapterId !== match.adapterId) return false;
    for (const cap of match.capabilities) {
      if (!winner.capabilities.includes(cap)) return false;
    }
    for (const candidate of eligible) {
      if (beforeOrder(candidate, winner, match.preferredCostTier)) return false;
    }
  }
  return true;
};

export const maxCostTierNeverExceededOnRecommend = () => {
  const presets: readonly MatchPreset[] = [
    'none_caps_default_any',
    'code_caps_default_any',
    'review_caps_default_any',
    'both_caps_default_any',
    'code_caps_frontier_any',
    'both_caps_free_any',
  ];
  for (const preset of presets) {
    const match = matchViewOf(preset);
    const winner = recommendModel(match);
    if (winner !== 'none' && COST_TIER_RANK[winner.costTier] > COST_TIER_RANK[match.maxCostTier]) {
      return false;
    }
  }
  return true;
};

export const workspacePermissionModeStrippedForNonCoordinator = () => {
  for (const entry of mergedEntries()) {
    if (entry.source === 'workspace') {
      if (permissionModeFor(entry, 'participant') !== 'none') return false;
      if (permissionModeFor(entry, 'coordinator') !== entry.permissionMode) return false;
    } else {
      if (permissionModeFor(entry, 'participant') !== entry.permissionMode) return false;
      if (permissionModeFor(entry, 'coordinator') !== entry.permissionMode) return false;
    }
  }
  return true;
};

export const entriesBounded = () => entries.length >= 0 && entries.length <= 3;

const builtinTiers = new CatalogTierRegistry();

export const builtinTierSpecsMatchModelAssumptions = () => {
  const list = builtinTiers.list();
  if (list.length !== 3 || BUILTIN_CATALOG_TIERS.length !== 3) return false;
  if (list[0]?.id !== 'db' || list[1]?.id !== 'user' || list[2]?.id !== 'workspace') return false;
  if (builtinTiers.isTrusted('db') !== true) return false;
  if (builtinTiers.isTrusted('user') !== true) return false;
  if (builtinTiers.isTrusted('workspace') !== false) return false;
  const db = builtinTiers.get('db');
  const user = builtinTiers.get('user');
  const workspace = builtinTiers.get('workspace');
  if (db?.storage.kind !== 'database') return false;
  if (
    user?.storage.kind !== 'file' ||
    user.storage.root !== 'stateDir' ||
    user.storage.segments.length !== 1 ||
    user.storage.segments[0] !== 'agent-catalog.json'
  ) {
    return false;
  }
  if (
    workspace?.storage.kind !== 'file' ||
    workspace.storage.root !== 'cwd' ||
    workspace.storage.segments.length !== 2 ||
    workspace.storage.segments[0] !== '.ansambel' ||
    workspace.storage.segments[1] !== 'agent-catalog.json'
  ) {
    return false;
  }
  return true;
};

export const customCatalogTierIsDataOnlyAndPluginAddable = () => {
  const tiers = new CatalogTierRegistry();
  tiers.register({
    id: 'team',
    precedence: 3,
    trusted: false,
    storage: { kind: 'file', root: 'cwd', segments: ['.team', 'agent-catalog.json'] },
    description: 'team shared tier',
  });
  const list = tiers.list();
  const team = tiers.get('team');
  const ordered =
    list.length === 4 &&
    list[0]?.id === 'db' &&
    list[1]?.id === 'user' &&
    list[2]?.id === 'workspace' &&
    list[3]?.id === 'team' &&
    tiers.isTrusted('team') === false &&
    tiers.isTrusted('workspace') === false &&
    tiers.isTrusted('db') === true &&
    team?.precedence === 3 &&
    team?.storage.kind === 'file' &&
    team.storage.root === 'cwd' &&
    team.storage.segments.length === 2 &&
    team.storage.segments[0] === '.team' &&
    team.storage.segments[1] === 'agent-catalog.json';
  if (!ordered) return false;
  let duplicateRejected = false;
  try {
    tiers.register({
      id: 'team',
      precedence: 4,
      trusted: true,
      storage: { kind: 'file', root: 'cwd', segments: ['.team', 'agent-catalog.json'] },
    });
  } catch (error) {
    duplicateRejected = error instanceof CoordError && error.code === 'INVALID_STATE';
  }
  return duplicateRejected;
};
