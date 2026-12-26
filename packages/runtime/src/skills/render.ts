/**
 * Deterministic dynamic recipe-skill rendering.
 *
 * Canonical templates live in `skills/dirijen-recipe-*` with `{{key}}`
 * placeholders for live run/role/tool-surface context. Rendering replaces only
 * checked placeholders, preserves frontmatter name/description exactly, never
 * writes to disk, and returns byte sizes + SHA-256 digests.
 */

import { sha256Hex } from '@dirijen/platform';
import { DirijenError } from '@dirijen/protocol';
import type { SkillAsset, SkillAssetFile } from './assets.ts';
import { RECIPE_SKILL_IDS, type RecipeSkillId, recipeSkillName } from './constants.ts';

export const RECIPE_SKILL_VERSION = '1';

export const SKILL_PLACEHOLDER_KEYS = [
  'recipe_id',
  'recipe_version',
  'run_id',
  'root_id',
  'role',
  'participant_name',
  'session_id',
  'cwd',
  'workspace_mode',
  'worktree_path',
  'state_prefix',
  'channel',
  'tool_surface',
] as const;
export type SkillPlaceholderKey = (typeof SKILL_PLACEHOLDER_KEYS)[number];

const PLACEHOLDER_KEYS: ReadonlySet<string> = new Set(SKILL_PLACEHOLDER_KEYS);
const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

export type ToolSurface = 'mcp' | 'cli';

export interface SkillRenderContext {
  readonly runId?: string;
  readonly rootId?: string;
  readonly role?: string;
  readonly participantName?: string;
  readonly sessionId?: string;
  readonly cwd?: string;
  readonly workspaceMode?: string;
  readonly worktreePath?: string;
  readonly statePrefix?: string;
  readonly channel?: string;
  readonly toolSurface?: ToolSurface;
  /** Explicit recipe selection from run kind/meta/delegation. */
  readonly recipe?: RecipeSkillId;
  readonly runKind?: string;
  readonly meta?: Readonly<Record<string, unknown>>;
  /** Explicitly forced skill names for this session/prompt. */
  readonly forceSkills?: readonly string[];
}

export interface RenderedSkillFile extends SkillAssetFile {}

export interface RenderedSkill {
  readonly name: string;
  readonly kind: 'builtin' | 'recipe';
  readonly recipeId?: RecipeSkillId;
  readonly description: string;
  readonly triggers: readonly string[];
  readonly version?: string;
  readonly digest: string;
  readonly resources: 'static' | 'dynamic';
  readonly files: readonly RenderedSkillFile[];
  readonly skillFile: RenderedSkillFile;
}

/** Check every placeholder in a template is a known live-context key. */
export function collectPlaceholderKeys(content: string): readonly string[] {
  const keys = new Set<string>();
  for (const match of content.matchAll(PLACEHOLDER_RE)) {
    const key = match[1];
    if (key !== undefined) keys.add(key);
  }
  return [...keys].sort();
}

export function assertKnownPlaceholders(content: string, sourceLabel: string): void {
  for (const key of collectPlaceholderKeys(content)) {
    if (!PLACEHOLDER_KEYS.has(key)) {
      throw new DirijenError(
        'INVALID_STATE',
        `unknown skill template placeholder '{{${key}}}' in ${sourceLabel}`,
      );
    }
  }
}

