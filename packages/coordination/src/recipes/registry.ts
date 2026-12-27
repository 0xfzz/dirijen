/**
 * Tier-aware coordination recipe registry (`builtin < plugin < user < workspace`).
 *
 * Built-in recipes are shipped canonical skills and are read-only. Custom
 * recipes are folder-per-recipe bundles (`SKILL.md` + optional `recipe.json`
 * sidecar + `references/*.md`) persisted under the user state directory or the
 * workspace `.dirijen/recipes/` directory. All disk and provider reads/writes
 * enforce non-shadowing, size/count caps, symlink rejection, and placeholder
 * allowlists.
 */

import { STATE_DIR_NAME } from '@dirijen/platform';
import { errorMessage } from '@dirijen/protocol';
import {
  DEFAULT_SKILL_ASSETS_ROOT,
  isValidRecipeReferencePath,
  parseSkillFrontmatter,
  SKILL_FILE_NAME,
  type SkillAsset,
  type SkillAssetLoader,
} from '@dirijen/runtime';
import { defaultCoordinationFs } from '../io-ports.ts';
import { CoordError } from '../types/primitives.ts';
import {
  BUILTIN_RECIPE_LOOKUP,
  RECIPE_GUIDANCE,
  RECIPE_GUIDANCE_IDS,
  type RecipeGuidanceSpec,
  recipeSkillUri,
} from './guidance.ts';

import {
  buildDefinition,
  type CoordinationRecipeReference,
  type CustomRecipeDefinition,
  formatSkillMd,
  RECIPE_DEFAULT_PHASES,
  RECIPE_ID_PATTERN,
  RECIPE_MAX_PER_TIER,
  RECIPE_MAX_REFERENCES,
  RECIPE_MAX_SIDECAR_BYTES,
  RECIPE_MAX_SKILL_BYTES,
  RECIPE_RESERVED_IDS,
  type RecipeProvider,
  type RecipeProviderEntry,
  type RecipeRegistryOptions,
  type RecipeScope,
  type RecipeSource,
  type RecipeSummary,
  type RecipeUpsertSpec,
  recipeAssetOf,
  recipeSkillName,
  SIDECAR_FILE_NAME,
  stripFrontmatter,
  toSummary,
  validateCostTier,
  validateNameAndDescription,
  validatePhases,
  validatePlaceholders,
  validateReferences,
  validateVersion,
  validateViewerKind,
} from './registry-model.ts';

export * from './registry-model.ts';

export interface RecipeRegistry {
  list(cwd?: string, opts?: { readonly includeWorkspace?: boolean }): RecipeSummary[];
  get(id: string, cwd?: string): CustomRecipeDefinition | undefined;
  upsert(id: string, spec: RecipeUpsertSpec, scope: RecipeScope, cwd?: string): CustomRecipeDefinition;
  remove(id: string, scope: RecipeScope, cwd?: string): boolean;
  registerProvider(provider: RecipeProvider): () => void;
  guidanceFor(id: string, cwd?: string): RecipeGuidanceSpec | undefined;
  /** Guidance lookup adapter compatible with run/state guardrails. */
  asGuidanceLookup(cwd?: string): {
    readonly get: (id: string) => RecipeGuidanceSpec | undefined;
    readonly ids: () => readonly string[];
  };
  asSkillAssetLoader(cwd?: string): SkillAssetLoader;
}

