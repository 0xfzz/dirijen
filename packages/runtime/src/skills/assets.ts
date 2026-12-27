/**
 * Canonical bundled skill assets.
 *
 * The repository-root `skills/` tree is synced byte-for-byte into
 * `packages/runtime/src/skills/assets/` (recursively: `SKILL.md` plus
 * `references/*.md`). Runtime hosts load them through the injected filesystem
 * port; nothing is ever copied into harness skill directories or worktrees.
 */
import { type FileSystem, moduleRelativePath, sha256Hex } from '@dirijen/platform';
import {
  isBuiltinSkillName,
  isSkillName,
  type RecipeSkillId,
  recipeIdFromSkillName,
  SKILL_FILE_NAME,
  SKILL_NAMES,
} from './constants.ts';
import { isValidSkillFilePath, parseSkillFrontmatter, type SkillFrontmatter } from './frontmatter.ts';

export type { SkillFrontmatter } from './frontmatter.ts';
export { isValidRecipeReferencePath, isValidSkillFilePath, parseSkillFrontmatter } from './frontmatter.ts';

export type SkillAssetTier = 'builtin' | 'plugin' | 'user' | 'workspace';

export interface SkillAssetLoadContext {
  readonly cwd?: string | undefined;
}

export interface SkillAssetFile {
  /** Bundle-relative POSIX path, e.g. `SKILL.md` or `references/recovery.md`. */
  readonly path: string;
  readonly content: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface SkillAsset {
  readonly name: string;
  readonly kind: 'builtin' | 'recipe';
  readonly recipeId?: RecipeSkillId;
  /** Recipe tier; workspace recipes are excluded from the Turn 1 skill index. */
  readonly tier?: SkillAssetTier;
  readonly frontmatter: SkillFrontmatter;
  /** `SKILL.md` first, then reference files sorted lexicographically. */
  readonly files: readonly SkillAssetFile[];
  readonly skillFile: SkillAssetFile;
  readonly references: readonly SkillAssetFile[];
}

export interface SkillAssetLoader {
  loadAll(context?: SkillAssetLoadContext): Promise<readonly SkillAsset[]>;
  load(name: string, context?: SkillAssetLoadContext): Promise<SkillAsset | undefined>;
}

export interface SkillAssetLoaderOptions {
  /** Filesystem port used to read the bundled files. */
  readonly fs: Pick<FileSystem, 'readFile' | 'readdir' | 'lstat'>;
  /** Override the canonical bundled assets directory (tests/embedding). */
  readonly root?: string;
}

export const DEFAULT_SKILL_ASSETS_ROOT = moduleRelativePath(import.meta.url, 'assets');

async function listSkillFiles(
  fs: Pick<FileSystem, 'readdir' | 'lstat'>,
  dir: string,
  prefix = '',
): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    const fullPath = `${dir}/${entry.name}`;
    if (entry.isSymbolicLink()) {
      throw new Error(`skill asset must not be a symlink: ${relative}`);
    }
    if (entry.isDirectory()) {
      if (prefix === '' && entry.name !== 'references') {
        throw new Error(`unexpected skill asset directory: ${relative}`);
      }
      files.push(...(await listSkillFiles(fs, fullPath, relative)));
      continue;
    }
    if (!entry.isFile()) continue;
    if (!isValidSkillFilePath(relative)) {
      throw new Error(`unexpected skill asset file: ${relative}`);
    }
    files.push(relative);
  }
  return files;
}

async function readSkillAsset(
  fs: Pick<FileSystem, 'readFile' | 'readdir' | 'lstat'>,
  root: string,
  name: string,
): Promise<SkillAsset | undefined> {
  if (!isSkillName(name)) return undefined;
  const dir = `${root}/${name}`;
  const stat = await fs.lstat(dir).catch(() => null);
  if (stat === null) return undefined;
  if (stat.isSymbolicLink()) throw new Error(`skill asset directory must not be a symlink: ${name}`);
  if (!stat.isDirectory()) return undefined;
  const paths = await listSkillFiles(fs, dir);
  if (!paths.includes(SKILL_FILE_NAME)) {
    throw new Error(`skill asset is missing ${SKILL_FILE_NAME}: ${name}`);
  }
  paths.sort((a, b) => {
    if (a === SKILL_FILE_NAME) return -1;
    if (b === SKILL_FILE_NAME) return 1;
    return a.localeCompare(b);
  });
  const files: SkillAssetFile[] = [];
  for (const path of paths) {
    const content = await fs.readFile(`${dir}/${path}`, 'utf8');
    files.push({
      path,
      content,
      bytes: Buffer.byteLength(content, 'utf8'),
      sha256: sha256Hex(content),
    });
  }
  const skillFile = files.find((file) => file.path === SKILL_FILE_NAME);
  if (skillFile === undefined) throw new Error(`missing ${SKILL_FILE_NAME}: ${name}`);
  const frontmatter = parseSkillFrontmatter(skillFile.content);
  if (frontmatter === null) {
    throw new Error(`skill ${name} has invalid YAML frontmatter`);
  }
  if (frontmatter.name !== name) {
    throw new Error(`skill ${name} frontmatter name '${frontmatter.name}' must match folder name`);
  }
  const recipeId = recipeIdFromSkillName(name);
  if (recipeId === undefined && !isBuiltinSkillName(name)) {
    throw new Error(`unregistered skill asset: ${name}`);
  }
  return {
    name,
    kind: recipeId === undefined ? 'builtin' : 'recipe',
    ...(recipeId !== undefined ? { recipeId } : {}),
    tier: 'builtin',
    frontmatter,
    files,
    skillFile,
    references: files.filter((file) => file.path !== SKILL_FILE_NAME),
  };
}