function escapeValue(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function toolSurfaceText(surface: ToolSurface | undefined): string {
  if (surface === 'cli') {
    return (
      'This harness cannot consume MCP tools. Use the compact CLI fallback appendix below ' +
      'when present, or ask the coordinator for the equivalent `dirijen agent ...` command.'
    );
  }
  return (
    'MCP tools are available in this session. Call the `agent_*` tools named in this skill; ' +
    'treat CLI examples only as a fallback if a tool is missing from your tool list.'
  );
}

function resolvePlaceholderValues(
  recipeId: RecipeSkillId,
  version: string,
  context: SkillRenderContext,
): Record<SkillPlaceholderKey, string> {
  const rootId = context.rootId ?? '(no active root)';
  const runId = context.runId ?? '(no active run)';
  const role = context.role ?? 'coordinator';
  return {
    recipe_id: recipeId,
    recipe_version: version,
    run_id: escapeValue(runId),
    root_id: escapeValue(rootId),
    role: escapeValue(role),
    participant_name: escapeValue(context.participantName ?? role),
    session_id: escapeValue(context.sessionId ?? '(unknown session)'),
    cwd: escapeValue(context.cwd ?? '(unknown)'),
    workspace_mode: escapeValue(context.workspaceMode ?? 'shared'),
    worktree_path: escapeValue(context.worktreePath ?? 'none'),
    state_prefix: escapeValue(context.statePrefix ?? `recipe:${runId}`),
    channel: escapeValue(context.channel ?? 'coord'),
    tool_surface: escapeValue(toolSurfaceText(context.toolSurface)),
  };
}

/**
 * Render the body (everything after the frontmatter block) of a recipe skill
 * file. Frontmatter is preserved byte-for-byte so `name`/`description` match
 * the canonical asset field-for-field.
 */
export function renderTemplateBody(
  content: string,
  values: Readonly<Record<SkillPlaceholderKey, string>>,
  sourceLabel = 'skill',
): string {
  assertKnownPlaceholders(content, sourceLabel);
  const frontmatterMatch = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(content);
  if (frontmatterMatch === null) {
    return content.replace(
      PLACEHOLDER_RE,
      (whole, key: string) => values[key as SkillPlaceholderKey] ?? whole,
    );
  }
  const frontmatter = frontmatterMatch[0];
  const body = content.slice(frontmatter.length);
  const renderedBody = body.replace(
    PLACEHOLDER_RE,
    (whole, key: string) => values[key as SkillPlaceholderKey] ?? whole,
  );
  return `${frontmatter}${renderedBody}`;
}

/** Vertically stable combined digest across every rendered file. */
export function skillDigest(files: readonly SkillAssetFile[]): string {
  return sha256Hex(
    files
      .map((file) => `${file.path}\0${file.sha256}`)
      .sort((a, b) => a.localeCompare(b))
      .join('\n'),
  );
}

function deriveTriggers(asset: SkillAsset): readonly string[] {
  if (asset.frontmatter.triggers.length > 0) return asset.frontmatter.triggers;
  const phrases: string[] = [];
  for (const sentence of asset.frontmatter.description.split(/(?<=[.;])\s+/)) {
    const trimmed = sentence.trim();
    if (/^(?:use when|triggers?)\b/i.test(trimmed)) {
      phrases.push(trimmed.replace(/\.$/, ''));
    }
  }
  return phrases;
}

export function renderSkillAsset(asset: SkillAsset, context: SkillRenderContext = {}): RenderedSkill {
  const baseVersion = asset.frontmatter.version ?? RECIPE_SKILL_VERSION;
  const recipeId = asset.recipeId;
  if (recipeId === undefined) {
    for (const file of asset.files) {
      assertKnownPlaceholders(file.content, `${asset.name}/${file.path}`);
    }
    return {
      name: asset.name,
      kind: 'builtin',
      description: asset.frontmatter.description,
      triggers: deriveTriggers(asset),
      ...(asset.frontmatter.version !== undefined ? { version: asset.frontmatter.version } : {}),
      digest: skillDigest(asset.files),
      resources: 'static',
      files: asset.files,
      skillFile: asset.skillFile,
    };
  }
  const values = resolvePlaceholderValues(recipeId, baseVersion, context);
  const files: RenderedSkillFile[] = asset.files.map((file) => {
    const rendered = renderTemplateBody(file.content, values, `${asset.name}/${file.path}`);
    return {
      path: file.path,
      content: rendered,
      bytes: Buffer.byteLength(rendered, 'utf8'),
      sha256: sha256Hex(rendered),
    };
  });
  const skillFile = files.find((file) => file.path === 'SKILL.md') ?? files[0];
  if (skillFile === undefined) {
    throw new DirijenError('INVALID_STATE', `skill ${asset.name} has no files`);
  }
  return {
    name: asset.name,
    kind: 'recipe',
    recipeId,
    description: asset.frontmatter.description,
    triggers: deriveTriggers(asset),
    version: baseVersion,
    digest: skillDigest(files),
    resources: 'dynamic',
    files,
    skillFile,
  };
}

function normalizeRecipeId(raw: unknown): RecipeSkillId | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (trimmed === '') return undefined;
  const bare = trimmed.startsWith('dirijen-recipe-') ? trimmed.slice('dirijen-recipe-'.length) : trimmed;
  return (RECIPE_SKILL_IDS as readonly string[]).includes(bare) ? (bare as RecipeSkillId) : undefined;
}

const RECIPE_NAME_RE = /dirijen-recipe-([a-z0-9-]+)/g;
const RECIPE_ATTR_RE = /\b(?:recipe|runKind|run-kind|kind)\s*[:=]\s*"?([a-z0-9-]+)"?/gi;

/**
 * Deterministic recipe selection: explicit context recipe > `context.meta.recipe`
 * > `context.runKind` > mention/attribute in prompt text > orchestrator default
 * for coordination mentions. Returns undefined when no recipe trigger fired.
 */
export function selectRecipeId(input: {
  readonly text?: string;
  readonly context?: SkillRenderContext;
}): RecipeSkillId | undefined {
  const context = input.context;
  const explicit =
    normalizeRecipeId(context?.recipe) ??
    normalizeRecipeId(context?.meta?.['recipe']) ??
    normalizeRecipeId(context?.runKind) ??
    normalizeRecipeId(context?.meta?.['runKind']);
  if (explicit !== undefined) return explicit;
  const text = input.text ?? '';
  for (const match of text.matchAll(RECIPE_NAME_RE)) {
    const candidate = normalizeRecipeId(`dirijen-recipe-${match[1] ?? ''}`);
    if (candidate !== undefined) return candidate;
  }
  for (const match of text.matchAll(RECIPE_ATTR_RE)) {
    const candidate = normalizeRecipeId(match[1]);
    if (candidate !== undefined) return candidate;
  }
  if (
    text.includes('<dirijen_coordination_mentions') ||
    text.includes('@spawn:') ||
    text.includes('@attach:')
  ) {
    return 'orchestrator';
  }
  const forced = context?.forceSkills ?? [];
  for (const skill of forced) {
    const candidate = normalizeRecipeId(skill);
    if (candidate !== undefined) return candidate;
  }
  return undefined;
}

/** True when prompt text or context requests a named skill body directly. */
export function requestedSkillNames(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(/dirijen-(?:recipe-)?[a-z0-9-]+/g)) {
    const name = match[0];
    if (name.startsWith('dirijen-recipe-') || name === 'dirijen-agent' || name === 'dirijen-recall') {
      names.push(name);
    }
  }
  return [...new Set(names)];
}

export function recipeSkillForId(id: RecipeSkillId): string {
  return recipeSkillName(id);
}
