/**
 * Pluggable prompt-reference kind registry.
 *
 * Core registers its built-in kinds from the declarative table in
 * `prompt-reference.ts` at `layer: 'builtin'`. Plugins register their own kinds
 * (for example `annotation`) through their server
 * context; the registry validates the wire envelope and its serialized
 * `<dirijen_{block}>` block with the shared runtime prompt-block parser, then lets the
 * kind own its payload sanitizer and outbound-context formatter.
 */

import {
  type DirijenPromptBlockData,
  findDirijenPromptBlocks,
  formatDirijenReferencesBlock,
  parseDirijenPromptBlock,
} from '@dirijen/protocol/prompt-block';
import * as v from 'valibot';
import type { PluginLayer } from '../plugins/manifest.ts';
import { createExtensionPoint } from '../shared/extension-registry.ts';
import { fnv1a32Hex, formatIdentifierLabel } from '../shared/primitives.ts';
import { parsePluginMentionData } from './plugin-mentions.ts';
import {
  AGENT_COST_TIERS,
  AGENT_WORKSPACE_MODES,
  type AgentAttachOptions,
  type AgentCostTier,
  type AgentSpawnOptions,
  type AgentWorkspaceMode,
  BUILTIN_PROMPT_REFERENCE_KINDS,
  type BuiltinPromptReferenceStrategy,
  type MentionLineRange,
  type PromptReference,
  type PromptReferenceData,
  sanitizeAttachOptions,
  sanitizeSpawnOptions,
} from './prompt-reference.ts';
import { parseRecipeReferenceData } from './recipe-mentions.ts';
import { reviewPromptReferenceKind } from './review-comments.ts';
import { AUTO_SETTLE_MODES, type AutoSettleMode } from './vocabularies.ts';

export interface PromptReferenceFormatContext {
  readonly cwd?: string | undefined;
  readonly labelFor: (kind: string) => string;
}

export interface PromptReferenceContextGroupSpec {
  /** Refs of the same group are formatted together in one pass. */
  readonly group: string;
  readonly format: (
    references: readonly PromptReference[],
    ctx: PromptReferenceFormatContext,
  ) => string | undefined;
}

export interface PromptReferenceBlockRecovery {
  readonly name: string;
  readonly path: string;
  readonly detail?: string | undefined;
  readonly data?: PromptReferenceData | undefined;
}

export interface PromptReferenceKindSpec<TPayload extends PromptReferenceData = PromptReferenceData> {
  readonly kind: string;
  readonly label: string;
  /**
   * When present, `serialized` must be exactly one well-formed
   * `<dirijen_{blockSlug}>` block, parsed by the reusable runtime prompt-block parser.
   */
  readonly blockSlug?: string | undefined;
  /** Validate + sanitize untrusted wire `data` (also receives the raw record for migration). */
  readonly parseData?: (
    rawData: unknown,
    rawReference: Readonly<Record<string, unknown>>,
  ) => TPayload | undefined;
  /**
   * Recover a displayable reference from a legacy inline `<dirijen_{blockSlug}>`
   * block embedded directly in persisted prompt text.
   */
  readonly recoverFromBlock?:
    | ((block: DirijenPromptBlockData) => PromptReferenceBlockRecovery | null)
    | undefined;
  /** Validate/normalize the reference path; return null to reject the reference. */
  readonly normalizePath?: (path: string) => string | null;
  /** Attach this kind to an outbound context formatter group. */
  readonly context?: PromptReferenceContextGroupSpec | undefined;
  /** Whether the kind carries file/directory/selection/diff path semantics. */
  readonly fileLike?: boolean | undefined;
  /** Parse kind-specific fields from the raw wire record; return undefined to reject. */
  readonly parseFields?:
    | ((rawReference: Readonly<Record<string, unknown>>) => Partial<PromptReference> | undefined)
    | undefined;
}

