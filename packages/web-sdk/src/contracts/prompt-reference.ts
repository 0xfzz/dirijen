/**
 * Portable prompt-reference model for mentioning files, line ranges, git diff
 * selections, prior sessions, and plugin-defined reference kinds inside the web
 * composer. Kind-specific validation/formatting lives in the pluggable registry
 * (`prompt-reference-kinds.ts`), never in a hardcoded union here.
 */

import { fnv1a32Hex } from '../shared/primitives.ts';
import {
  type AutoSettleMode,
  COST_TIERS,
  type CostTier,
  WORKSPACE_MODES,
  type WorkspaceMode,
} from './vocabularies.ts';

export interface MentionLineRange {
  readonly start: number;
  readonly end: number;
}

export const MENTION_LABEL_ATTRIBUTE = 'data-mention-label';
export const MENTION_CONTEXT_ATTRIBUTE = 'data-mention-context';
export const MENTION_OWN_ATTRIBUTE = 'data-mention-own';

export interface MentionTarget {
  /** Workspace-relative or full path. */
  readonly label: string;
  /** Optional 1-based inclusive line range. */
  readonly range?: MentionLineRange | undefined;
  /** Optional context such as `commit abc1234`. */
  readonly context?: string | undefined;
  /** Selected verbatim lines, if any. */
  readonly text?: string | undefined;
}

export const AGENT_COST_TIERS = COST_TIERS;
export type AgentCostTier = CostTier;
export const AGENT_WORKSPACE_MODES = WORKSPACE_MODES;
export type AgentWorkspaceMode = WorkspaceMode;

/**
 * Open prompt-reference kind. Core owns the built-in kinds (`file`,
 * `directory`, `selection`, `git-diff`, `session`, `agent-session`,
 * `agent-profile`), while plugins register their own kinds (for example
 * `annotation`) through `@dirijen/web-sdk/server` without core edits.
 */
export type PromptReferenceKind = string;

/** JSON-serializable, kind-specific display/validation payload. */
export type PromptReferenceData = Readonly<Record<string, unknown>>;

export interface AgentAttachOptions {
  readonly role?: string;
  readonly name?: string;
  readonly autoSettle?: AutoSettleMode;
}

export interface AgentSpawnOptions {
  readonly role?: string;
  readonly name?: string;
  readonly workspaceMode?: AgentWorkspaceMode;
  readonly baseRef?: string;
  readonly fromParticipantId?: string;
  readonly dependsOn?: readonly string[];
  readonly includeDirty?: boolean;
  readonly effort?: string;
  readonly permissionMode?: string;
  readonly maxCostTier?: AgentCostTier;
  readonly autoSettle?: AutoSettleMode;
}

export type AgentTargetOptions = AgentAttachOptions | AgentSpawnOptions;

export interface PromptReference {
  readonly id: string;
  readonly kind: PromptReferenceKind;
  /** Short badge label, e.g. `shell.tsx:42-58`. */
  readonly name: string;
  /** Full header detail, e.g. `/repo/src/shell.tsx:42-58 in commit abc1234`. */
  readonly detail: string;
  /** Inline `@token` written into the draft. */
  readonly token: string;
  /** File path associated with this mention. */
  readonly path: string;
  /** Optional line range. */
  readonly range?: MentionLineRange | undefined;
  /** Optional context label (e.g. `commit abc1234`). */
  readonly context?: string | undefined;
  /** Formatted text block sent with the prompt. */
  readonly serialized: string;
  /** Raw snippet body (without header/fences) for previewing in the composer. */
  readonly snippet?: string | undefined;
  /** Session mentions and agent-session targets: the referenced session id. */
  readonly sessionId?: string | undefined;
  /** Session mentions and agent targets: the referenced session's adapter id, when known. */
  readonly adapterId?: string | undefined;
  /** Session mentions only: a short recall excerpt attached to the mention. */
  readonly excerpt?: string | undefined;
  /** Agent profile targets only: the catalog profile id. */
  readonly profileId?: string | undefined;
  /** Agent profile targets only: the bound model id, or null for fixed-model adapters. */
  readonly model?: string | null | undefined;
  /** Agent profile targets only: the profile's cost tier. */
  readonly costTier?: AgentCostTier | undefined;
  /** Agent delegation targets only: per-target attach/spawn configuration. */
  readonly agentOptions?: AgentTargetOptions | undefined;
  /** Kind-specific structured payload validated by the registered kind spec. */
  readonly data?: PromptReferenceData | undefined;
}

