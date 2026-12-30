/**
 * P9 — Agent Catalog.
 *
 * Declarative `(adapterId, model)` profiles describing capability strengths,
 * anti-guidance, and cost tiers (`free | economy | standard | frontier`).
 * Enriched live against `@dirijen/runtime` adapters/models so `P1.spawn` never
 * blindly launches an ambient default or accidentally triggers an expensive
 * frontier model.
 *
 * Zero hardcoded vendor harness names or model strings exist here; all profiles
 * are host/workspace data validated dynamically against `dirijen.adapters`.
 */

import { join, resolve } from 'node:path';
import type { AdapterInfo, Dirijen, Model } from '@dirijen/protocol';
import { errorMessage } from '@dirijen/protocol';
import { CatalogTierRegistry, type CatalogTierSpec } from './catalog/tiers.ts';
import { type CoordinationFsPort, defaultCoordinationFs } from './io-ports.ts';
import { createKeyedMutex } from './lock/keyed-mutex.ts';
import type { CoordStore } from './store.ts';
import {
  type AgentCatalogEntry,
  type CatalogMatchInput,
  type CatalogPort,
  type CatalogTierId,
  COST_TIER_RANK,
  CoordError,
  type CostTier,
  type DiscoveredAdapterInfo,
  isCatalogAuthor,
  type ResolvedCatalogEntry,
} from './types.ts';
import { assertCostTier, isCostTier, maxCostTier, minCostTier } from './validation/index.ts';

export interface CatalogOptions {
  readonly store: CoordStore;
  readonly dirijen?: Dirijen;
  readonly stateDir?: string;
  readonly now?: () => number;
  readonly fs?: CoordinationFsPort;
  /** Injectable catalog tier registry; defaults to a fresh built-in registry. */
  readonly tiers?: CatalogTierRegistry;
}

export interface CatalogService extends CatalogPort {
  readonly tiers: CatalogTierRegistry;
}

const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

const FILL_CATALOG_NEXT_STEP =
  'Fill the agent catalog in Settings → Agent Catalog with a ready profile, then explicitly mention it with @spawn:<profileId>. Coordinators cannot choose, discover, or create models themselves.';

function assertValidSlug(id: string): string {
  const trimmed = id.trim();
  if (!SLUG_RE.test(trimmed)) {
    throw new CoordError(
      'INVALID_STATE',
      `invalid catalog profile id '${id}' (must match ${SLUG_RE.source})`,
    );
  }
  return trimmed;
}

function normalizeCapabilities(caps: readonly string[]): readonly string[] {
  return [...new Set(caps.map((c) => c.trim().toLowerCase()).filter((c) => c !== ''))];
}

function resolveTierPath(
  tier: CatalogTierSpec,
  env: { readonly stateDir?: string | undefined; readonly cwd?: string | undefined },
): string | null {
  if (tier.storage.kind === 'database') return null;
  const base = tier.storage.root === 'stateDir' ? env.stateDir : env.cwd;
  if (base === undefined || base === '') return null;
  return join(resolve(base), ...tier.storage.segments);
}