const KIND_PATTERN = /^[a-z][a-z0-9_-]*$/;
const BLOCK_SLUG_PATTERN = /^[a-z][a-z0-9_]*$/;

export const promptReferenceKindExtensionPoint = createExtensionPoint<PromptReferenceKindSpec>({
  id: 'prompt.referenceKind',
  capability: 'composer:providers',
  dedupeById: true,
  sort: (a, b) => a.order - b.order || b.priority - a.priority || a.seq - b.seq,
});

export interface PromptReferenceKindRegistrationOptions {
  readonly pluginId?: string | undefined;
  readonly layer?: PluginLayer | undefined;
  readonly priority?: number | undefined;
  readonly order?: number | undefined;
}

function assertValidKindSpec(spec: PromptReferenceKindSpec): void {
  if (!KIND_PATTERN.test(spec.kind)) {
    throw new Error(`prompt reference kind must match ${KIND_PATTERN.source}: ${JSON.stringify(spec.kind)}`);
  }
  if (spec.label.trim() === '') {
    throw new Error(`prompt reference kind '${spec.kind}' requires a non-empty label`);
  }
  if (spec.blockSlug !== undefined && !BLOCK_SLUG_PATTERN.test(spec.blockSlug)) {
    throw new Error(
      `prompt reference kind '${spec.kind}' has invalid blockSlug ${JSON.stringify(spec.blockSlug)}`,
    );
  }
  if (spec.context !== undefined && spec.context.group.trim() === '') {
    throw new Error(`prompt reference kind '${spec.kind}' context group cannot be empty`);
  }
}

export function registerPromptReferenceKind(
  spec: PromptReferenceKindSpec,
  options: PromptReferenceKindRegistrationOptions = {},
): () => void {
  assertValidKindSpec(spec);
  const normalized: PromptReferenceKindSpec = { ...spec, kind: spec.kind.trim(), label: spec.label.trim() };
  return promptReferenceKindExtensionPoint.contribute({
    id: `kind:${normalized.kind}`,
    pluginId: options.pluginId ?? 'plugin',
    layer: options.layer ?? 'user',
    priority: options.priority ?? 0,
    order: options.order ?? 100,
    spec: normalized,
  });
}

export function getPromptReferenceKind(kind: string): PromptReferenceKindSpec | undefined {
  return promptReferenceKindExtensionPoint.resolved().find((entry) => entry.spec.kind === kind)?.spec;
}

export function listPromptReferenceKinds(): readonly PromptReferenceKindSpec[] {
  return promptReferenceKindExtensionPoint.resolved().map((entry) => entry.spec);
}

export function promptReferenceKindLabel(kind: string): string {
  return getPromptReferenceKind(kind)?.label ?? formatIdentifierLabel(kind);
}

const rangeSchema = v.pipe(
  v.object({
    start: v.pipe(v.number(), v.finite()),
    end: v.pipe(v.number(), v.finite()),
  }),
  v.transform(({ start, end }) => ({ start: Math.trunc(start), end: Math.trunc(end) })),
);

function parseWireRange(raw: unknown): MentionLineRange | undefined {
  const parsed = v.safeParse(rangeSchema, raw);
  return parsed.success ? parsed.output : undefined;
}

const requiredTrimmedString = v.pipe(
  v.string(),
  v.transform((value) => value.trim()),
  v.check((value) => value !== ''),
);

const lenientTrimmedString = v.pipe(
  v.unknown(),
  v.transform((value) => {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }),
);

const lenientRawString = v.pipe(
  v.unknown(),
  v.transform((value) => (typeof value === 'string' ? value : undefined)),
);

const lenientNonEmptyRawString = v.pipe(
  v.unknown(),
  v.transform((value) => (typeof value === 'string' && value !== '' ? value : undefined)),
);