export interface AgentSessionTargetReference extends PromptReference {
  readonly kind: 'agent-session';
  readonly sessionId: string;
  readonly agentOptions?: AgentAttachOptions | undefined;
}

export interface AgentProfileTargetReference extends PromptReference {
  readonly kind: 'agent-profile';
  readonly profileId: string;
  readonly adapterId: string;
  readonly model: string | null;
  readonly costTier: AgentCostTier;
  readonly agentOptions?: AgentSpawnOptions | undefined;
}

export interface PromptReferenceInput extends Partial<Omit<MentionTarget, 'label'>> {
  readonly kind: PromptReferenceKind;
  readonly name?: string | undefined;
  readonly label: string;
  /** Optional target path; defaults to `label` for file-like references. */
  readonly path?: string | undefined;
  readonly token?: string | undefined;
  readonly id?: string | undefined;
  /** Session mentions and agent-session targets: required for those kinds. */
  readonly sessionId?: string | undefined;
  /** Session mentions and agent targets: adapter that owns the referenced session. */
  readonly adapterId?: string | undefined;
  /** Session mentions only: recall excerpt to embed in the serialized block. */
  readonly excerpt?: string | undefined;
  /** Agent profile targets only: catalog profile id. */
  readonly profileId?: string | undefined;
  /** Agent profile targets only: bound model id (or null for fixed-model adapters). */
  readonly model?: string | null | undefined;
  /** Agent profile targets only: profile cost tier. */
  readonly costTier?: AgentCostTier | undefined;
  /** Agent targets only: attach/spawn options. */
  readonly agentOptions?: AgentTargetOptions | undefined;
  /** Optional pre-rendered context block for plugin-defined kinds. */
  readonly serialized?: string | undefined;
  /** Optional explicit display detail for plugin-defined kinds. */
  readonly detail?: string | undefined;
  /** Kind-specific structured payload validated by the registered kind spec. */
  readonly data?: PromptReferenceData | undefined;
}

export function referencePath(root: string, path: string): string {
  const target = path.trim();
  if (target === '') return '';
  if (target.startsWith('/') || /^[A-Za-z]:[\\/]/.test(target)) return target;
  const base = root.trim().replace(/[\\/]+$/, '');
  if (base === '') return target;
  return `${base}/${target.replace(/^\.\//, '')}`;
}

export function mentionRange(startLine: number, endLine: number): MentionLineRange | null {
  if (!Number.isFinite(startLine) || !Number.isFinite(endLine)) return null;
  const first = Math.trunc(Math.min(startLine, endLine));
  const last = Math.trunc(Math.max(startLine, endLine));
  if (first < 1 || last < 1) return null;
  return { start: first, end: last };
}

function rangeSuffix(range: MentionLineRange | undefined): string {
  if (range === undefined) return '';
  return range.start === range.end ? `:${range.start}` : `:${range.start}-${range.end}`;
}

export function mentionHeader(target: MentionTarget): string {
  const label = target.label.trim();
  if (label === '') return '';
  const context = target.context?.trim() ?? '';
  return `${label}${rangeSuffix(target.range)}${context === '' ? '' : ` in ${context}`}`;
}

function fenceFor(text: string): string {
  let longest = 0;
  let run = 0;
  for (const char of text) {
    if (char === '`') run += 1;
    else run = 0;
    longest = Math.max(longest, run);
  }
  return '`'.repeat(Math.max(3, longest + 1));
}

export function mentionReference(target: MentionTarget): string {
  const header = mentionHeader(target);
  if (header === '') return '';
  const text = target.text;
  if (text === undefined || text === '') return header;
  const fence = fenceFor(text);
  return `${header}\n${fence}\n${text}\n${fence}`;
}

function fileNameFromLabel(label: string): string {
  const trimmed = label.trim();
  const trailingSlash = /[\\/]$/.test(trimmed);
  const parts = trimmed.split(/[\\/]/).filter((part) => part !== '');
  if (parts.length === 0) return label;
  return `${parts[parts.length - 1] ?? label}${trailingSlash ? '/' : ''}`;
}

/**
 * Session mentions mirror the file token shape with a kind prefix
 * (`@session:<label>`, cf. `@app.ts:10-12` for files) so `composePromptWithReferences`
 * can treat every kind uniformly: the token in prose is replaced by `name`, and
 * the serialized block (label + recall excerpt) is appended for the agent.
 * `path` stays the label, as for every other kind; the machine-readable pointer
 * lives in `sessionId`/`adapterId` and in the serialized header.
 */
