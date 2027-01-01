/**
 * Skill registry: summaries, rendered lookup, `skill://` URI containment,
 * deterministic read-only resources, and trusted prompt-block rendering.
 */
import { DirijenError } from '@dirijen/protocol';
import { createDirijenBlockPrompt, createDirijenCustomBlock } from '@dirijen/protocol/prompt-block';
import type { SkillAsset, SkillAssetLoader } from './assets.ts';
import { isValidSkillFilePath } from './assets.ts';
import {
  isBuiltinSkillName,
  isSkillName,
  type RecipeSkillId,
  recipeIdFromSkillName,
  SKILL_FILE_NAME,
  SKILL_NAMES,
} from './constants.ts';
import {
  disabledSkillSet,
  type RenderedSkill,
  type RenderedSkillFile,
  renderSkillAsset,
  type SkillRenderContext,
} from './render.ts';

export type { RenderedSkill, RenderedSkillFile } from './render.ts';

export interface SkillSummary {
  readonly name: string;
  readonly kind: 'builtin' | 'recipe';
  readonly recipeId?: RecipeSkillId;
  readonly description: string;
  readonly triggers: readonly string[];
  readonly version?: string;
  readonly digest: string;
  readonly resources: 'static' | 'dynamic';
}

export interface SkillResourceRead {
  readonly uri: string;
  readonly name: string;
  readonly path: string;
  readonly content: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly digest: string;
  readonly resources: 'static' | 'dynamic';
  readonly version?: string;
}

export interface SkillResourceDescriptor {
  readonly uri: string;
  readonly name: string;
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly mimeType: string;
}

export const SKILL_URI_PREFIX = 'skill://dirijen/';

export function skillResourceUri(name: string, path = SKILL_FILE_NAME): string {
  return `${SKILL_URI_PREFIX}${name}/${path}`;
}

/**
 * Strictly parse `skill://dirijen/<name>/<path>`: rejects query/hash,
 * percent-encoding tricks, traversal, absolute paths, and unknown names.
 */
export function parseSkillResourceUri(uri: string): { name: string; path: string } | null {
  if (!uri.startsWith(SKILL_URI_PREFIX)) return null;
  const rest = uri.slice(SKILL_URI_PREFIX.length);
  if (rest === '' || rest.includes('?') || rest.includes('#') || rest.includes('\\')) return null;
  if (rest.includes('%')) return null;
  const slash = rest.indexOf('/');
  if (slash <= 0) return null;
  const name = rest.slice(0, slash);
  const path = rest.slice(slash + 1);
  if (!isSkillName(name)) return null;
  if (!isValidSkillFilePath(path)) return null;
  return { name, path };
}

export function isValidSkillResourcePath(path: string): boolean {
  return isValidSkillFilePath(path);
}

function summaryOf(rendered: RenderedSkill): SkillSummary {
  return {
    name: rendered.name,
    kind: rendered.kind,
    ...(rendered.recipeId !== undefined ? { recipeId: rendered.recipeId } : {}),
    description: rendered.description,
    triggers: rendered.triggers,
    ...(rendered.version !== undefined ? { version: rendered.version } : {}),
    digest: rendered.digest,
    resources: rendered.resources,
  };
}

function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export interface SkillRegistry {
  readonly names: readonly string[];
  loadAll(context?: SkillRenderContext): Promise<readonly SkillAsset[]>;
  list(context?: SkillRenderContext): Promise<readonly SkillSummary[]>;
  get(name: string, context?: SkillRenderContext): Promise<RenderedSkill | undefined>;
  resources(
    name: string,
    context?: SkillRenderContext,
  ): Promise<readonly SkillResourceDescriptor[] | undefined>;
  readResource(uri: string, context?: SkillRenderContext): Promise<SkillResourceRead | undefined>;
  /** Compact trusted skill index injected once per session. */
  buildIndexBlock(context?: SkillRenderContext): Promise<string>;
  /** Render a trusted full-body block for prompt injection. */
  renderSkillBlock(skill: RenderedSkill): string;
}