export function createRecipeRegistry(options: RecipeRegistryOptions): RecipeRegistry {
  const fs = options.fs ?? defaultCoordinationFs;
  // Never fall back to the real host filesystem when an injected port omits an
  // optional method: a fake fs must only ever touch its own injected paths.
  const readSafe = (path: string, maxBytes: number): string => {
    if (fs.readFileSafe !== undefined) return fs.readFileSafe(path, maxBytes);
    const content = fs.readFileSync(path, 'utf8');
    if (Buffer.byteLength(content, 'utf8') > maxBytes) {
      throw new CoordError('INVALID_STATE', `file exceeds ${maxBytes} bytes: ${path}`);
    }
    return content;
  };
  const writeAtomic = (path: string, content: string): void => {
    if (fs.writeAtomic !== undefined) fs.writeAtomic(path, content);
    else fs.writeFileSync(path, content, 'utf8');
  };
  const removeDir = (path: string): void => {
    if (fs.removeDir !== undefined) fs.removeDir(path);
    else fs.rmSync(path, { recursive: true, force: true });
  };
  const stateDir = options.stateDir;
  const defaultCwd = options.defaultCwd ?? process.cwd();
  const providers = new Map<string, RecipeProvider>();

  /** O_NOFOLLOW only guards the leaf: reject symlinks in any ancestor too. */
  const assertNoSymlinkedAncestors = (path: string): void => {
    const normalized = path.replace(/[\\/]+$/, '');
    const parts = normalized.split(/[\\/]/);
    let current = normalized.startsWith('/') ? '/' : '';
    for (const part of parts) {
      if (part === '') continue;
      current =
        current === '' || current.endsWith('/') || current.endsWith('\\')
          ? `${current}${part}`
          : `${current}/${part}`;
      const stat = fs.lstatSync?.(current);
      if (stat?.isSymbolicLink === true) {
        throw new CoordError('INVALID_STATE', `recipe path must not contain a symlink: ${current}`);
      }
    }
  };

  const userTierDir = (): string => `${stateDir.replace(/[\\/]+$/, '')}/recipes`;
  const workspaceTierDir = (cwd: string | undefined): string =>
    `${(cwd ?? defaultCwd).replace(/[\\/]+$/, '')}/${STATE_DIR_NAME}/recipes`;

  const readSidecar = (
    dir: string,
  ): {
    phases?: readonly string[];
    initialPhase?: string;
    version?: string;
    viewerKind?: string;
    defaultMaxCostTier?: string;
    recipeData?: unknown;
  } => {
    const path = `${dir}/${SIDECAR_FILE_NAME}`;
    const stat = fs.lstatSync?.(path);
    if (stat === null || stat === undefined) return {};
    if (stat.isSymbolicLink) throw new CoordError('INVALID_STATE', 'recipe.json must not be a symlink');
    if (!stat.isFile) return {};
    const raw = readSafe(path, RECIPE_MAX_SIDECAR_BYTES);
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new CoordError('INVALID_STATE', 'recipe.json must be an object');
    }
    const record = parsed as Record<string, unknown>;
    if (record['kind'] !== 'dirijen.recipe' || record['schemaVersion'] !== 1) {
      throw new CoordError('INVALID_STATE', 'unsupported recipe.json kind/schemaVersion');
    }
    const data = record['data'];
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      throw new CoordError('INVALID_STATE', 'recipe.json data must be an object');
    }
    const body = data as Record<string, unknown>;
    const phases = Array.isArray(body['phases'])
      ? body['phases'].filter((phase): phase is string => typeof phase === 'string')
      : undefined;
    return {
      ...(phases !== undefined ? { phases } : {}),
      ...(typeof body['initialPhase'] === 'string' ? { initialPhase: body['initialPhase'] } : {}),
      ...(typeof body['version'] === 'string' ? { version: body['version'] } : {}),
      ...(typeof body['viewerKind'] === 'string' ? { viewerKind: body['viewerKind'] } : {}),
      ...(typeof body['defaultMaxCostTier'] === 'string'
        ? { defaultMaxCostTier: body['defaultMaxCostTier'] }
        : {}),
      ...(body['recipeData'] !== undefined ? { recipeData: body['recipeData'] } : {}),
    };
  };

  const readReferences = (dir: string): CoordinationRecipeReference[] => {
    const refsDir = `${dir}/references`;
    const dirStat = fs.lstatSync?.(refsDir);
    if (dirStat === null || dirStat === undefined) return [];
    if (dirStat.isSymbolicLink || !dirStat.isDirectory) {
      throw new CoordError('INVALID_STATE', 'recipe references directory must be a real directory');
    }
    const names = [...(fs.readdirSync?.(refsDir) ?? [])].sort();
    if (names.length > RECIPE_MAX_REFERENCES) {
      throw new CoordError('INVALID_STATE', `recipe supports at most ${RECIPE_MAX_REFERENCES} references`);
    }
    const refs: CoordinationRecipeReference[] = [];
    for (const name of names) {
      const relPath = `references/${name}`;
      if (!isValidRecipeReferencePath(relPath)) {
        throw new CoordError('INVALID_STATE', `unexpected recipe reference file '${name}'`);
      }
      refs.push({
        path: relPath,
        content: readSafe(`${refsDir}/${name}`, RECIPE_MAX_SKILL_BYTES),
      });
    }
    return refs;
  };

  const readDiskRecipe = (
    tierDir: string,
    id: string,
    source: 'user' | 'workspace',
  ): CustomRecipeDefinition | undefined => {
    assertNoSymlinkedAncestors(tierDir);
    const dir = `${tierDir}/${id}`;
    const dirStat = fs.lstatSync?.(dir);
    if (dirStat === null || dirStat === undefined) return undefined;
    if (dirStat.isSymbolicLink || !dirStat.isDirectory) {
      throw new CoordError('INVALID_STATE', `recipe directory '${id}' must not be a symlink`);
    }
    const skillPath = `${dir}/${SKILL_FILE_NAME}`;
    const skillStat = fs.lstatSync?.(skillPath);
    if (skillStat === null || skillStat === undefined) return undefined;
    if (skillStat.isSymbolicLink || !skillStat.isFile) {
      throw new CoordError('INVALID_STATE', `recipe SKILL.md for '${id}' must be a regular file`);
    }
    const skillMd = readSafe(skillPath, RECIPE_MAX_SKILL_BYTES);
    const frontmatter = parseSkillFrontmatter(skillMd);
    if (frontmatter === null || frontmatter.name !== recipeSkillName(id)) {
      throw new CoordError('INVALID_STATE', `recipe '${id}' SKILL.md frontmatter name must match`);
    }
    let sidecar: ReturnType<typeof readSidecar>;
    try {
      sidecar = readSidecar(dir);
    } catch (error) {
      throw new CoordError('INVALID_STATE', `invalid recipe.json for '${id}': ${errorMessage(error)}`);
    }
    const body = stripFrontmatter(skillMd).trim();
    const { name, description } = validateNameAndDescription(id, frontmatter.name, frontmatter.description);
    const { phases, initialPhase } = validatePhases(
      sidecar.phases ?? [...RECIPE_DEFAULT_PHASES],
      sidecar.initialPhase,
    );
    const version = validateVersion(sidecar.version ?? frontmatter.version, '1');
    const viewerKind = validateViewerKind(sidecar.viewerKind);
    const defaultMaxCostTier = validateCostTier(source, sidecar.defaultMaxCostTier);
    const references = readReferences(dir);
    validatePlaceholders(`${recipeSkillName(id)}/${SKILL_FILE_NAME}`, body);
    for (const ref of references) validatePlaceholders(`${recipeSkillName(id)}/${ref.path}`, ref.content);
    return buildDefinition({
      id,
      source,
      name,
      description,
      body,
      version,
      phases,
      initialPhase,
      viewerKind,
      skillMd,
      references,
      ...(sidecar.recipeData !== undefined ? { recipeData: sidecar.recipeData } : {}),
      defaultMaxCostTier,
    });
  };

  const readTier = (tierDir: string, source: 'user' | 'workspace'): Map<string, CustomRecipeDefinition> => {
    assertNoSymlinkedAncestors(tierDir);
    const map = new Map<string, CustomRecipeDefinition>();
    const dirStat = fs.lstatSync?.(tierDir);
    if (dirStat === null || dirStat === undefined || dirStat.isSymbolicLink || !dirStat.isDirectory) {
      return map;
    }
    const names = [...(fs.readdirSync?.(tierDir) ?? [])].sort().slice(0, RECIPE_MAX_PER_TIER);
    for (const name of names) {
      if (!RECIPE_ID_PATTERN.test(name) || RECIPE_RESERVED_IDS.includes(name as never)) continue;
      try {
        const def = readDiskRecipe(tierDir, name, source);
        if (def !== undefined) map.set(name, def);
      } catch {
        // Invalid/unsafe custom recipes fail closed and are omitted.
      }
    }
    return map;
  };

  const builtinDefinition = (id: string): CustomRecipeDefinition | undefined => {
    const spec = RECIPE_GUIDANCE[id];
    if (spec === undefined) return undefined;
    let skillMd = '';
    let references: CoordinationRecipeReference[] = [];
    const dir = `${DEFAULT_SKILL_ASSETS_ROOT}/${recipeSkillName(id)}`;
    try {
      skillMd = readSafe(`${dir}/${SKILL_FILE_NAME}`, RECIPE_MAX_SKILL_BYTES);
      try {
        references = readReferences(dir).filter((ref) => fs.existsSync(`${dir}/${ref.path}`));
      } catch {
        references = [];
      }
    } catch {
      skillMd = formatSkillMd({
        id,
        name: id,
        description: `Built-in ${id} coordination recipe.`,
        version: spec.version,
        body: '',
      });
    }
    const body = stripFrontmatter(skillMd).trim();
    return buildDefinition({
      id,
      source: 'builtin',
      name: id,
      description: parseSkillFrontmatter(skillMd)?.description ?? `Built-in ${id} coordination recipe.`,
      body,
      version: spec.version,
      phases: spec.phases,
      initialPhase: spec.initialPhase,
      viewerKind: spec.viewerKind ?? 'default',
      skillMd,
      references,
    });
  };

  const providerDefinition = (entry: RecipeProviderEntry): CustomRecipeDefinition | undefined => {
    const id = entry.id.trim();
    if (!RECIPE_ID_PATTERN.test(id) || RECIPE_RESERVED_IDS.includes(id as never)) return undefined;
    try {
      const { name, description } = validateNameAndDescription(id, entry.name, entry.description);
      const { phases, initialPhase } = validatePhases(entry.phases, entry.initialPhase);
      const version = validateVersion(entry.version, '1');
      const viewerKind = validateViewerKind(entry.viewerKind);
      const defaultMaxCostTier = validateCostTier('plugin', entry.defaultMaxCostTier);
      const references = validateReferences(entry.references);
      validatePlaceholders(`${recipeSkillName(id)}/${SKILL_FILE_NAME}`, entry.body);
      for (const ref of references) validatePlaceholders(`${recipeSkillName(id)}/${ref.path}`, ref.content);
      const skillMd = formatSkillMd({ id, name, description, version, body: entry.body });
      if (Buffer.byteLength(skillMd, 'utf8') > RECIPE_MAX_SKILL_BYTES) return undefined;
      return buildDefinition({
        id,
        source: 'plugin',
        name,
        description,
        body: entry.body,
        version,
        phases,
        initialPhase,
        viewerKind,
        skillMd,
        references,
        ...(entry.recipeData !== undefined ? { recipeData: entry.recipeData } : {}),
        defaultMaxCostTier,
      });
    } catch {
      return undefined;
    }
  };

  const collectPluginDefs = (): Map<string, CustomRecipeDefinition> => {
    const map = new Map<string, CustomRecipeDefinition>();
    for (const provider of [...providers.values()].sort((a, b) => a.id.localeCompare(b.id))) {
      for (const entry of provider.list()) {
        if (map.has(entry.id)) continue;
        const def = providerDefinition(entry);
        if (def !== undefined) map.set(def.id, def);
      }
    }
    return map;
  };

  const allDefinitions = (cwd: string | undefined): Map<string, CustomRecipeDefinition> => {
    const map = new Map<string, CustomRecipeDefinition>();
    for (const id of RECIPE_GUIDANCE_IDS) {
      const def = builtinDefinition(id);
      if (def !== undefined) map.set(id, def);
    }
    for (const [id, def] of collectPluginDefs()) {
      if (map.has(id)) continue;
      map.set(id, def);
    }
    for (const [id, def] of readTier(userTierDir(), 'user')) {
      if (map.has(id) && map.get(id)?.source === 'builtin') continue;
      map.set(id, def);
    }
    for (const [id, def] of readTier(workspaceTierDir(cwd), 'workspace')) {
      if (map.has(id)) continue;
      map.set(id, def);
    }
    return map;
  };

  const get = (id: string, cwd?: string): CustomRecipeDefinition | undefined => {
    if (!RECIPE_ID_PATTERN.test(id)) return undefined;
    const builtin = builtinDefinition(id);
    if (builtin !== undefined) return builtin;
    const plugin = collectPluginDefs().get(id);
    try {
      const userDef = readDiskRecipe(userTierDir(), id, 'user');
      if (userDef !== undefined) return userDef;
    } catch {
      // fall through to plugin/workspace resolution
    }
    if (plugin !== undefined) return plugin;
    try {
      return readDiskRecipe(workspaceTierDir(cwd), id, 'workspace');
    } catch {
      return undefined;
    }
  };

  const upsert = (
    idRaw: string,
    spec: RecipeUpsertSpec,
    scope: RecipeScope,
    cwd?: string,
  ): CustomRecipeDefinition => {
    const id = idRaw.trim();
    if (!RECIPE_ID_PATTERN.test(id)) {
      throw new CoordError('INVALID_STATE', `invalid recipe id '${idRaw}'`);
    }
    if (RECIPE_RESERVED_IDS.includes(id as never)) {
      throw new CoordError('INVALID_STATE', `built-in recipe id '${id}' is reserved; clone to a new slug`);
    }
    const { name, description } = validateNameAndDescription(id, spec.name, spec.description);
    if (typeof spec.body !== 'string' || spec.body.trim() === '') {
      throw new CoordError('INVALID_STATE', 'recipe body is required');
    }
    const { phases, initialPhase } = validatePhases(spec.phases, spec.initialPhase);
    const version = validateVersion(spec.version, '1');
    const viewerKind = validateViewerKind(spec.viewerKind);
    const defaultMaxCostTier = validateCostTier(scope, spec.defaultMaxCostTier);
    const references = validateReferences(spec.references);
    validatePlaceholders(`${recipeSkillName(id)}/${SKILL_FILE_NAME}`, spec.body);
    for (const ref of references) validatePlaceholders(`${recipeSkillName(id)}/${ref.path}`, ref.content);
    const skillMd = formatSkillMd({ id, name, description, version, body: spec.body });
    if (Buffer.byteLength(skillMd, 'utf8') > RECIPE_MAX_SKILL_BYTES) {
      throw new CoordError('INVALID_STATE', `SKILL.md exceeds ${RECIPE_MAX_SKILL_BYTES} bytes`);
    }
    const sidecar = JSON.stringify({
      kind: 'dirijen.recipe',
      schemaVersion: 1,
      data: {
        phases,
        initialPhase,
        version,
        viewerKind,
        defaultMaxCostTier,
        ...(spec.recipeData !== undefined ? { recipeData: spec.recipeData } : {}),
      },
    });
    if (Buffer.byteLength(sidecar, 'utf8') > RECIPE_MAX_SIDECAR_BYTES) {
      throw new CoordError('INVALID_STATE', `recipe.json exceeds ${RECIPE_MAX_SIDECAR_BYTES} bytes`);
    }

    const tierDir = scope === 'user' ? userTierDir() : workspaceTierDir(cwd);
    if (scope === 'workspace') {
      if (RECIPE_GUIDANCE[id] !== undefined || collectPluginDefs().has(id)) {
        throw new CoordError('INVALID_STATE', `workspace recipe '${id}' cannot shadow a trusted recipe`);
      }
      const existingUser = readTier(userTierDir(), 'user').has(id);
      if (existingUser) {
        throw new CoordError('INVALID_STATE', `workspace recipe '${id}' cannot shadow a user recipe`);
      }
    }
    assertNoSymlinkedAncestors(tierDir);
    const dir = `${tierDir}/${id}`;
    const dirStat = fs.lstatSync?.(dir);
    if (dirStat?.isSymbolicLink === true) {
      throw new CoordError('INVALID_STATE', `recipe directory '${id}' must not be a symlink`);
    }
    const existingTier = readTier(tierDir, scope);
    if (!existingTier.has(id) && existingTier.size >= RECIPE_MAX_PER_TIER) {
      throw new CoordError('CAP_EXCEEDED', `${scope} recipe tier reached ${RECIPE_MAX_PER_TIER} recipes`);
    }
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (references.length > 0) fs.mkdirSync(`${dir}/references`, { recursive: true, mode: 0o700 });
    writeAtomic(`${dir}/${SKILL_FILE_NAME}`, skillMd);
    writeAtomic(`${dir}/${SIDECAR_FILE_NAME}`, sidecar);
    for (const ref of references) {
      const target = `${dir}/${ref.path}`;
      const stat = fs.lstatSync?.(target);
      if (stat?.isSymbolicLink === true) {
        throw new CoordError('INVALID_STATE', `recipe reference '${ref.path}' must not be a symlink`);
      }
      writeAtomic(target, ref.content);
    }
    // Prune stale references not present in the new definition.
    const refDir = `${dir}/references`;
    for (const existingName of fs.readdirSync?.(refDir) ?? []) {
      const relPath = `references/${existingName}`;
      if (!references.some((ref) => ref.path === relPath)) {
        fs.unlinkSync(`${refDir}/${existingName}`);
      }
    }
    const definition = buildDefinition({
      id,
      source: scope,
      name,
      description,
      body: spec.body,
      version,
      phases,
      initialPhase,
      viewerKind,
      skillMd,
      references,
      ...(spec.recipeData !== undefined ? { recipeData: spec.recipeData } : {}),
      defaultMaxCostTier,
    });
    return definition;
  };

  const remove = (idRaw: string, scope: RecipeScope, cwd?: string): boolean => {
    const id = idRaw.trim();
    if (!RECIPE_ID_PATTERN.test(id)) {
      throw new CoordError('INVALID_STATE', `invalid recipe id '${idRaw}'`);
    }
    if (RECIPE_RESERVED_IDS.includes(id as never) || RECIPE_GUIDANCE[id] !== undefined) {
      throw new CoordError('INVALID_STATE', `built-in recipe id '${id}' cannot be removed`);
    }
    const tierDir = scope === 'user' ? userTierDir() : workspaceTierDir(cwd);
    assertNoSymlinkedAncestors(tierDir);
    const dir = `${tierDir}/${id}`;
    const stat = fs.lstatSync?.(dir);
    if (stat === null || stat === undefined) return false;
    if (stat.isSymbolicLink) {
      throw new CoordError('INVALID_STATE', `recipe directory '${id}' must not be a symlink`);
    }
    removeDir(dir);
    return true;
  };

  const guidanceFor = (id: string, cwd?: string): RecipeGuidanceSpec | undefined => {
    const builtin = BUILTIN_RECIPE_LOOKUP.get(id);
    if (builtin !== undefined) return builtin;
    const def = get(id, cwd);
    if (def === undefined) return undefined;
    return {
      id: def.id,
      version: def.version,
      skillName: def.skillName,
      skillUri: recipeSkillUri(def.id),
      initialPhase: def.initialPhase,
      phases: def.phases,
      skillDigest: def.skillDigest,
      source: def.source,
      viewerKind: def.viewerKind,
      ...(def.defaultMaxCostTier !== undefined ? { defaultMaxCostTier: def.defaultMaxCostTier } : {}),
    };
  };

  const list = (cwd?: string, opts: { readonly includeWorkspace?: boolean } = {}): RecipeSummary[] => {
    const includeWorkspace = opts.includeWorkspace !== false;
    const map = allDefinitions(cwd);
    const sourceRank: Record<RecipeSource, number> = {
      builtin: 0,
      plugin: 1,
      user: 2,
      workspace: 3,
    };
    const defs = [...map.values()].filter((def) => includeWorkspace || def.source !== 'workspace');
    defs.sort((a, b) => sourceRank[a.source] - sourceRank[b.source] || a.id.localeCompare(b.id));
    return defs.map(toSummary);
  };

  const asSkillAssetLoader = (fallbackCwd?: string): SkillAssetLoader => ({
    async loadAll(context) {
      const cwd = context?.cwd ?? fallbackCwd;
      const assets: SkillAsset[] = [];
      for (const summary of list(cwd)) {
        if (summary.source === 'builtin') continue;
        const def = get(summary.id, cwd);
        if (def === undefined) continue;
        try {
          assets.push(recipeAssetOf(def));
        } catch {
          // Invalid recipe assets are skipped.
        }
      }
      return assets;
    },
    async load(name, context) {
      const prefix = 'dirijen-recipe-';
      if (!name.startsWith(prefix)) return undefined;
      const id = name.slice(prefix.length);
      if (!RECIPE_ID_PATTERN.test(id)) return undefined;
      const def = get(id, context?.cwd ?? fallbackCwd);
      if (def === undefined || def.source === 'builtin') return undefined;
      try {
        return recipeAssetOf(def);
      } catch {
        return undefined;
      }
    },
  });

  return {
    list,
    get,
    upsert,
    remove,
    registerProvider(provider) {
      const id = provider.id.trim();
      if (id === '') throw new CoordError('INVALID_STATE', 'recipe provider id is required');
      if (providers.has(id)) {
        throw new CoordError('INVALID_STATE', `recipe provider '${id}' is already registered`);
      }
      providers.set(id, provider);
      return () => {
        if (providers.get(id) === provider) providers.delete(id);
      };
    },
    guidanceFor,
    asGuidanceLookup: (cwd?: string) => ({
      get: (id: string) => guidanceFor(id, cwd),
      ids: () => list(cwd).map((entry) => entry.id),
    }),
    asSkillAssetLoader,
  };
}