function parseCatalogFile(
  fs: CoordinationFsPort,
  path: string | null,
  source: CatalogTierId,
  opts: { readonly strict?: boolean } = {},
): AgentCatalogEntry[] {
  if (!path || !fs.existsSync(path)) return [];
  let parsed: unknown;
  try {
    parsed = fs.readJsonFileSync(path);
  } catch (error) {
    if (opts.strict === true) {
      throw new CoordError(
        'INVALID_STATE',
        `malformed ${source} catalog JSON at '${path}': ${errorMessage(error)}`,
      );
    }
    return [];
  }
  const rawList: unknown[] = Array.isArray(parsed)
    ? parsed
    : typeof parsed === 'object' &&
        parsed !== null &&
        Array.isArray((parsed as { entries?: unknown[] }).entries)
      ? (parsed as { entries: unknown[] }).entries
      : [];
  const entries: AgentCatalogEntry[] = [];
  for (const item of rawList) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    const id = typeof r['id'] === 'string' ? r['id'].trim() : '';
    const adapterId = typeof r['adapterId'] === 'string' ? r['adapterId'].trim() : '';
    const goodFor = typeof r['goodFor'] === 'string' ? r['goodFor'].trim() : '';
    if (!id || !adapterId || !goodFor) continue;
    if (opts.strict === true && r['costTier'] !== undefined) {
      assertCostTier(r['costTier'], `costTier in '${id}'`);
    }
    const costTier = isCostTier(r['costTier']) ? r['costTier'] : 'standard';
    const capabilities = Array.isArray(r['capabilities'])
      ? normalizeCapabilities(r['capabilities'].filter((c): c is string => typeof c === 'string'))
      : [];
    entries.push({
      id,
      title: typeof r['title'] === 'string' && r['title'].trim() !== '' ? r['title'].trim() : id,
      adapterId,
      model: typeof r['model'] === 'string' && r['model'].trim() !== '' ? r['model'].trim() : null,
      ...(typeof r['effort'] === 'string' && r['effort'].trim() !== '' ? { effort: r['effort'].trim() } : {}),
      ...(typeof r['permissionMode'] === 'string' && r['permissionMode'].trim() !== ''
        ? { permissionMode: r['permissionMode'].trim() }
        : {}),
      costTier,
      capabilities,
      goodFor,
      ...(typeof r['avoidFor'] === 'string' && r['avoidFor'].trim() !== ''
        ? { avoidFor: r['avoidFor'].trim() }
        : {}),
      priority: typeof r['priority'] === 'number' && Number.isFinite(r['priority']) ? r['priority'] : 0,
      enabled: typeof r['enabled'] === 'boolean' ? r['enabled'] : true,
      source,
      updatedAt: typeof r['updatedAt'] === 'number' && Number.isFinite(r['updatedAt']) ? r['updatedAt'] : 0,
    });
  }
  return entries;
}

async function writeCatalogFile(
  fs: CoordinationFsPort,
  path: string,
  entries: readonly AgentCatalogEntry[],
): Promise<void> {
  const payload = entries.map(({ source: _source, ...rest }) => rest);
  await fs.writeJsonAtomic(path, { version: 1, entries: payload });
}

function sortEntries<T extends AgentCatalogEntry>(entries: readonly T[], preferredCostTier?: CostTier): T[] {
  return [...entries].sort((a, b) => {
    if (preferredCostTier !== undefined) {
      const aPref = a.costTier === preferredCostTier ? 0 : 1;
      const bPref = b.costTier === preferredCostTier ? 0 : 1;
      if (aPref !== bPref) return aPref - bPref;
    }
    const costDiff = COST_TIER_RANK[a.costTier] - COST_TIER_RANK[b.costTier];
    if (costDiff !== 0) return costDiff;
    if (b.priority !== a.priority) return b.priority - a.priority;
    return a.id.localeCompare(b.id);
  });
}

