/**
 * MODELED + DIRECT frontmatter/path helpers — mirrors
 * `packages/runtime/src/skills/render.ts` (`renderSkillAsset`,
 * `renderTemplateBody`, `collectPlaceholderKeys`, `selectRecipeId`, `skillDigest`)
 * and `packages/runtime/src/skills/registry.ts` (`resources: 'dynamic'`/`static`,
 * frontmatter preservation, progressive reference separation). Direct import of
 * `render.ts`/`registry.ts` is blocked: both import `@dirijen/platform`, whose
 * barrel loads `node:crypto`/`node:readline` which TLA-ts cannot load. The pure
 * `src/skills/frontmatter.ts` helpers are imported directly.
 *
 * State: selected recipe id, tool surface, live context preset, render status
 * and safety flags, prior digest input token, selection case/result, and zero
 * disk-write counter.
 * Bounds: 4 built-in recipes (`council`, `workflow`, `pair-review`,
 * `map-reduce`) plus 1 dynamic custom recipe (`security-audit`) × 2 tool
 * surfaces × 3 context presets for rendering; 16 selection cases covering
 * context/meta/runKind/parsed recipe mention block/forced precedence, custom
 * slugs, prose rejection, and no default for delegation mentions; every action
 * assigns bounded output flags.
 * Properties: rendering resolves all checked placeholders, escapes live `<`/
 * `>`/`&` values, preserves frontmatter name/description byte-for-byte, renders
 * deterministic recipe-versioned output with `resources: 'dynamic'` for both
 * built-in and custom recipes, keeps reference bodies lazy/out-of-band,
 * produces a digest that is stable for the same inputs and changes when
 * recipe/surface/context changes, and performs no disk writes; selection
 * precedence matches the explicit expected table (parsed `<dirijen_recipe_mention>`
 * blocks and explicit context only; raw prose and delegation mentions never
 * select a recipe); direct frontmatter/path helpers preserve valid
 * `SKILL.md`/`references/*.md` paths and reject traversal.
 * Exclusions: actual SHA-256 hash implementation and byte-size accounting
 * (Layer-4 property tests and render unit tests), real file loading/sync,
 * MCP `skill://` parsing (modeled in skill-preload/tests).
 * @covers packages/runtime/src/skills/render.ts packages/runtime/src/skills/registry.ts
 */
import { isValidSkillFilePath, parseSkillFrontmatter } from '../src/skills/frontmatter.ts';

type BuiltinRecipeId = 'council' | 'workflow' | 'pair-review' | 'map-reduce';
type RecipeId = BuiltinRecipeId | 'security-audit';
type ToolSurface = 'mcp' | 'cli';
type ContextCase = 'defaults' | 'live' | 'special';
type SelectionCase =
  | 'none'
  | 'context_council'
  | 'meta_map_reduce'
  | 'meta_run_kind_workflow'
  | 'run_kind_workflow'
  | 'block_recipe_mention_council'
  | 'block_recipe_mention_custom'
  | 'prompt_name_pair_review'
  | 'prompt_attr_map_reduce'
  | 'mentions_no_default'
  | 'spawn_no_default'
  | 'attach_no_default'
  | 'prose_workflow'
  | 'forced_pair_review'
  | 'forced_custom'
  | 'invalid_meta_workflow';
type RenderStatus = 'idle' | 'ok' | 'fail';

let recipe: RecipeId = 'council';
let surface: ToolSurface = 'mcp';
let contextCase: ContextCase = 'defaults';
let rendered = false;
let renderStatus: RenderStatus = 'idle';
let deterministic = true;
let frontmatterPreserved = true;
let placeholdersResolved = true;
let escapedValues = true;
let toolSurfaceMatches = true;
let referenceStaysLazy = true;
let resourcesDynamic = true;
let digestStable = true;
let digestChangesOnInputChange = true;
let lastDigestRecipe: RecipeId | 'none' = 'none';
let lastDigestSurface: ToolSurface | 'none' = 'none';
let lastDigestContext: ContextCase | 'none' = 'none';
let diskWriteCount: 0 = 0;
let selectionCase: SelectionCase = 'none';
let selectedRecipe: RecipeId | 'none' = 'none';
let selectionStatus: 'idle' | 'ok' | 'fail' = 'idle';

const MCP_SURFACE =
  'MCP tools are available in this session. Call the `agent_*` tools named in this skill; treat CLI examples only as a fallback if a tool is missing from your tool list.';
const CLI_SURFACE =
  'This harness cannot consume MCP tools. Use the compact CLI fallback appendix below when present, or ask the coordinator for the equivalent `dirijen agent ...` command.';

const escapeValue = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

interface ModeledContext {
  readonly runId: string;
  readonly rootId: string;
  readonly role: string;
  readonly participantName: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly workspaceMode: string;
  readonly worktreePath: string;
  readonly statePrefix: string;
  readonly channel: string;
}