const promptReferenceWireSchema = v.object({
  kind: requiredTrimmedString,
  id: requiredTrimmedString,
  name: requiredTrimmedString,
  path: v.optional(lenientTrimmedString),
  detail: v.optional(lenientTrimmedString),
  token: v.optional(lenientRawString),
  serialized: v.optional(lenientNonEmptyRawString),
  context: v.optional(lenientTrimmedString),
  snippet: v.optional(lenientNonEmptyRawString),
  excerpt: v.optional(lenientNonEmptyRawString),
  range: v.optional(v.unknown()),
  data: v.optional(v.unknown()),
});

/**
 * Validate one untrusted reference record from the wire into a sanitized
 * `PromptReference` using the registered kind spec. Unknown kinds, malformed
 * blocks, unsafe paths, and rejected payloads return `null`.
 */
export function parsePromptReferenceWire(raw: Record<string, unknown>): PromptReference | null {
  const parsed = v.safeParse(promptReferenceWireSchema, raw);
  if (!parsed.success) return null;
  const wire = parsed.output;
  const spec = getPromptReferenceKind(wire.kind);
  if (spec === undefined) return null;

  const parsedFields = spec.parseFields === undefined ? {} : spec.parseFields(raw);
  if (parsedFields === undefined) return null;
  const rawPath = wire.path ?? parsedFields.path;
  if (rawPath === undefined) return null;
  const path = spec.normalizePath ? spec.normalizePath(rawPath) : rawPath;
  if (path === null || path.trim() === '') return null;

  const detail = wire.detail ?? (path || wire.name);
  const token = wire.token ?? '';
  const serialized = wire.serialized ?? detail;
  if (spec.blockSlug !== undefined) {
    const parsedBlock = parseDirijenPromptBlock(serialized);
    if (parsedBlock === null || parsedBlock.slug !== spec.blockSlug) return null;
  }

  let data: PromptReferenceData | undefined;
  if (spec.parseData !== undefined) {
    const parsedData = spec.parseData(wire.data, raw);
    if (parsedData === undefined) return null;
    data = parsedData;
  }

  const snippet = wire.snippet ?? wire.excerpt;
  const range = parseWireRange(wire.range);
  const { path: _fallbackPath, ...extraFields } = parsedFields;

  const reference: PromptReference = {
    id: wire.id,
    kind: wire.kind,
    name: wire.name,
    detail,
    token,
    path,
    serialized,
    ...(range !== undefined ? { range } : {}),
    ...(wire.context !== undefined ? { context: wire.context } : {}),
    ...(snippet !== undefined ? { snippet } : {}),
    ...(data !== undefined ? { data } : {}),
  };
  return { ...extraFields, ...reference };
}

function stableSerializedId(kind: string, raw: string): string {
  return `serialized-${kind}-${fnv1a32Hex(raw)}`;
}

export interface RecoveredPromptReferences {
  /** Prompt text with recovered context blocks removed. */
  readonly text: string;
  /** Validated references reconstructed from inline blocks, in source order. */
  readonly references: PromptReference[];
}

/**
 * Recover legacy inline context blocks (for example raw `<dirijen_annotation>`
 * pasted or persisted by older clients) into structured prompt references and
 * strip the raw markup from visible prompt text. Unknown or malformed blocks
 * are left untouched.
 */
export function recoverPromptReferencesFromText(raw: string): RecoveredPromptReferences {
  if (raw === '' || !raw.includes('<dirijen_')) return { text: raw, references: [] };
  const matches = findDirijenPromptBlocks(raw);
  if (matches.length === 0) return { text: raw, references: [] };
  const recoveryKinds = new Map(
    listPromptReferenceKinds()
      .filter((spec) => spec.blockSlug !== undefined && spec.recoverFromBlock !== undefined)
      .map((spec) => [spec.blockSlug ?? '', spec]),
  );
  const references: PromptReference[] = [];
  const removed: typeof matches = [];
  for (const match of matches) {
    const spec = recoveryKinds.get(match.block.slug);
    const recovered = spec?.recoverFromBlock?.(match.block);
    if (spec === undefined || recovered === null || recovered === undefined) continue;
    const reference = parsePromptReferenceWire({
      kind: spec.kind,
      id: stableSerializedId(spec.kind, match.raw),
      name: recovered.name,
      path: recovered.path,
      ...(recovered.detail !== undefined ? { detail: recovered.detail } : {}),
      ...(recovered.data !== undefined ? { data: recovered.data } : {}),
      serialized: match.raw,
    });
    if (reference === null) continue;
    references.push(reference);
    removed.push(match);
  }
  if (removed.length === 0) return { text: raw, references: [] };
  let text = raw;
  for (const match of [...removed].reverse()) {
    text = `${text.slice(0, match.start)}${text.slice(match.end)}`;
  }
  text = text
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, references };
}