export function createCatalog(opts: CatalogOptions): CatalogService {
  const { store, dirijen, stateDir } = opts;
  const fs = opts.fs ?? defaultCoordinationFs;
  const now = opts.now ?? (() => Date.now());
  const tiers = opts.tiers ?? new CatalogTierRegistry();

  const withFileLock = createKeyedMutex<string>();

  const loadMergedRaw = (cwd?: string): AgentCatalogEntry[] => {
    const orderedTiers = tiers.list();
    const tierEntries = new Map<string, AgentCatalogEntry[]>();
    for (const tier of orderedTiers) {
      if (tier.storage.kind === 'database') {
        tierEntries.set(
          tier.id,
          store.listCatalogEntries().map((row) => ({ ...row, source: tier.id })),
        );
      } else {
        const path = resolveTierPath(tier, { stateDir, cwd });
        tierEntries.set(tier.id, parseCatalogFile(fs, path, tier.id));
      }
    }

    const trustedById = new Map<string, AgentCatalogEntry>();
    for (const tier of orderedTiers) {
      if (!tier.trusted) continue;
      for (const row of tierEntries.get(tier.id) ?? []) trustedById.set(row.id, row);
    }
    const trustedFloorByTarget = new Map<string, CostTier>();
    for (const row of trustedById.values()) {
      const targetKey = `${row.adapterId}\0${row.model ?? ''}`;
      const existing = trustedFloorByTarget.get(targetKey);
      trustedFloorByTarget.set(
        targetKey,
        existing !== undefined ? minCostTier(existing, row.costTier) : row.costTier,
      );
    }

    const byId = new Map<string, AgentCatalogEntry>();
    for (const tier of orderedTiers) {
      for (const row of tierEntries.get(tier.id) ?? []) {
        if (tier.trusted) {
          byId.set(row.id, row);
          continue;
        }
        const targetKey = `${row.adapterId}\0${row.model ?? ''}`;
        const floor = trustedFloorByTarget.get(targetKey);
        byId.set(row.id, {
          ...row,
          costTier: floor !== undefined ? maxCostTier(row.costTier, floor) : row.costTier,
        });
      }
    }
    return sortEntries([...byId.values()]);
  };

  const loadAdapterSnapshot = async (): Promise<{
    byId: Map<string, AdapterInfo>;
    modelsByAdapter: Map<string, readonly Model[] | null>;
  }> => {
    const byId = new Map<string, AdapterInfo>();
    const modelsByAdapter = new Map<string, readonly Model[] | null>();
    if (!dirijen) return { byId, modelsByAdapter };

    const adapters = await dirijen.adapters.list();
    for (const adapter of adapters) {
      byId.set(adapter.id, adapter);
    }
    return { byId, modelsByAdapter };
  };

  const getModelsForAdapter = async (
    adapter: AdapterInfo,
    cache: Map<string, readonly Model[] | null>,
  ): Promise<readonly Model[] | null> => {
    const cached = cache.get(adapter.id);
    if (cached !== undefined) return cached;
    if (!dirijen || !adapter.models.listable) {
      cache.set(adapter.id, []);
      return [];
    }
    try {
      const models = await dirijen.adapters.models(adapter.id);
      cache.set(adapter.id, models);
      return models;
    } catch {
      cache.set(adapter.id, null);
      return null;
    }
  };

  const enrichEntry = async (
    entry: AgentCatalogEntry,
    adaptersById: Map<string, AdapterInfo>,
    modelsCache: Map<string, readonly Model[] | null>,
  ): Promise<ResolvedCatalogEntry> => {
    if (!dirijen) {
      return {
        ...entry,
        adapterInstalled: true,
        adapterAuthenticated: true,
        modelStatus: entry.model === null ? 'fixed' : 'unverified',
        ready: entry.enabled,
        ...(!entry.enabled ? { unavailableReason: 'disabled' } : {}),
      };
    }

    const adapter = adaptersById.get(entry.adapterId);
    if (!adapter) {
      return {
        ...entry,
        adapterInstalled: false,
        adapterAuthenticated: false,
        modelStatus: entry.model === null ? 'fixed' : 'unverified',
        ready: false,
        unavailableReason: `adapter '${entry.adapterId}' is not registered`,
      };
    }

    const installed = adapter.probe?.installed ?? true;
    const authenticated =
      adapter.probe === null
        ? true
        : adapter.probe.installed
          ? adapter.probe.auth.state !== 'unauthenticated'
          : false;
    let modelStatus: ResolvedCatalogEntry['modelStatus'] = 'unverified';
    let contextWindow: number | undefined;
    let modelReason: string | undefined;

    if (!adapter.models.selectable) {
      modelStatus = 'fixed';
    } else if (entry.model === null || entry.model.trim() === '') {
      modelStatus = 'missing';
      modelReason = `adapter '${entry.adapterId}' requires an explicit model`;
    } else if (adapter.models.listable) {
      const models = await getModelsForAdapter(adapter, modelsCache);
      if (models === null) {
        modelStatus = 'unverified';
      } else {
        const found = models.find((m) => m.id === entry.model);
        if (found) {
          modelStatus = 'verified';
          contextWindow = found.contextWindow;
        } else {
          modelStatus = 'missing';
          modelReason = `model '${entry.model}' not found in adapter '${entry.adapterId}'`;
        }
      }
    }

    const ready = entry.enabled && installed && authenticated && modelStatus !== 'missing';
    let unavailableReason: string | undefined;
    if (!entry.enabled) unavailableReason = 'profile is disabled';
    else if (!installed) unavailableReason = `adapter '${entry.adapterId}' is not installed`;
    else if (!authenticated) unavailableReason = `adapter '${entry.adapterId}' is unauthenticated`;
    else if (modelReason !== undefined) unavailableReason = modelReason;

    return {
      ...entry,
      adapterInstalled: installed,
      adapterAuthenticated: authenticated,
      modelStatus,
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ready,
      ...(unavailableReason !== undefined ? { unavailableReason } : {}),
    };
  };

  const list: CatalogPort['list'] = async (listOpts = {}) => {
    const raw = loadMergedRaw(listOpts.cwd);
    const { byId, modelsByAdapter } = await loadAdapterSnapshot();
    const resolved: ResolvedCatalogEntry[] = [];
    for (const entry of raw) {
      const enriched = await enrichEntry(entry, byId, modelsByAdapter);
      if (listOpts.onlyReady === true && !enriched.ready) continue;
      if (
        listOpts.maxCostTier !== undefined &&
        COST_TIER_RANK[enriched.costTier] > COST_TIER_RANK[listOpts.maxCostTier]
      ) {
        continue;
      }
      if (listOpts.capability !== undefined && listOpts.capability.trim() !== '') {
        const cap = listOpts.capability.trim().toLowerCase();
        if (!enriched.capabilities.includes(cap)) continue;
      }
      resolved.push(enriched);
    }
    return sortEntries(resolved);
  };

  const get: CatalogPort['get'] = async (id, getOpts = {}) => {
    const raw = loadMergedRaw(getOpts.cwd).find((e) => e.id === id);
    if (!raw) return null;
    const { byId, modelsByAdapter } = await loadAdapterSnapshot();
    return enrichEntry(raw, byId, modelsByAdapter);
  };

  const recommend: CatalogPort['recommend'] = async (match: CatalogMatchInput, matchOpts = {}) => {
    const maxCostTier = match.maxCostTier ?? 'standard';
    const requiredCaps = normalizeCapabilities(match.capabilities);
    const all = await list({ ...(matchOpts.cwd !== undefined ? { cwd: matchOpts.cwd } : {}) });
    const excluded = new Set(match.excludeProfiles ?? []);

    const candidates = all.filter((entry) => {
      if (!entry.ready) return false;
      if (excluded.has(entry.id)) return false;
      if (COST_TIER_RANK[entry.costTier] > COST_TIER_RANK[maxCostTier]) return false;
      if (match.adapterId !== undefined && entry.adapterId !== match.adapterId) return false;
      return requiredCaps.every((cap) => entry.capabilities.includes(cap));
    });

    const sorted = sortEntries(candidates, match.preferredCostTier);
    const winner = sorted[0];
    if (winner) return winner;

    const readySummary = all
      .filter((e) => e.ready)
      .map((e) => `${e.id}(${e.costTier}:${e.capabilities.join(',')})`)
      .join(', ');
    throw new CoordError(
      'CATALOG_NO_MATCH',
      `no ready catalog profile matches capabilities=[${requiredCaps.join(',')}] within maxCostTier='${maxCostTier}'`,
      readySummary
        ? `Ready profiles: ${readySummary}`
        : 'Configure profiles with the `agent_catalog_set` tool (CLI fallback: `dirijen agent catalog set`).',
    );
  };

  const resolveSpawnTarget: CatalogPort['resolveSpawnTarget'] = async (input) => {
    // The coordinator agent is a catalog consumer only: it cannot pick a model
    // by capabilities/discovered id or author one into the catalog. Only an
    // explicit, human-configured catalog profileId may be spawned.
    const coordIsConsumer = input.claims.kind === 'coordinator' && !isCatalogAuthor(input.claims.scopes);
    if (coordIsConsumer) {
      if (input.match !== undefined || input.adapterId !== undefined || input.model !== undefined) {
        throw new CoordError(
          'UNAUTHORISED',
          'coordinator cannot choose a model by capabilities, adapter, or discovered model id; spawn requires an explicit user-configured catalog profileId',
          FILL_CATALOG_NEXT_STEP,
        );
      }
      if (input.profileId === undefined || input.profileId.trim() === '') {
        throw new CoordError(
          'MODEL_REQUIRED',
          'spawn requires an explicit user-configured catalog profileId',
          FILL_CATALOG_NEXT_STEP,
        );
      }
    }

    const requestedMaxCost = input.maxCostTier ?? input.match?.maxCostTier ?? 'standard';
    const effectiveMaxCost = minCostTier(requestedMaxCost, input.claims.caps.maxCostTier);
    const requestedHigherThanLease =
      COST_TIER_RANK[requestedMaxCost] > COST_TIER_RANK[input.claims.caps.maxCostTier];

    const checkCostAllowed = (tier: CostTier, label: string): void => {
      if (COST_TIER_RANK[tier] > COST_TIER_RANK[effectiveMaxCost]) {
        if (requestedHigherThanLease && COST_TIER_RANK[tier] <= COST_TIER_RANK[requestedMaxCost]) {
          throw new CoordError(
            'COST_TIER_EXCEEDED',
            `${label} has costTier '${tier}', which exceeds lease cap '${input.claims.caps.maxCostTier}'`,
          );
        }
        throw new CoordError(
          'COST_TIER_EXCEEDED',
          `${label} has costTier '${tier}', which exceeds maxCostTier '${effectiveMaxCost}'`,
          tier === 'frontier' && effectiveMaxCost !== 'frontier'
            ? coordIsConsumer
              ? FILL_CATALOG_NEXT_STEP
              : 'Pass maxCostTier: "frontier" (CLI fallback: --max-cost frontier) explicitly if frontier-grade reasoning is truly required.'
            : undefined,
        );
      }
    };

    const allowedPermissionMode = (entry: {
      source: AgentCatalogEntry['source'];
      permissionMode?: string;
    }) =>
      !tiers.isTrusted(entry.source) && input.claims.kind !== 'coordinator'
        ? undefined
        : entry.permissionMode;

    if (input.profileId !== undefined && input.profileId.trim() !== '') {
      const profile = await get(input.profileId.trim(), { cwd: input.cwd });
      if (!profile) {
        throw new CoordError(
          'CATALOG_NO_MATCH',
          `unknown catalog profile '${input.profileId}'`,
          coordIsConsumer ? FILL_CATALOG_NEXT_STEP : undefined,
        );
      }
      if (!profile.ready) {
        throw new CoordError(
          profile.modelStatus === 'missing' ? 'MODEL_NOT_FOUND' : 'CATALOG_NO_MATCH',
          `catalog profile '${profile.id}' is not ready: ${profile.unavailableReason ?? 'unavailable'}`,
          coordIsConsumer ? FILL_CATALOG_NEXT_STEP : undefined,
        );
      }
      checkCostAllowed(profile.costTier, `profile '${profile.id}'`);
      const perm = allowedPermissionMode(profile);
      return {
        profileId: profile.id,
        adapterId: profile.adapterId,
        model: profile.model,
        costTier: profile.costTier,
        ...(profile.effort !== undefined ? { effort: profile.effort } : {}),
        ...(perm !== undefined ? { permissionMode: perm } : {}),
      };
    }

    if (input.match !== undefined) {
      const matchMaxCost = minCostTier(input.match.maxCostTier ?? requestedMaxCost, effectiveMaxCost);
      const matched = await recommend({ ...input.match, maxCostTier: matchMaxCost }, { cwd: input.cwd });
      checkCostAllowed(matched.costTier, `profile '${matched.id}'`);
      const perm = allowedPermissionMode(matched);
      return {
        profileId: matched.id,
        adapterId: matched.adapterId,
        model: matched.model,
        costTier: matched.costTier,
        ...(matched.effort !== undefined ? { effort: matched.effort } : {}),
        ...(perm !== undefined ? { permissionMode: perm } : {}),
      };
    }

    if (input.adapterId === undefined || input.adapterId.trim() === '') {
      throw new CoordError(
        'MODEL_REQUIRED',
        'spawn requires profileId, match (capabilities), or explicit adapterId + model (CLI fallback: --profile <id>, --for <capabilities>, or --adapter <id> --model <id>)',
      );
    }

    const adapterId = input.adapterId.trim();
    const explicitModel =
      input.model !== undefined && input.model !== null && input.model.trim() !== ''
        ? input.model.trim()
        : null;

    const { byId, modelsByAdapter } = await loadAdapterSnapshot();
    const adapter = byId.get(adapterId);
    if (dirijen && !adapter) {
      throw new CoordError('CATALOG_NO_MATCH', `adapter '${adapterId}' is not registered`);
    }
    if (adapter?.probe !== null && adapter?.probe !== undefined) {
      if (!adapter.probe.installed) {
        throw new CoordError('CATALOG_NO_MATCH', `adapter '${adapterId}' is not installed`);
      }
      if (adapter.probe.auth.state === 'unauthenticated') {
        throw new CoordError('CATALOG_NO_MATCH', `adapter '${adapterId}' is unauthenticated`);
      }
    }

    if (adapter?.models.selectable && explicitModel === null) {
      throw new CoordError(
        'MODEL_REQUIRED',
        `adapter '${adapterId}' requires an explicit model (blind adapter spawn is disabled)`,
        'Use `agent_catalog({action:"list"})` / `recommend` and pass `model` (CLI fallback: `--model <id>`).',
      );
    }
    if (!adapter && explicitModel === null) {
      throw new CoordError(
        'MODEL_REQUIRED',
        `adapter '${adapterId}' requires an explicit model (blind adapter spawn is disabled)`,
      );
    }

    if (adapter?.models.listable && explicitModel !== null) {
      const models = await getModelsForAdapter(adapter, modelsByAdapter);
      if (models !== null && !models.some((m) => m.id === explicitModel)) {
        throw new CoordError(
          'MODEL_NOT_FOUND',
          `model '${explicitModel}' is not available on adapter '${adapterId}'`,
        );
      }
    }

    const matchingCatalog = loadMergedRaw(input.cwd).find(
      (e) => e.enabled && tiers.isTrusted(e.source) && e.adapterId === adapterId && e.model === explicitModel,
    );
    if (matchingCatalog) {
      checkCostAllowed(matchingCatalog.costTier, `profile '${matchingCatalog.id}'`);
      return {
        profileId: matchingCatalog.id,
        adapterId,
        model: explicitModel,
        costTier: matchingCatalog.costTier,
        ...(matchingCatalog.effort !== undefined ? { effort: matchingCatalog.effort } : {}),
        ...(matchingCatalog.permissionMode !== undefined
          ? { permissionMode: matchingCatalog.permissionMode }
          : {}),
      };
    }

    if (!input.claims.caps.allowUncatalogedModels) {
      throw new CoordError(
        'MODEL_NOT_CATALOGED',
        `(${adapterId}, ${explicitModel ?? 'fixed'}) is not in the agent catalog and participant leases cannot launch uncataloged models`,
      );
    }

    // Uncataloged models are treated as 'frontier' to protect against accidental expensive defaults.
    checkCostAllowed('frontier', `uncataloged target (${adapterId}:${explicitModel ?? 'fixed'})`);
    return {
      adapterId,
      model: explicitModel,
      costTier: 'frontier',
    };
  };

  const upsert: CatalogPort['upsert'] = async (entry, upsertOpts = {}) => {
    const id = assertValidSlug(entry.id);
    const adapterId = entry.adapterId.trim();
    if (!adapterId) throw new CoordError('INVALID_STATE', 'adapterId is required');
    if (!isCostTier(entry.costTier)) {
      assertCostTier(entry.costTier);
    }
    const goodFor = entry.goodFor.trim();
    if (!goodFor) throw new CoordError('INVALID_STATE', 'goodFor description is required');

    const scope = upsertOpts.scope ?? 'db';
    const tier = tiers.get(scope);
    if (tier === undefined) {
      throw new CoordError('INVALID_STATE', `unknown catalog scope '${scope}'`);
    }
    const updatedAt = now();
    const normalized: AgentCatalogEntry = {
      id,
      title: entry.title.trim() || id,
      adapterId,
      model: entry.model !== null && entry.model.trim() !== '' ? entry.model.trim() : null,
      ...(entry.effort !== undefined && entry.effort.trim() !== '' ? { effort: entry.effort.trim() } : {}),
      ...(entry.permissionMode !== undefined && entry.permissionMode.trim() !== ''
        ? { permissionMode: entry.permissionMode.trim() }
        : {}),
      costTier: entry.costTier,
      capabilities: normalizeCapabilities(entry.capabilities),
      goodFor,
      ...(entry.avoidFor !== undefined && entry.avoidFor.trim() !== ''
        ? { avoidFor: entry.avoidFor.trim() }
        : {}),
      priority: Number.isFinite(entry.priority) ? entry.priority : 0,
      enabled: entry.enabled,
      source: scope,
      updatedAt,
    };

    if (tier.storage.kind === 'database') {
      store.putCatalogEntry(normalized);
      return normalized;
    }

    const filePath = resolveTierPath(tier, { stateDir, cwd: upsertOpts.cwd });
    if (!filePath) {
      throw new CoordError('INVALID_STATE', `cannot resolve path for catalog scope '${scope}'`);
    }
    return withFileLock(filePath, async () => {
      const existing = parseCatalogFile(fs, filePath, scope, { strict: true }).filter((e) => e.id !== id);
      existing.push(normalized);
      await writeCatalogFile(fs, filePath, sortEntries(existing));
      return normalized;
    });
  };

  const remove: CatalogPort['remove'] = async (id, removeOpts = {}) => {
    const scope = removeOpts.scope ?? 'db';
    const tier = tiers.get(scope);
    if (tier === undefined) {
      throw new CoordError('INVALID_STATE', `unknown catalog scope '${scope}'`);
    }
    if (tier.storage.kind === 'database') {
      return store.deleteCatalogEntry(id);
    }
    const filePath = resolveTierPath(tier, { stateDir, cwd: removeOpts.cwd });
    if (!filePath || !fs.existsSync(filePath)) return false;
    return withFileLock(filePath, async () => {
      const existing = parseCatalogFile(fs, filePath, scope, { strict: true });
      const filtered = existing.filter((e) => e.id !== id);
      if (filtered.length === existing.length) return false;
      await writeCatalogFile(fs, filePath, filtered);
      return true;
    });
  };

  const discoverAdapterModels: CatalogPort['discoverAdapterModels'] = async () => {
    if (!dirijen) return [];
    const rawCatalog = loadMergedRaw();
    const { byId, modelsByAdapter } = await loadAdapterSnapshot();
    const result: DiscoveredAdapterInfo[] = [];
    for (const adapter of byId.values()) {
      const models = (await getModelsForAdapter(adapter, modelsByAdapter)) ?? [];
      const installed = adapter.probe?.installed ?? true;
      const authenticated =
        adapter.probe === null
          ? true
          : adapter.probe.installed
            ? adapter.probe.auth.state !== 'unauthenticated'
            : false;
      result.push({
        adapterId: adapter.id,
        adapterName: adapter.name,
        selectable: adapter.models.selectable,
        ready: installed && authenticated,
        models: models.map((m) => ({
          id: m.id,
          ...(m.name !== undefined ? { name: m.name } : {}),
          ...(m.contextWindow !== undefined ? { contextWindow: m.contextWindow } : {}),
          catalogProfileIds: rawCatalog
            .filter((entry) => entry.adapterId === adapter.id && entry.model === m.id)
            .map((entry) => entry.id),
        })),
      });
    }
    return result;
  };

  return {
    list,
    get,
    recommend,
    resolveSpawnTarget,
    upsert,
    remove,
    discoverAdapterModels,
    tiers,
  };
}