function buildSessionPromptReference(input: PromptReferenceInput, label: string): PromptReference | null {
  const sessionId = input.sessionId?.trim() ?? '';
  if (sessionId === '') return null;
  const adapterId = input.adapterId?.trim();
  const excerpt = input.excerpt !== undefined && input.excerpt !== '' ? input.excerpt : input.text;
  const name = input.name?.trim() || label;
  const rawToken = input.token?.trim() || `@session:${label}`;
  const token = rawToken.startsWith('@') ? rawToken : `@${rawToken}`;
  const header = `${label} (session ${sessionId}${adapterId ? `, ${adapterId}` : ''})`;
  const serialized =
    excerpt !== undefined && excerpt !== ''
      ? `${header}\n${fenceFor(excerpt)}\n${excerpt}\n${fenceFor(excerpt)}`
      : header;
  return {
    id: input.id?.trim() || fnv1a32Hex(`${input.kind}|${serialized}`),
    kind: 'session',
    name,
    detail: header,
    token,
    path: label,
    serialized,
    sessionId,
    ...(adapterId ? { adapterId } : {}),
    ...(excerpt !== undefined && excerpt !== '' ? { excerpt, snippet: excerpt } : {}),
  };
}

function normalizeToken(raw: string | undefined, fallback: string): string {
  const value = raw?.trim() || fallback;
  return value.startsWith('@') ? value : `@${value}`;
}

function tokenSlug(label: string): string {
  const collapsed = label
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._~/-]/g, '');
  return collapsed === '' ? 'agent' : collapsed;
}

function trimmedString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

type CompactOptionEntry<T extends object> = { [K in keyof T]-?: readonly [K, T[K] | undefined] }[keyof T];

/** Drop unset/empty entries from a field table so option objects stay sparse. */
function compactOptions<T extends object>(entries: readonly CompactOptionEntry<T>[]): Partial<T> | undefined {
  const result: Partial<T> = {};
  let hasEntries = false;
  for (const [key, value] of entries) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'string' && value === '') continue;
    result[key] = value;
    hasEntries = true;
  }
  return hasEntries ? result : undefined;
}

export function sanitizeAttachOptions(options?: AgentAttachOptions): Partial<AgentAttachOptions> | undefined {
  if (options === undefined) return undefined;
  return compactOptions<AgentAttachOptions>([
    ['role', trimmedString(options.role)],
    ['name', trimmedString(options.name)],
    ['autoSettle', options.autoSettle],
  ]);
}