const REFERENCED_CONTEXT_GROUP: PromptReferenceContextGroupSpec = {
  group: 'referenced_context',
  format(references, ctx) {
    return formatDirijenReferencesBlock(references, {
      ...(ctx.cwd !== undefined ? { cwd: ctx.cwd } : {}),
      labelFor: ctx.labelFor,
    });
  },
};

type WireRecord = Readonly<Record<string, unknown>>;

const AGENT_COST_TIER_SET: ReadonlySet<string> = new Set(AGENT_COST_TIERS);
const AGENT_WORKSPACE_MODE_SET: ReadonlySet<string> = new Set(AGENT_WORKSPACE_MODES);
const AUTO_SETTLE_MODE_SET: ReadonlySet<string> = new Set(AUTO_SETTLE_MODES);

function parseAutoSettleField(value: unknown): AutoSettleMode | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === 'string' && AUTO_SETTLE_MODE_SET.has(value) ? (value as AutoSettleMode) : null;
}

function wireRecord(value: unknown): WireRecord | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as WireRecord)
    : undefined;
}

function wireTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function wireNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function parseAttachOptionsField(raw: unknown): AgentAttachOptions | undefined | null {
  if (raw === undefined) return undefined;
  const record = wireRecord(raw);
  if (record === undefined) return null;
  const role = record['role'];
  const name = record['name'];
  if (role !== undefined && typeof role !== 'string') return null;
  if (name !== undefined && typeof name !== 'string') return null;
  const autoSettle = parseAutoSettleField(record['autoSettle']);
  if (autoSettle === null) return null;
  return sanitizeAttachOptions({
    ...(typeof role === 'string' ? { role } : {}),
    ...(typeof name === 'string' ? { name } : {}),
    ...(autoSettle !== undefined ? { autoSettle } : {}),
  });
}

