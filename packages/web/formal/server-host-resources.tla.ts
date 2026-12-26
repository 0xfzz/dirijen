/**
 * MODELED — mirrors repo-layout-independent host resource resolution in
 * `packages/web/src/server/plugins/host-resources.ts` (`resolveHostResources`
 * root/manifest/package-relative selection, conventional `skills/` only — the
 * `.agents/skills/` fallback is removed), plus its consumers:
 * `plugins/discovery.ts` (`defaultPluginSources` tags bundled plugins as the
 * trusted `builtin` tier and keeps workspace/user tiers separate),
 * `harnesses/discovery.ts` (builtin adapter roots filtered to packages with
 * adapter manifests), and `builtin-tools.ts` (host-shipped contribution
 * catalog is empty; registered contributions receive the resolved skillsDir).
 * `host-resources.ts` imports `node:url.fileURLToPath`/`@dirijen/platform/fs`,
 * so TLA-ts cannot load it directly; the selection rules are replicated over
 * bounded layout fixtures.
 *
 * State: `layout`, `bootMode`, `skillsAvailability`, `resourcesRoot`,
 * `pluginsDir`, `skillsDir`, `adaptersDir`, `bootedPlugins`,
 * `discoveredHarnesses`, `catalogCheck`, `skillOutcome`.
 * Bounds: 6 layouts (`workspace|agents_only|packaged|manifest|injected|missing`),
 * 2 boot modes, 2 skills availability values; fixed synthetic roots; <=2
 * plugins and 1 harness fixture.
 * Properties: layout roots match the deterministic policy table (workspace
 * anchor with `skills/`, `.agents/skills`-only root yields no skills dir,
 * packaged conventions, manifest-relative paths, explicit injected roots,
 * missing); safe-mode boot keeps only the bundled builtin plugin while normal
 * mode also boots the workspace plugin whose manifest claims builtin (source
 * tier wins); harness discovery only includes packages with adapter manifests
 * (helpers/examples excluded); host-shipped builtin tool catalog is always
 * empty regardless of resolved skills directory; the resolved skills dir is
 * only reported available when present, while missing/legacy-only layouts
 * report none; missing layout yields no plugins/harnesses/skills dirs.
 * Exclusions: real filesystem stat/readdir/JSON parse, environment variable
 * parsing, actual plugin/harness module execution, worktree filtering
 * (`server-git.tla.ts`), source precedence dedupe (`plugin-discovery.tla.ts`).
 */

type Layout = 'workspace' | 'agents_only' | 'packaged' | 'manifest' | 'injected' | 'missing';
type BootMode = 'normal' | 'safe';
type SkillsAvailability = 'present' | 'missing';
type SkillOutcome = 'none' | 'available' | 'missing';

interface RootModel {
  readonly root: string;
  readonly plugins: string;
  readonly skills: string;
  readonly adapters: string;
}

const ROOTS: Readonly<Record<Layout, RootModel>> = {
  workspace: {
    root: '/workspace',
    plugins: '/workspace/plugins',
    skills: '/workspace/skills',
    adapters: '/workspace/packages',
  },
  agents_only: {
    root: '/agents-only',
    plugins: 'none',
    skills: 'none',
    adapters: 'none',
  },
  packaged: {
    root: '/packaged',
    plugins: '/packaged/plugins',
    skills: '/packaged/skills',
    adapters: '/packaged/adapters',
  },
  manifest: {
    root: '/manifest-host',
    plugins: '/manifest-host/dist/plugins',
    skills: '/manifest-host/dist/skills',
    adapters: '/manifest-host/dist/adapters',
  },
  injected: {
    root: 'none',
    plugins: '/injected/plugins',
    skills: '/injected/skills',
    adapters: '/injected/adapters',
  },
  missing: {
    root: 'none',
    plugins: 'none',
    skills: 'none',
    adapters: 'none',
  },
};

let layout: Layout = 'packaged';
let bootMode: BootMode = 'normal';
let skillsAvailability: SkillsAvailability = 'present';
let resourcesRoot: string = '/packaged';
let pluginsDir: string = '/packaged/plugins';
let skillsDir: string = '/packaged/skills';
let adaptersDir: string = '/packaged/adapters';
let bootedPlugins: string[] = ['bundled', 'workspace-pretender'];
let discoveredHarnesses: string[] = ['manifest-adapter'];
let catalogCheck: 'none' | 'empty' = 'none';
let catalogEntries: string[] = [];
let skillOutcome: SkillOutcome = 'none';