export function sanitizeSpawnOptions(options?: AgentSpawnOptions): Partial<AgentSpawnOptions> | undefined {
  if (options === undefined) return undefined;
  const dependsOn = options.dependsOn
    ?.map((dep) => dep.trim())
    .filter((dep, i, all) => dep !== '' && all.indexOf(dep) === i);
  return compactOptions<AgentSpawnOptions>([
    ['role', trimmedString(options.role)],
    ['name', trimmedString(options.name)],
    ['workspaceMode', options.workspaceMode],
    ['baseRef', trimmedString(options.baseRef)],
    ['fromParticipantId', trimmedString(options.fromParticipantId)],
    ['dependsOn', dependsOn !== undefined && dependsOn.length > 0 ? dependsOn : undefined],
    ['includeDirty', options.includeDirty],
    ['effort', trimmedString(options.effort)],
    ['permissionMode', trimmedString(options.permissionMode)],
    ['maxCostTier', options.maxCostTier],
    ['autoSettle', options.autoSettle],
  ]);
}
/** Build an existing-session delegation target (`@agent:<label>`). */
export function buildAgentSessionTargetReference(
  input: PromptReferenceInput,
): AgentSessionTargetReference | null {
  const label = input.label.trim();
  const sessionId = input.sessionId?.trim() ?? '';
  if (label === '' || sessionId === '') return null;
  const adapterId = input.adapterId?.trim();
  const name = input.name?.trim() || label;
  const token = normalizeToken(input.token, `@agent:${tokenSlug(label)}`);
  const header = `${label} (session ${sessionId}${adapterId ? `, ${adapterId}` : ''})`;
  const agentOptions = sanitizeAttachOptions(input.agentOptions as AgentAttachOptions | undefined);
  return {
    id: input.id?.trim() || fnv1a32Hex(`agent-session|${sessionId}|${header}`),
    kind: 'agent-session',
    name,
    detail: header,
    token,
    path: sessionId,
    serialized: header,
    sessionId,
    ...(adapterId ? { adapterId } : {}),
    ...(agentOptions !== undefined ? { agentOptions } : {}),
  };
}
/** Build a catalog-agent spawn target (`@spawn:<profileId>`). */
export function buildAgentProfileTargetReference(
  input: PromptReferenceInput,
): AgentProfileTargetReference | null {
  const profileId = input.profileId?.trim() ?? '';
  const label = input.label.trim() || profileId;
  if (profileId === '' || label === '') return null;
  const adapterId = input.adapterId?.trim() ?? '';
  const model = input.model ?? null;
  const costTier: AgentCostTier = input.costTier ?? 'standard';
  const name = input.name?.trim() || label;
  const token = normalizeToken(input.token, `@spawn:${profileId}`);
  const modelLabel = adapterId !== '' ? `${adapterId}:${model ?? 'fixed'}` : (model ?? 'fixed');
  const header = `${label} (profile ${profileId}, ${modelLabel}, ${costTier})`;
  const agentOptions = sanitizeSpawnOptions(input.agentOptions as AgentSpawnOptions | undefined);
  return {
    id: input.id?.trim() || fnv1a32Hex(`agent-profile|${profileId}|${header}`),
    kind: 'agent-profile',
    name,
    detail: header,
    token,
    path: profileId,
    serialized: header,
    profileId,
    adapterId,
    model,
    costTier,
    ...(agentOptions !== undefined ? { agentOptions } : {}),
  };
}
/** Single declarative table of core kinds; registry/parser/serializer/formatter all derive from it. */
export const BUILTIN_PROMPT_REFERENCE_KINDS = [
  { kind: 'file', label: 'File', strategy: 'standard' },
  { kind: 'directory', label: 'Directory', strategy: 'standard' },
  { kind: 'selection', label: 'Code selection', strategy: 'standard' },
  { kind: 'git-diff', label: 'Git diff', strategy: 'standard' },
  { kind: 'session', label: 'Session', strategy: 'session' },
  { kind: 'agent-session', label: 'Agent session', strategy: 'agent-session' },
  { kind: 'agent-profile', label: 'Agent profile', strategy: 'agent-profile' },
  { kind: 'plugin', label: 'Plugin', strategy: 'plugin' },
  { kind: 'recipe', label: 'Recipe', strategy: 'recipe' },
] as const;
export type BuiltinPromptReferenceKind = (typeof BUILTIN_PROMPT_REFERENCE_KINDS)[number];
export type BuiltinPromptReferenceStrategy = BuiltinPromptReferenceKind['strategy'];

function builtinReferenceKind(kind: string): BuiltinPromptReferenceKind | undefined {
  return BUILTIN_PROMPT_REFERENCE_KINDS.find((entry) => entry.kind === kind);
}

/** True for delegation targets (`agent-session`, `agent-profile`), never recall/file references. */
export function isCoordinationTargetReference(ref: Pick<PromptReference, 'kind'>): boolean {
  const strategy = builtinReferenceKind(ref.kind)?.strategy;
  return strategy === 'agent-session' || strategy === 'agent-profile';
}

function buildStandardPromptReference(
  input: PromptReferenceInput,
  kind: string,
  label: string,
  fileLike: boolean,
): PromptReference | null {
  const context = input.context?.trim();
  const path = input.path?.trim() || label;
  if (path === '') return null;
  const header = mentionHeader({
    label,
    ...(input.range !== undefined ? { range: input.range } : {}),
    ...(context !== undefined && context !== '' ? { context } : {}),
  });
  if (header === '') return null;
  const serialized =
    input.serialized?.trim() ||
    mentionReference({
      label,
      ...(input.range !== undefined ? { range: input.range } : {}),
      ...(context !== undefined && context !== '' ? { context } : {}),
      ...(input.text !== undefined ? { text: input.text } : {}),
    });
  const baseName =
    input.name?.trim() || (fileLike ? `${fileNameFromLabel(label)}${rangeSuffix(input.range)}` : label);
  const rawToken =
    input.token?.trim() ||
    (fileLike ? `@${fileNameFromLabel(label)}${rangeSuffix(input.range)}` : `@${kind}:${tokenSlug(label)}`);
  const token = rawToken.startsWith('@') ? rawToken : `@${rawToken}`;
  const data =
    input.data === undefined || Object.keys(input.data).length === 0 ? undefined : { ...input.data };
  return {
    id: input.id?.trim() || fnv1a32Hex(`${kind}|${serialized}`),
    kind,
    name: baseName,
    detail: input.detail?.trim() || header,
    token,
    path,
    ...(input.range !== undefined ? { range: input.range } : {}),
    ...(context !== undefined && context !== '' ? { context } : {}),
    serialized,
    ...(input.text !== undefined && input.text !== '' ? { snippet: input.text } : {}),
    ...(data !== undefined ? { data } : {}),
  };
}

