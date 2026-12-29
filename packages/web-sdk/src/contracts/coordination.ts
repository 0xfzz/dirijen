/**
 * Isomorphic Coordination Contracts (`@dirijen/web-sdk/contracts`).
 *
 * Shared across server plugins, HTTP routes, and browser UI without importing
 * `@dirijen/coordination` or `@dirijen/runtime` in browser bundles.
 */

import type { RecipeSource } from './recipe-mentions.ts';
import type { AutoSettleMode, CoordWorkspaceMode, CostTier } from './vocabularies.ts';

export type CatalogCostTier = CostTier;

/** Catalog tier id: the built-ins plus host/plugin-registered tiers resolved by the coordination host. */
export type CatalogTierId = 'db' | 'user' | 'workspace' | (string & {});

export type CoordRunState = 'active' | 'completed' | 'failed' | 'cancelled';

export const CHANNEL_ADDRESS_PREFIX = 'channel:';
export const RECIPE_EVENT_PREFIX = 'recipe.';

export function isChannelAddress(address: string | undefined | null): address is `channel:${string}` {
  return (
    typeof address === 'string' &&
    address.startsWith(CHANNEL_ADDRESS_PREFIX) &&
    address.length > CHANNEL_ADDRESS_PREFIX.length
  );
}

export function channelSlug(address: string): string {
  return address.startsWith(CHANNEL_ADDRESS_PREFIX) ? address.slice(CHANNEL_ADDRESS_PREFIX.length) : address;
}

export function channelAddress(slug: string): `channel:${string}` {
  const cleaned = slug
    .trim()
    .replace(/^channel:/, '')
    .toLowerCase();
  return `${CHANNEL_ADDRESS_PREFIX}${cleaned || 'general'}`;
}

export interface CatalogProfileDto {
  readonly id: string;
  readonly title: string;
  readonly adapterId: string;
  readonly model: string | null;
  readonly costTier: CatalogCostTier;
  readonly capabilities: readonly string[];
  readonly goodFor: string;
  readonly avoidFor?: string;
  readonly effort?: string;
  readonly permissionMode?: string;
  readonly ready: boolean;
  readonly unavailableReason?: string;
  readonly source: string;
}

export interface DiscoveredCatalogAdapterDto {
  readonly adapterId: string;
  readonly adapterName: string;
  readonly selectable: boolean;
  readonly ready: boolean;
  readonly models: readonly {
    readonly id: string;
    readonly name?: string;
    readonly contextWindow?: number;
  }[];
}

export interface UpsertCatalogProfileRequest {
  readonly adapterId: string;
  readonly model: string | null;
  readonly costTier?: CatalogCostTier;
  readonly capabilities?: readonly string[];
  readonly goodFor: string;
  readonly avoidFor?: string;
  readonly effort?: string;
  readonly permissionMode?: string;
  readonly scope?: CatalogTierId;
  readonly cwd?: string;
}