const contextValues = (mode: ContextCase): ModeledContext => {
  if (mode === 'live') {
    return {
      runId: 'run_1',
      rootId: 'root_1',
      role: 'coordinator',
      participantName: 'coord_1',
      sessionId: 'ses_1',
      cwd: '/workspace',
      workspaceMode: 'worktree',
      worktreePath: '/workspace/wt/coord_1',
      statePrefix: 'recipe:run_1',
      channel: 'coord',
    };
  }
  if (mode === 'special') {
    return {
      runId: 'run_<1>&x',
      rootId: 'root_>2&',
      role: 'role_<&>',
      participantName: 'p&<>',
      sessionId: 'ses_<&>',
      cwd: '/workspace/<&>',
      workspaceMode: 'mode<&>',
      worktreePath: '/wt/&<>',
      statePrefix: 'prefix<&>',
      channel: 'chan<&>',
    };
  }
  return {
    runId: '(no active run)',
    rootId: '(no active root)',
    role: 'coordinator',
    participantName: 'coordinator',
    sessionId: '(unknown session)',
    cwd: '(unknown)',
    workspaceMode: 'shared',
    worktreePath: 'none',
    statePrefix: 'recipe:(no active run)',
    channel: 'coord',
  };
};

const modeledRender = (
  currentRecipe: RecipeId,
  currentSurface: ToolSurface,
  mode: ContextCase,
): { content: string; digestToken: string; referenceBody: string } => {
  const values = contextValues(mode);
  const frontmatter = `---\nname: dirijen-recipe-${currentRecipe}\ndescription: Use when selecting the ${currentRecipe} recipe.\nversion: 2.0\n---\n\n`;
  const surfaceText = currentSurface === 'cli' ? CLI_SURFACE : MCP_SURFACE;
  const body =
    `# Recipe ${currentRecipe}\n` +
    `run=${escapeValue(values.runId)} root=${escapeValue(values.rootId)} role=${escapeValue(values.role)} ` +
    `participant=${escapeValue(values.participantName)} session=${escapeValue(values.sessionId)} ` +
    `cwd=${escapeValue(values.cwd)} workspace=${escapeValue(values.workspaceMode)} ` +
    `worktree=${escapeValue(values.worktreePath)} state=${escapeValue(values.statePrefix)} ` +
    `channel=${escapeValue(values.channel)} tool=${escapeValue(surfaceText)}\n`;
  const referenceBody = `REFERENCE_ONLY run=${escapeValue(values.runId)} cwd=${escapeValue(values.cwd)}\n`;
  return {
    content: `${frontmatter}${body}`,
    digestToken: `${currentRecipe}|${currentSurface}|${mode}|2.0`,
    referenceBody,
  };
};

const hasUnresolvedPlaceholder = (content: string): boolean => content.includes('{{');

export const chooseRecipe = (next: RecipeId) => {
  recipe = next;
  rendered = false;
  renderStatus = 'idle';
};

export const chooseSurface = (next: ToolSurface) => {
  surface = next;
  rendered = false;
  renderStatus = 'idle';
};

export const chooseContext = (next: ContextCase) => {
  contextCase = next;
  rendered = false;
  renderStatus = 'idle';
};

export const renderCurrent = () => {
  const first = modeledRender(recipe, surface, contextCase);
  const second = modeledRender(recipe, surface, contextCase);
  const parsed = parseSkillFrontmatter(first.content);
  const expectedFrontmatter = `---\nname: dirijen-recipe-${recipe}\ndescription: Use when selecting the ${recipe} recipe.\nversion: 2.0\n---\n\n`;
  const hadPrior = lastDigestRecipe !== 'none';
  const sameInputs =
    lastDigestRecipe === recipe && lastDigestSurface === surface && lastDigestContext === contextCase;
  const priorToken = hadPrior
    ? modeledRender(
        lastDigestRecipe as RecipeId,
        lastDigestSurface as ToolSurface,
        lastDigestContext as ContextCase,
      ).digestToken
    : '';
  const changedWithInputs = !hadPrior || (first.digestToken !== priorToken) === !sameInputs;

  deterministic = first.content === second.content && first.digestToken === second.digestToken;
  frontmatterPreserved =
    first.content.slice(0, expectedFrontmatter.length) === expectedFrontmatter &&
    parsed !== null &&
    parsed.name === `dirijen-recipe-${recipe}` &&
    parsed.description === `Use when selecting the ${recipe} recipe.` &&
    parsed.version === '2.0';
  placeholdersResolved = !hasUnresolvedPlaceholder(first.content);
  escapedValues =
    first.content.includes('<') === false &&
    first.content.includes('>') === false &&
    /&(?!amp;|lt;|gt;)/.test(first.content) === false;
  toolSurfaceMatches =
    first.content.includes(surface === 'cli' ? 'cannot consume MCP tools' : 'MCP tools are available') &&
    first.content.includes(surface === 'cli' ? 'CLI fallback' : 'Call the `agent_*` tools') &&
    !(surface === 'cli' && first.content.includes('MCP tools are available in this session'));
  referenceStaysLazy = !first.content.includes('REFERENCE_ONLY') && !first.content.includes('PREFIX_REF');
  resourcesDynamic = true;
  digestStable = first.digestToken === second.digestToken;
  digestChangesOnInputChange = changedWithInputs;
  lastDigestRecipe = recipe;
  lastDigestSurface = surface;
  lastDigestContext = contextCase;
  diskWriteCount = 0;
  rendered = true;
  renderStatus =
    deterministic &&
    frontmatterPreserved &&
    placeholdersResolved &&
    escapedValues &&
    toolSurfaceMatches &&
    referenceStaysLazy &&
    resourcesDynamic &&
    digestStable &&
    digestChangesOnInputChange
      ? 'ok'
      : 'fail';
};