/** Create a loader over the canonical bundled assets (or an injected root). */
export function createSkillAssetLoader(options: SkillAssetLoaderOptions): SkillAssetLoader {
  const root = options.root ?? DEFAULT_SKILL_ASSETS_ROOT;
  let cache: Promise<readonly SkillAsset[]> | null = null;
  const loadAll = (): Promise<readonly SkillAsset[]> => {
    cache ??= (async () => {
      const assets: SkillAsset[] = [];
      for (const name of SKILL_NAMES) {
        const asset = await readSkillAsset(options.fs, root, name);
        if (asset !== undefined) assets.push(asset);
      }
      return assets;
    })();
    return cache;
  };
  return {
    loadAll,
    async load(name) {
      if (!isSkillName(name)) return undefined;
      const assets = await loadAll();
      return assets.find((asset) => asset.name === name);
    },
  };
}

/** In-memory loader for tests and embedding hosts. */
export function createStaticSkillAssetLoader(assets: readonly SkillAsset[]): SkillAssetLoader {
  const byName = new Map(assets.map((asset) => [asset.name, asset]));
  return {
    loadAll: () => Promise.resolve([...byName.values()]),
    load: (name) => Promise.resolve(byName.get(name)),
  };
}

/**
 * Compose a static/bundled loader with a dynamic recipe loader (custom recipes
 * and workspaces). Base assets always win on `load`, so dynamic sources can
 * never shadow built-ins.
 */
export interface CompositeSkillAssetLoaderOptions {
  readonly base: SkillAssetLoader;
  readonly dynamic: SkillAssetLoader;
}

export function createCompositeSkillAssetLoader(options: CompositeSkillAssetLoaderOptions): SkillAssetLoader {
  return {
    async loadAll(context) {
      const base = await options.base.loadAll(context);
      let dynamic: readonly SkillAsset[] = [];
      try {
        dynamic = await options.dynamic.loadAll(context);
      } catch {
        dynamic = [];
      }
      if (dynamic.length === 0) return base;
      const byName = new Map<string, SkillAsset>();
      for (const asset of base) byName.set(asset.name, asset);
      for (const asset of dynamic) {
        if (!byName.has(asset.name)) byName.set(asset.name, asset);
      }
      return [...byName.values()];
    },
    async load(name, context) {
      const fromBase = await options.base.load(name, context);
      if (fromBase !== undefined) return fromBase;
      return options.dynamic.load(name, context);
    },
  };
}

/** Build the canonical `SkillAsset` value from raw files (used by fixtures/migrations). */
export function buildSkillAsset(
  name: string,
  files: ReadonlyArray<{ path: string; content: string }>,
  options: { readonly tier?: SkillAssetTier | undefined } = {},
): SkillAsset {
  if (!isSkillName(name)) throw new Error(`unregistered skill: ${name}`);
  const normalized = files.map((file) => ({
    path: file.path,
    content: file.content,
    bytes: Buffer.byteLength(file.content, 'utf8'),
    sha256: sha256Hex(file.content),
  }));
  const skillFile = normalized.find((file) => file.path === SKILL_FILE_NAME);
  if (skillFile === undefined) throw new Error(`skill ${name} is missing ${SKILL_FILE_NAME}`);
  const frontmatter = parseSkillFrontmatter(skillFile.content);
  if (frontmatter === null) throw new Error(`skill ${name} has invalid frontmatter`);
  const ordered = [
    skillFile,
    ...normalized
      .filter((file) => file.path !== SKILL_FILE_NAME)
      .sort((a, b) => a.path.localeCompare(b.path)),
  ];
  const recipeId = recipeIdFromSkillName(name);
  return {
    name,
    kind: recipeId === undefined ? 'builtin' : 'recipe',
    ...(recipeId !== undefined ? { recipeId } : {}),
    ...(options.tier !== undefined ? { tier: options.tier } : {}),
    frontmatter,
    files: ordered,
    skillFile,
    references: ordered.filter((file) => file.path !== SKILL_FILE_NAME),
  };
}