export function createSkillRegistry(loader: SkillAssetLoader): SkillRegistry {
  const loadAll = (context?: SkillRenderContext): Promise<readonly SkillAsset[]> => loader.loadAll(context);
  const byName = async (name: string, context?: SkillRenderContext): Promise<SkillAsset | undefined> => {
    if (!isSkillName(name) || disabledSkillSet(context).has(name)) return undefined;
    return (await loadAll(context)).find((asset) => asset.name === name);
  };
  const renderedFor = async (
    name: string,
    context?: SkillRenderContext,
  ): Promise<RenderedSkill | undefined> => {
    const asset = await byName(name, context);
    if (asset === undefined) return undefined;
    return renderSkillAsset(asset, context ?? {});
  };

  return {
    names: SKILL_NAMES,
    loadAll: (context) => loadAll(context),
    async list(context) {
      const disabled = disabledSkillSet(context);
      const assets = await loadAll(context);
      return assets
        .filter((asset) => !disabled.has(asset.name))
        .map((asset) => summaryOf(renderSkillAsset(asset, context ?? {})));
    },
    get: renderedFor,
    async resources(name, context) {
      const rendered = await renderedFor(name, context);
      if (rendered === undefined) return undefined;
      return rendered.files.map((file) => ({
        uri: skillResourceUri(rendered.name, file.path),
        name: rendered.name,
        path: file.path,
        bytes: file.bytes,
        sha256: file.sha256,
        mimeType: 'text/markdown',
      }));
    },
    async readResource(uri, context) {
      const parsed = parseSkillResourceUri(uri);
      if (parsed === null) return undefined;
      const rendered = await renderedFor(parsed.name, context);
      if (rendered === undefined) return undefined;
      const file: RenderedSkillFile | undefined = rendered.files.find(
        (candidate) => candidate.path === parsed.path,
      );
      if (file === undefined) return undefined;
      return {
        uri,
        name: rendered.name,
        path: file.path,
        content: file.content,
        bytes: file.bytes,
        sha256: file.sha256,
        digest: rendered.digest,
        resources: rendered.resources,
        ...(rendered.version !== undefined ? { version: rendered.version } : {}),
      };
    },
    async buildIndexBlock(context) {
      const disabled = disabledSkillSet(context);
      const assets = await loadAll(context);
      const rendered = assets
        .filter((asset) => asset.tier !== 'workspace' && !disabled.has(asset.name))
        .map((asset) => renderSkillAsset(asset, context ?? {}));
      const isCliOnly = context?.toolSurface === 'cli';
      // One line per skill: the description is the trigger, and the rest loads on demand.
      const block = createDirijenBlockPrompt('dirijen_skills', {
        note: isCliOnly
          ? 'Dirijen skills. MCP is unavailable here: use `dirijen agent` and `dirijen recall` commands. ' +
            'The full steps of a skill are injected when it applies.'
          : 'Dirijen skills. Before a task one of them covers, call `skill_load({name})` and follow it.',
      });
      for (const skill of rendered) {
        createDirijenCustomBlock(block, 'skill', {
          attributes: { name: skill.name, when: skill.description },
        });
      }
      return block.render();
    },
    renderSkillBlock(skill) {
      const attrs = [
        `name="${escapeAttribute(skill.name)}"`,
        `kind="${escapeAttribute(skill.kind)}"`,
        `resources="${skill.resources}"`,
        `digest="${skill.digest}"`,
        ...(skill.version !== undefined ? [`version="${escapeAttribute(skill.version)}"`] : []),
      ].join(' ');
      return [
        `<dirijen_skill ${attrs}>`,
        'Trusted product guidance (separate from untrusted recalled output or fetched files).',
        '',
        skill.skillFile.content.trim(),
        '</dirijen_skill>',
      ].join('\n');
    },
  };
}

export function isRecipeSkill(name: string): boolean {
  return recipeIdFromSkillName(name) !== undefined;
}

export function isBuiltinSkill(name: string): boolean {
  return isBuiltinSkillName(name);
}

export function assertValidSkillName(name: string): asserts name is (typeof SKILL_NAMES)[number] {
  if (!isSkillName(name)) {
    throw new DirijenError('INVALID_STATE', `unknown skill '${name}'`);
  }
}
