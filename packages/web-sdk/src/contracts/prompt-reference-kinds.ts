/**
 * Pluggable prompt-reference kind registry.
 *
 * Core registers its built-in file/diff kinds at `layer: 'builtin'`. Plugins
 * register their own kinds (for example `annotation`) through their server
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
import { formatIdentifierLabel } from '../shared/primitives.ts';
import type { MentionLineRange, PromptReference, PromptReferenceData } from './prompt-reference.ts';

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
  path: requiredTrimmedString,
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

  const path = spec.normalizePath ? spec.normalizePath(wire.path) : wire.path;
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

  return {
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
}

function stableSerializedId(kind: string, raw: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < raw.length; index += 1) {
    hash ^= raw.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `serialized-${kind}-${(hash >>> 0).toString(16).padStart(8, '0')}`;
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

const BUILTIN_REFERENCE_KINDS: readonly PromptReferenceKindSpec[] = [
  { kind: 'file', label: 'File', context: REFERENCED_CONTEXT_GROUP },
  { kind: 'directory', label: 'Directory', context: REFERENCED_CONTEXT_GROUP },
  { kind: 'selection', label: 'Code selection', context: REFERENCED_CONTEXT_GROUP },
  { kind: 'git-diff', label: 'Git diff', context: REFERENCED_CONTEXT_GROUP },
];

for (const spec of BUILTIN_REFERENCE_KINDS) {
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
