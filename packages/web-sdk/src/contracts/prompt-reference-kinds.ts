/**
 * Pluggable prompt-reference kind registry.
 *
 * Core registers its built-in file/diff kinds at `layer: 'builtin'`. Plugins
 * register their own kinds (for example `annotation`) through their server
 * context; the registry validates the wire envelope and its serialized
 * `<dirijen_{block}>` block with the shared runtime prompt-block parser, then lets the
 * kind own its payload sanitizer and outbound-context formatter.
 */

import { formatDirijenReferencesBlock, parseDirijenPromptBlock } from '@dirijen/runtime/prompt-block';
import type { PluginLayer } from '../plugins/manifest.ts';
import { createExtensionPoint } from '../shared/extension-registry.ts';
import { formatIdentifierLabel, isRecord } from '../shared/primitives.ts';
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

function parseWireRange(raw: unknown): MentionLineRange | undefined {
  if (!isRecord(raw)) return undefined;
  const start = raw['start'];
  const end = raw['end'];
  if (typeof start !== 'number' || !Number.isFinite(start)) return undefined;
  if (typeof end !== 'number' || !Number.isFinite(end)) return undefined;
  return { start: Math.trunc(start), end: Math.trunc(end) };
}

/**
 * Validate one untrusted reference record from the wire into a sanitized
 * `PromptReference` using the registered kind spec. Unknown kinds, malformed
 * blocks, unsafe paths, and rejected payloads return `null`.
 */
export function parsePromptReferenceWire(raw: Record<string, unknown>): PromptReference | null {
  const rawKind = raw['kind'];
  if (typeof rawKind !== 'string' || rawKind.trim() === '') return null;
  const kind = rawKind.trim();
  const spec = getPromptReferenceKind(kind);
  if (spec === undefined) return null;

  const rawId = raw['id'];
  const rawName = raw['name'];
  const rawPathValue = raw['path'];
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  const rawPath = typeof rawPathValue === 'string' ? rawPathValue.trim() : '';
  if (id === '' || name === '' || rawPath === '') return null;

  const path = spec.normalizePath ? spec.normalizePath(rawPath) : rawPath;
  if (path === null || path.trim() === '') return null;

  const rawDetail = raw['detail'];
  const detail = typeof rawDetail === 'string' && rawDetail.trim() !== '' ? rawDetail.trim() : path || name;
  const token = typeof raw['token'] === 'string' ? raw['token'] : '';
  const rawSerialized = raw['serialized'];
  const serialized = typeof rawSerialized === 'string' && rawSerialized !== '' ? rawSerialized : detail;
  if (spec.blockSlug !== undefined) {
    const parsedBlock = parseDirijenPromptBlock(serialized);
    if (parsedBlock === null || parsedBlock.slug !== spec.blockSlug) return null;
  }

  let data: PromptReferenceData | undefined;
  if (spec.parseData !== undefined) {
    const rawData = raw['data'];
    const parsed = spec.parseData(rawData, raw);
    if (parsed === undefined) return null;
    data = parsed;
  }

  const rawContext = raw['context'];
  const context = typeof rawContext === 'string' && rawContext.trim() !== '' ? rawContext.trim() : undefined;
  const rawSnippet = raw['snippet'];
  const rawExcerpt = raw['excerpt'];
  const snippet =
    typeof rawSnippet === 'string' && rawSnippet !== ''
      ? rawSnippet
      : typeof rawExcerpt === 'string' && rawExcerpt !== ''
        ? rawExcerpt
        : undefined;
  const range = parseWireRange(raw['range']);

  return {
    id,
    kind,
    name,
    detail,
    token,
    path,
    serialized,
    ...(range !== undefined ? { range } : {}),
    ...(context !== undefined ? { context } : {}),
    ...(snippet !== undefined ? { snippet } : {}),
    ...(data !== undefined ? { data } : {}),
  };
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