type PromptReferenceBuilder = (input: PromptReferenceInput, label: string) => PromptReference | null;
const BUILTIN_REFERENCE_BUILDERS: Readonly<Record<string, PromptReferenceBuilder>> = {
  'agent-profile': (input) => buildAgentProfileTargetReference(input),
  'agent-session': (input) => buildAgentSessionTargetReference(input),
  session: (input, label) => buildSessionPromptReference(input, label),
  plugin: (input, label) => buildStandardPromptReference(input, 'plugin', label, false),
  recipe: (input, label) => buildStandardPromptReference(input, 'recipe', label, false),
};
/**
 * Build a prompt reference for any kind. Core behavior comes from the built-in
 * kind table; plugin-defined kinds supply their own `serialized` block + data.
 */
export function buildPromptReference(input: PromptReferenceInput): PromptReference | null {
  const kind = input.kind.trim();
  if (kind === '') return null;
  const label = input.label.trim();
  if (label === '') return null;
  const normalized = { ...input, kind };
  const builtin = builtinReferenceKind(kind);
  const builder = builtin === undefined ? undefined : BUILTIN_REFERENCE_BUILDERS[builtin.strategy];
  if (builder !== undefined) return builder(normalized, label);
  return buildStandardPromptReference(normalized, kind, label, builtin?.strategy === 'standard');
}

export { relativeReferencePath } from '@dirijen/protocol/prompt-block';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The token as a whole word: not inside an address, a longer token or a `token:suffix`. */
export function tokenPattern(token: string): RegExp {
  return new RegExp(`(?<![\\w@])(${escapeRegex(token)})(?![\\w:-])`, 'g');
}

/**
 * Keep only references whose `@token` is still present in `text` (when tokens are
 * used), or keep all explicitly attached references. Kind-agnostic by design:
 * a session token (`@session:<label>`) follows the same replace-token-with-name
 * plus append-serialized-block path as file and git-diff tokens.
 */
export function composePromptWithReferences(draft: string, references: readonly PromptReference[]): string {
  const blocks: string[] = [];
  let prose = draft;
  const used: PromptReference[] = [];

  for (const ref of references) {
    if (tokenPattern(ref.token).test(prose)) {
      used.push(ref);
      // Strip bare standalone tokens if prose has other words, or replace inline token with readable name
      prose = prose.replace(tokenPattern(ref.token), ref.name);
    } else {
      used.push(ref);
    }
  }

  const trimmedProse = prose.replace(/[ \t]{2,}/g, ' ').trim();
  const singleBareToken = used.length === 1 && used[0] !== undefined && trimmedProse === used[0].name;

  if (trimmedProse !== '' && !singleBareToken) {
    blocks.push(trimmedProse);
  }
  for (const ref of used) {
    // Delegation targets compile through the skill-mediated mention block
    // server-side; their placeholder serialized text must never leak here.
    if (isCoordinationTargetReference(ref)) continue;
    if (ref.serialized.trim() !== '') {
      blocks.push(ref.serialized.trim());
    }
  }
  return blocks.join('\n\n');
}

/**
 * Plain prose for a draft with each reference token replaced by its readable
 * label, without appending the serialized blocks sent to the agent. Used for
 * UI metadata such as the auto-derived session title so a mention token never
 * leaks into the sidebar/header title.
 */
export function composePromptTitle(draft: string, references: readonly PromptReference[]): string {
  let prose = draft;
  for (const ref of references) {
    const pattern = tokenPattern(ref.token);
    if (pattern.test(prose)) {
      prose = prose.replace(pattern, ref.name);
    }
  }
  const trimmed = prose.replace(/[ \t]{2,}/g, ' ').trim();
  if (trimmed !== '') return trimmed;
  return references
    .map((ref) => ref.name.trim())
    .filter((name) => name !== '')
    .join(', ');
}