function parseSpawnOptionsField(raw: unknown): AgentSpawnOptions | undefined | null {
  if (raw === undefined) return undefined;
  const record = wireRecord(raw);
  if (record === undefined) return null;
  const stringKeys = ['role', 'name', 'baseRef', 'fromParticipantId', 'effort', 'permissionMode'] as const;
  for (const key of stringKeys) {
    if (record[key] !== undefined && typeof record[key] !== 'string') return null;
  }
  const workspaceMode = record['workspaceMode'];
  if (
    workspaceMode !== undefined &&
    (typeof workspaceMode !== 'string' || !AGENT_WORKSPACE_MODE_SET.has(workspaceMode))
  ) {
    return null;
  }
  const maxCostTier = record['maxCostTier'];
  if (
    maxCostTier !== undefined &&
    (typeof maxCostTier !== 'string' || !AGENT_COST_TIER_SET.has(maxCostTier))
  ) {
    return null;
  }
  const includeDirty = record['includeDirty'];
  if (includeDirty !== undefined && typeof includeDirty !== 'boolean') return null;
  const autoSettle = parseAutoSettleField(record['autoSettle']);
  if (autoSettle === null) return null;
  const dependsOnRaw = record['dependsOn'];
  if (
    dependsOnRaw !== undefined &&
    (!Array.isArray(dependsOnRaw) || !dependsOnRaw.every((item) => typeof item === 'string'))
  ) {
    return null;
  }
  const stringField = (key: (typeof stringKeys)[number]): string | undefined =>
    typeof record[key] === 'string' ? (record[key] as string) : undefined;
  const role = stringField('role');
  const name = stringField('name');
  const baseRef = stringField('baseRef');
  const fromParticipantId = stringField('fromParticipantId');
  const effort = stringField('effort');
  const permissionMode = stringField('permissionMode');
  return sanitizeSpawnOptions({
    ...(role !== undefined ? { role } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(workspaceMode !== undefined ? { workspaceMode: workspaceMode as AgentWorkspaceMode } : {}),
    ...(baseRef !== undefined ? { baseRef } : {}),
    ...(fromParticipantId !== undefined ? { fromParticipantId } : {}),
    ...(dependsOnRaw !== undefined ? { dependsOn: dependsOnRaw as readonly string[] } : {}),
    ...(typeof includeDirty === 'boolean' ? { includeDirty } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(permissionMode !== undefined ? { permissionMode } : {}),
    ...(typeof maxCostTier === 'string' ? { maxCostTier: maxCostTier as AgentCostTier } : {}),
    ...(autoSettle !== undefined ? { autoSettle } : {}),
  });
}

function parseSessionTargetFields(rawReference: WireRecord): Partial<PromptReference> | undefined {
  const sessionId = wireTrimmedString(rawReference['sessionId']);
  if (sessionId === undefined) return undefined;
  const adapterId = wireTrimmedString(rawReference['adapterId']);
  const excerpt = wireNonEmptyString(rawReference['excerpt']) ?? wireNonEmptyString(rawReference['snippet']);
  return {
    path: wireTrimmedString(rawReference['name']) ?? sessionId,
    sessionId,
    ...(adapterId !== undefined ? { adapterId } : {}),
    ...(excerpt !== undefined ? { excerpt } : {}),
  };
}

function parseAgentSessionTargetFields(rawReference: WireRecord): Partial<PromptReference> | undefined {
  const sessionId = wireTrimmedString(rawReference['sessionId']);
  if (sessionId === undefined) return undefined;
  const adapterId = wireTrimmedString(rawReference['adapterId']);
  const agentOptions = parseAttachOptionsField(rawReference['agentOptions']);
  if (agentOptions === null) return undefined;
  return {
    path: sessionId,
    sessionId,
    ...(adapterId !== undefined ? { adapterId } : {}),
    ...(agentOptions !== undefined ? { agentOptions } : {}),
  };
}

function parseAgentProfileTargetFields(rawReference: WireRecord): Partial<PromptReference> | undefined {
  const profileId = wireTrimmedString(rawReference['profileId']);
  if (profileId === undefined) return undefined;
  const adapterRaw = rawReference['adapterId'];
  if (adapterRaw !== undefined && typeof adapterRaw !== 'string') return undefined;
  const modelRaw = rawReference['model'];
  if (modelRaw !== undefined && modelRaw !== null && typeof modelRaw !== 'string') return undefined;
  const costRaw = rawReference['costTier'];
  if (costRaw !== undefined && (typeof costRaw !== 'string' || !AGENT_COST_TIER_SET.has(costRaw))) {
    return undefined;
  }
  const agentOptions = parseSpawnOptionsField(rawReference['agentOptions']);
  if (agentOptions === null) return undefined;
  return {
    path: profileId,
    profileId,
    adapterId: typeof adapterRaw === 'string' ? adapterRaw.trim() : '',
    model: typeof modelRaw === 'string' ? modelRaw : null,
    costTier: (typeof costRaw === 'string' ? costRaw : 'standard') as AgentCostTier,
    ...(agentOptions !== undefined ? { agentOptions } : {}),
  };
}

const BUILTIN_FIELD_PARSERS: Readonly<
  Record<BuiltinPromptReferenceStrategy, PromptReferenceKindSpec['parseFields']>
> = {
  standard: undefined,
  session: parseSessionTargetFields,
  'agent-session': parseAgentSessionTargetFields,
  'agent-profile': parseAgentProfileTargetFields,
  plugin: (rawReference) => {
    const parsed = parsePluginMentionData(rawReference['data'], rawReference);
    return parsed === undefined ? undefined : { path: parsed.pluginId };
  },
  recipe: (rawReference) => {
    const parsed = parseRecipeReferenceData(rawReference['data'], rawReference);
    return parsed === undefined ? undefined : { path: parsed.recipeId };
  },
};

const BUILTIN_DATA_PARSERS: Readonly<
  Record<BuiltinPromptReferenceStrategy, PromptReferenceKindSpec['parseData']>
> = {
  standard: undefined,
  session: undefined,
  'agent-session': undefined,
  'agent-profile': undefined,
  plugin: (rawData, rawReference) => {
    const parsed = parsePluginMentionData(rawData, rawReference);
    if (parsed === undefined) return undefined;
    return {
      pluginId: parsed.pluginId,
      scope: parsed.scope,
      mode: parsed.mode,
      tools: [...parsed.tools],
    };
  },
  recipe: (rawData, rawReference) => {
    const parsed = parseRecipeReferenceData(rawData, rawReference);
    if (parsed === undefined) return undefined;
    return {
      recipeId: parsed.recipeId,
      ...(parsed.source !== undefined ? { source: parsed.source } : {}),
      ...(parsed.viewerKind !== undefined ? { viewerKind: parsed.viewerKind } : {}),
    };
  },
};

const BUILTIN_REFERENCE_KINDS: readonly PromptReferenceKindSpec[] = BUILTIN_PROMPT_REFERENCE_KINDS.map(
  (builtin) => {
    const parseFields = BUILTIN_FIELD_PARSERS[builtin.strategy];
    const parseData = BUILTIN_DATA_PARSERS[builtin.strategy];
    const fileLike = builtin.strategy === 'standard';
    return {
      kind: builtin.kind,
      label: builtin.label,
      fileLike,
      ...(fileLike ? { context: REFERENCED_CONTEXT_GROUP } : {}),
      ...(parseFields !== undefined ? { parseFields } : {}),
      ...(parseData !== undefined ? { parseData } : {}),
    };
  },
);

for (const spec of [...BUILTIN_REFERENCE_KINDS, reviewPromptReferenceKind]) {
  registerPromptReferenceKind(spec, { pluginId: 'dirijen', layer: 'builtin', order: 0 });
}

/**
 * Format all registered context references into outbound prompt blocks. Each
 * kind participates through its registered context formatter group; refs of
 * unregistered/non-context kinds are ignored.
 */
export function formatPromptReferencesContext(
  references: readonly Pick<
    PromptReference,
    'kind' | 'name' | 'detail' | 'path' | 'range' | 'context' | 'snippet' | 'serialized' | 'excerpt'
  >[],
  opts?: { readonly cwd?: string | undefined },
): string | undefined {
  const groups = new Map<
    string,
    { readonly context: PromptReferenceContextGroupSpec; readonly refs: PromptReference[] }
  >();
  for (const ref of references) {
    const context = getPromptReferenceKind(ref.kind)?.context;
    if (context === undefined) continue;
    const existing = groups.get(context.group);
    if (existing !== undefined) {
      existing.refs.push(ref as PromptReference);
    } else {
      groups.set(context.group, { context, refs: [ref as PromptReference] });
    }
  }
  if (groups.size === 0) return undefined;
  const ctx: PromptReferenceFormatContext = {
    ...(opts?.cwd !== undefined ? { cwd: opts.cwd } : {}),
    labelFor: promptReferenceKindLabel,
  };
  const out: string[] = [];
  for (const { context, refs } of groups.values()) {
    const formatted = context.format(refs, ctx);
    if (formatted !== undefined && formatted.trim() !== '') out.push(formatted);
  }
  return out.length === 0 ? undefined : out.join('\n\n');
}