const bootListFor = (plugins: string, mode: BootMode): string[] => {
  if (plugins === 'none') return [];
  return mode === 'safe' ? ['bundled'] : ['bundled', 'workspace-pretender'];
};

const harnessListFor = (adapters: string): string[] => (adapters === 'none' ? [] : ['manifest-adapter']);

const skillOutcomeFor = (skills: string, availability: SkillsAvailability): SkillOutcome => {
  if (skills === 'none') return 'none';
  return availability === 'missing' ? 'missing' : 'available';
};

export const selectLayout = (next: Layout) => {
  const roots = ROOTS[next];
  layout = next;
  resourcesRoot = roots.root;
  pluginsDir = roots.plugins;
  skillsDir = roots.skills;
  adaptersDir = roots.adapters;
  bootedPlugins = bootListFor(roots.plugins, bootMode);
  discoveredHarnesses = harnessListFor(roots.adapters);
  catalogCheck = 'none';
  catalogEntries = [];
  skillOutcome = 'none';
};

export const bootPlugins = (mode: BootMode) => {
  bootMode = mode;
  bootedPlugins = bootListFor(pluginsDir, mode);
};

export const discoverBuiltinHarnesses = () => {
  discoveredHarnesses = harnessListFor(adaptersDir);
};

export const loadBuiltinCatalog = (availability: SkillsAvailability) => {
  skillsAvailability = availability;
  skillOutcome = skillOutcomeFor(skillsDir, availability);
  // Host-shipped contributions were removed (skills/MCP are injected per session).
  catalogCheck = 'empty';
  catalogEntries = [];
};

export const layoutRootsMatchPolicy = () => {
  const roots = ROOTS[layout];
  return (
    resourcesRoot === roots.root &&
    pluginsDir === roots.plugins &&
    skillsDir === roots.skills &&
    adaptersDir === roots.adapters
  );
};

export const bootedPluginsMatchLayoutAndMode = () => {
  const expected = bootListFor(pluginsDir, bootMode);
  if (bootedPlugins.length !== expected.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    if (bootedPlugins[i] !== expected[i]) return false;
  }
  return true;
};

export const safeModeBootListIsBundledOnly = () => {
  if (bootMode !== 'safe' || pluginsDir === 'none') return true;
  return bootedPlugins.length === 1 && bootedPlugins[0] === 'bundled';
};

export const normalModeBootListIncludesWorkspaceClaim = () => {
  if (bootMode !== 'normal' || pluginsDir === 'none') return true;
  return bootedPlugins.includes('bundled') && bootedPlugins.includes('workspace-pretender');
};

export const discoveredHarnessesMatchAdapterRoots = () => {
  const expected = harnessListFor(adaptersDir);
  if (discoveredHarnesses.length !== expected.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    if (discoveredHarnesses[i] !== expected[i]) return false;
  }
  return true;
};

export const harnessDiscoverySkipsHelperAndExamplePackages = () => {
  return !discoveredHarnesses.includes('helper-library') && !discoveredHarnesses.includes('example-adapter');
};

export const legacyAgentsFallbackIgnored = () => {
  if (layout !== 'agents_only' && layout !== 'workspace') return true;
  if (layout === 'agents_only') return skillsDir === 'none';
  return !skillsDir.includes('/.agents/');
};

export const builtinCatalogIsAlwaysEmpty = () => {
  return catalogEntries.length === 0;
};

export const builtinCatalogResolution = () => {
  if (catalogCheck === 'none') return catalogEntries.length === 0 && skillOutcome === 'none';
  return catalogCheck === 'empty' && skillOutcome === skillOutcomeFor(skillsDir, skillsAvailability);
};

export const skillOutcomeMatchesResolvedRoot = () => {
  if (catalogCheck === 'none') return skillOutcome === 'none';
  return skillOutcome === skillOutcomeFor(skillsDir, skillsAvailability);
};

export const missingLayoutHasNoResources = () => {
  if (layout !== 'missing') return true;
  return (
    pluginsDir === 'none' &&
    skillsDir === 'none' &&
    adaptersDir === 'none' &&
    bootedPlugins.length === 0 &&
    discoveredHarnesses.length === 0
  );
};