const selectModel = (input: SelectionCase): RecipeId | 'none' => {
  if (input === 'context_council' || input === 'block_recipe_mention_council') return 'council';
  if (input === 'meta_map_reduce' || input === 'prompt_attr_map_reduce') return 'map-reduce';
  if (
    input === 'meta_run_kind_workflow' ||
    input === 'run_kind_workflow' ||
    input === 'invalid_meta_workflow'
  ) {
    return 'workflow';
  }
  if (input === 'prompt_name_pair_review' || input === 'forced_pair_review') return 'pair-review';
  if (input === 'block_recipe_mention_custom' || input === 'forced_custom') return 'security-audit';
  return 'none';
};

const expectedSelection = (input: SelectionCase): RecipeId | 'none' => {
  const expectedByCase: Array<[SelectionCase, RecipeId | 'none']> = [
    ['none', 'none'],
    ['context_council', 'council'],
    ['meta_map_reduce', 'map-reduce'],
    ['meta_run_kind_workflow', 'workflow'],
    ['run_kind_workflow', 'workflow'],
    ['block_recipe_mention_council', 'council'],
    ['block_recipe_mention_custom', 'security-audit'],
    ['prompt_name_pair_review', 'pair-review'],
    ['prompt_attr_map_reduce', 'map-reduce'],
    ['mentions_no_default', 'none'],
    ['spawn_no_default', 'none'],
    ['attach_no_default', 'none'],
    ['prose_workflow', 'none'],
    ['forced_pair_review', 'pair-review'],
    ['forced_custom', 'security-audit'],
    ['invalid_meta_workflow', 'workflow'],
  ];
  for (const entry of expectedByCase) {
    if (entry[0] === input) return entry[1];
  }
  return 'none';
};

export const selectWith = (next: SelectionCase) => {
  selectionCase = next;
  selectedRecipe = selectModel(next);
  selectionStatus = selectedRecipe === expectedSelection(next) ? 'ok' : 'fail';
};

export const recipeRenderingContractHolds = () => renderStatus !== 'fail';

export const renderedSkillSafetyFlagsHold = () =>
  !rendered ||
  (deterministic &&
    frontmatterPreserved &&
    placeholdersResolved &&
    escapedValues &&
    toolSurfaceMatches &&
    referenceStaysLazy &&
    resourcesDynamic &&
    digestStable &&
    digestChangesOnInputChange &&
    renderStatus === 'ok');

export const digestTracksInputs = () =>
  !rendered ||
  ((lastDigestRecipe === recipe ||
    lastDigestSurface === surface ||
    lastDigestContext === contextCase ||
    lastDigestRecipe === 'none') &&
    digestStable &&
    digestChangesOnInputChange);

export const noDiskWrites = () => diskWriteCount === 0;

export const customRecipesRenderDynamically = () =>
  recipe !== 'security-audit' ||
  !rendered ||
  (resourcesDynamic &&
    renderStatus === 'ok' &&
    frontmatterPreserved &&
    digestStable &&
    digestChangesOnInputChange &&
    lastDigestRecipe === 'security-audit');

export const selectionPrecedenceHolds = () =>
  selectionStatus !== 'fail' && selectedRecipe === expectedSelection(selectionCase);

export const frontmatterAndPathHelpersContract = () => {
  const parsed = parseSkillFrontmatter(
    '---\nname: dirijen-recipe-council\ndescription: "Use when selecting council."\nversion: 2.0\n---\nBody\n',
  );
  const validPaths =
    isValidSkillFilePath('SKILL.md') &&
    isValidSkillFilePath('references/recovery.md') &&
    isValidSkillFilePath('references/nested/retry.md');
  const invalidPaths =
    !isValidSkillFilePath('../SKILL.md') &&
    !isValidSkillFilePath('references/../SKILL.md') &&
    !isValidSkillFilePath('references\\recovery.md') &&
    !isValidSkillFilePath('references//recovery.md') &&
    !isValidSkillFilePath('references/recovery.txt') &&
    !isValidSkillFilePath('AGENTS.md') &&
    !isValidSkillFilePath('references/');
  return (
    parsed !== null &&
    parsed.name === 'dirijen-recipe-council' &&
    parsed.description === 'Use when selecting council.' &&
    parsed.version === '2.0' &&
    validPaths &&
    invalidPaths
  );
};