export interface CoordRunDto {
  readonly id: string;
  readonly originSessionId: string | null;
  readonly cwd: string;
  readonly kind?: string;
  readonly title?: string;
  readonly state: CoordRunState;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly deadlineAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CoordStateEntryDto {
  readonly rootId: string;
  readonly key: string;
  readonly value: unknown;
  readonly version: number;
  readonly updatedBy: string;
  readonly updatedAt: number;
}

export interface CoordCapsDto {
  readonly maxDepth: number;
  readonly maxConcurrent: number;
  readonly maxParticipants: number;
  readonly maxTurnsPerParticipant: number;
  readonly maxMessagesPerRoot: number;
  readonly turnTimeoutMs: number;
  readonly maxCostTier: CatalogCostTier;
  readonly allowUncatalogedModels: boolean;
  readonly maxTotalTurns?: number;
  readonly maxRunDurationMs?: number;
}

export interface CoordWorkspaceDto {
  readonly id: string;
  readonly participantId: string;
  readonly rootCwd: string;
  readonly worktreePath: string;
  readonly branch: string;
  readonly baseCommit: string;
  readonly mode?: CoordWorkspaceMode;
  readonly baseRef?: string;
  readonly fromParticipantId?: string;
  readonly createdAt: number;
  readonly integratedAt: number | null;
}

export interface CoordWorkspaceDiffDto {
  readonly worktreePath: string;
  readonly branch: string;
  readonly baseCommit: string;
  readonly stat: string;
  readonly patch: string;
  readonly untracked: readonly string[];
}

export interface CoordIntegrateResultDto {
  readonly status: 'integrated' | 'discarded' | 'conflict';
  readonly dryRun?: boolean;
  readonly message?: string;
}

export interface CoordParticipantDto {
  readonly id: string;
  readonly address: string;
  readonly rootId: string;
  readonly parentId: string | null;
  readonly depth: number;
  readonly role: string;
  readonly name?: string;
  readonly sessionId: string | null;
  readonly profileId?: string;
  readonly adapterId: string | null;
  readonly model: string | null;
  readonly effort?: string;
  readonly costTier?: CatalogCostTier;
  readonly cwd?: string;
  readonly state: string;
  readonly turnCount: number;
  readonly caps?: CoordCapsDto;
  readonly autoSettle?: AutoSettleMode;
  readonly wakeParentOnEvent?: boolean;
  readonly workspace?: CoordWorkspaceDto;
  readonly dependsOn?: readonly string[];
  readonly onDepFailure?: 'fail' | 'cancel' | 'run_anyway';
  readonly inspectParticipantIds?: readonly string[];
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly report?: {
    readonly outcome: string;
    readonly summary: string;
    readonly artifacts?: readonly { readonly label: string; readonly path: string }[];
  };
  readonly reportSource?: 'explicit_cli' | 'implicit_turn_end';
  readonly error?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CoordMessageDto {
  readonly id: string;
  readonly seq: number;
  readonly rootId?: string;
  readonly from: string;
  readonly to: string;
  readonly threadId?: string;
  readonly replyToId?: string;
  readonly kind: string;
  readonly status: 'pending' | 'delivered' | 'answered' | 'expired';
  readonly body: string;
  readonly options?: readonly string[];
  readonly answer?: string;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly idempotencyKey?: string;
  readonly createdAt: number;
  readonly resolvedAt: number | null;
  /** Present for woken mail; `undeliverable` means the recipient can never receive it. */
  readonly deliveryState?: 'pending' | 'sending' | 'delivered' | 'undeliverable';
}

export interface CoordChannelSummaryDto {
  readonly slug: string;
  readonly address: string;
  readonly messageCount: number;
  readonly lastMessageAt: number;
  readonly participants: readonly string[];
}

export interface CoordJournalEventDto {
  readonly seq: number;
  readonly type: string;
  readonly rootId?: string;
  readonly subjectId?: string;
  readonly data: Record<string, unknown>;
  readonly ts: number;
}

export interface CoordinationRunSnapshot {
  readonly sessionId: string | null;
  readonly rootId: string | null;
  readonly run?: CoordRunDto | null;
  readonly selfParticipant: CoordParticipantDto | null;
  readonly caps?: CoordCapsDto;
  readonly participants: readonly CoordParticipantDto[];
  readonly messages: readonly CoordMessageDto[];
  readonly stateEntries?: readonly CoordStateEntryDto[];
  readonly events: readonly CoordJournalEventDto[];
  readonly headSeq: number;
  readonly truncated: boolean;
  readonly pendingAnswerCount: number;
}

export interface CoordinationParticipantDetail {
  readonly participant: CoordParticipantDto;
  readonly workspace: CoordWorkspaceDto | null;
  readonly pendingMessages: readonly CoordMessageDto[];
}

export interface CoordinationMatchInput {
  readonly capabilities: readonly string[];
  readonly maxCostTier?: CatalogCostTier;
  readonly preferredCostTier?: CatalogCostTier;
  readonly adapterId?: string;
  readonly excludeProfiles?: readonly string[];
}

export type RecipeScope = 'user' | 'workspace';

export interface CoordinationRecipeReferenceDto {
  readonly path: string;
  readonly content: string;
}

export interface CoordinationRecipeDto {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly source: RecipeSource;
  readonly version: string;
  readonly phases: readonly string[];
  readonly initialPhase: string;
  readonly skillName: string;
  readonly skillDigest: string;
  readonly viewerKind: string;
  readonly body: string;
  readonly references: readonly CoordinationRecipeReferenceDto[];
  readonly recipeData?: unknown;
  readonly defaultMaxCostTier?: CatalogCostTier;
  readonly editable: boolean;
}

export interface UpsertCoordinationRecipeRequest {
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly phases: readonly string[];
  readonly initialPhase?: string;
  readonly version?: string;
  readonly references?: readonly CoordinationRecipeReferenceDto[];
  readonly recipeData?: unknown;
  readonly viewerKind?: string;
  readonly defaultMaxCostTier?: CatalogCostTier;
  readonly scope?: RecipeScope;
  readonly cwd?: string;
}

/** Portable recipe contribution a server plugin registers via `ctx.recipes`. */
export interface PluginRecipeDefinition {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly phases?: readonly string[];
  readonly initialPhase?: string;
  readonly version?: string;
  readonly references?: readonly CoordinationRecipeReferenceDto[];
  readonly recipeData?: unknown;
  readonly viewerKind?: string;
  readonly defaultMaxCostTier?: CatalogCostTier;
}

export interface PluginRecipeProvider {
  readonly id: string;
  list(): readonly PluginRecipeDefinition[];
}

export interface PluginRecipesAccess {
  registerProvider(provider: PluginRecipeProvider): () => void;
  list(opts?: { readonly cwd?: string }): Promise<readonly CoordinationRecipeDto[]>;
  get(id: string, opts?: { readonly cwd?: string }): Promise<CoordinationRecipeDto | null>;
}

export interface RecipeEditorFieldValue {
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly phases: readonly string[];
  readonly initialPhase: string;
  readonly version: string;
  readonly viewerKind: string;
  readonly defaultMaxCostTier: CatalogCostTier;
  readonly references: readonly CoordinationRecipeReferenceDto[];
}

export interface RecipeEditorContext {
  readonly recipe: CoordinationRecipeDto | null;
  readonly draft: RecipeEditorFieldValue;
  readonly onChange: (patch: Partial<RecipeEditorFieldValue>) => void;
}

export interface RecipeRunViewContext {
  readonly sessionId: string;
  readonly run: CoordRunDto | null;
  readonly snapshot: CoordinationRunSnapshot | null;
  readonly viewerKind: string;
}
