/**
 * Agent catalog contracts: tier ids, catalog entries, matching, and spawn
 * target resolution.
 *
 * Re-exported from `../types.ts` so the public surface is unchanged.
 */
import type { CostTier, LeaseClaims } from './primitives.ts';

export type BuiltinCatalogTier = 'db' | 'user' | 'workspace';
/** Built-in catalog tiers plus any plugin-registered tier id. */
export type CatalogTierId = BuiltinCatalogTier | (string & {});

export interface AgentCatalogEntry {
  readonly id: string;
  readonly title: string;
  readonly adapterId: string;
  readonly model: string | null;
  readonly effort?: string;
  readonly permissionMode?: string;
  readonly costTier: CostTier;
  readonly capabilities: readonly string[];
  readonly goodFor: string;
  readonly avoidFor?: string;
  readonly priority: number;
  readonly enabled: boolean;
  readonly source: CatalogTierId;
  readonly updatedAt: number;
}

export interface ResolvedCatalogEntry extends AgentCatalogEntry {
  readonly adapterInstalled: boolean;
  readonly adapterAuthenticated: boolean;
  readonly modelStatus: 'verified' | 'unverified' | 'missing' | 'fixed';
  readonly contextWindow?: number;
  readonly ready: boolean;
  readonly unavailableReason?: string;
}

export interface CatalogMatchInput {
  readonly capabilities: readonly string[];
  readonly maxCostTier?: CostTier;
  readonly preferredCostTier?: CostTier;
  readonly adapterId?: string;
  readonly excludeProfiles?: readonly string[];
}

export interface ResolvedSpawnTarget {
  readonly profileId?: string;
  readonly adapterId: string;
  readonly model: string | null;
  readonly costTier: CostTier;
  readonly effort?: string;
  readonly permissionMode?: string;
}

export interface DiscoveredAdapterModel {
  readonly id: string;
  readonly name?: string;
  readonly contextWindow?: number;
  readonly catalogProfileIds: readonly string[];
}

export interface DiscoveredAdapterInfo {
  readonly adapterId: string;
  readonly adapterName: string;
  readonly selectable: boolean;
  readonly ready: boolean;
  readonly models: readonly DiscoveredAdapterModel[];
}

export interface CatalogPort {
  list(opts?: {
    readonly cwd?: string;
    readonly onlyReady?: boolean;
    readonly capability?: string;
    readonly maxCostTier?: CostTier;
  }): Promise<ResolvedCatalogEntry[]>;
  get(id: string, opts?: { readonly cwd?: string }): Promise<ResolvedCatalogEntry | null>;
  recommend(match: CatalogMatchInput, opts?: { readonly cwd?: string }): Promise<ResolvedCatalogEntry>;
  resolveSpawnTarget(input: {
    readonly profileId?: string;
    readonly match?: CatalogMatchInput;
    readonly adapterId?: string;
    readonly model?: string | null;
    readonly maxCostTier?: CostTier;
    readonly cwd: string;
    readonly claims: LeaseClaims;
  }): Promise<ResolvedSpawnTarget>;
  upsert(
    entry: Omit<AgentCatalogEntry, 'source' | 'updatedAt'>,
    opts?: { readonly scope?: CatalogTierId; readonly cwd?: string },
  ): Promise<AgentCatalogEntry>;
  remove(id: string, opts?: { readonly scope?: CatalogTierId; readonly cwd?: string }): Promise<boolean>;
  discoverAdapterModels(): Promise<readonly DiscoveredAdapterInfo[]>;
}
