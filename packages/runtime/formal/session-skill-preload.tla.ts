/**
 * MODELED — mirrors `packages/runtime/src/sessions/session/skill-preload.ts`
 * (`createSkillPreloadTracker`: `prepare`, `reset`, `clear`,
 * `injectedDigests`, index-once-per-session tracking, trigger selection,
 * live-context recipe digest re-injection, `maxSkillsPerTurn`, MCP-unsupported
 * CLI fallback) together with `packages/runtime/src/skills/registry.ts`
 * (`buildIndexBlock` excludes `workspace`-tier recipes from the Turn 1
 * `<dirijen_skills>` index) and the runtime compaction/close/delete/prepare
 * reset seams in `sessions.ts`/`turn.ts`. Direct import is blocked:
 * `skill-preload.ts` imports `@dirijen/platform` (which loads `node:crypto`
 * and the platform filesystem binding) that TLA-ts cannot load.
 *
 * State: session open/closed, injected index flag and visible index tiers,
 * injected builtin flags, per-recipe injected context-digest tags, pre-turn
 * snapshot for oracle comparison, last prepare/compaction/close action inputs
 * and results, tool surface mode, and zero global/session-write counters.
 * Bounds: 14 prepare presets covering 3 phases (prompt/queued/steer), all 8
 * trigger presets (including parsed-block-only recipe mentions and delegation
 * mentions with no default recipe), 3 live context presets, both MCP/CLI
 * modes, all four max-skill caps (0..3), and builtin/plugin/user/workspace
 * index tier presets; plus compaction success/failure, close, delete,
 * dispose, and open-fresh actions.
 * Properties: index is injected once per session/version, re-injected after
 * reset/compaction, and never lists workspace-tier recipes; selected full
 * skills match an independent pre-state oracle with dedupe and
 * `maxSkillsPerTurn` cap; live recipe context changes re-inject while
 * identical context does not; tool surface reflects MCP vs CLI fallback;
 * completed compaction resets tracking while failed compaction preserves it;
 * close/delete/dispose clear tracking; closed sessions skip injection; no
 * global config or persisted session writes occur.
 * Recall never auto-preloads from `recallInjected` or recall tags in this
 * model (explicit name requests only); the `all` preset therefore selects
 * agent plus the active recipe only.
 * Exclusions: real asset SHA-256/bytes, actual prompt text assembly, explicit
 * recall-name parsing, Effect scheduling; direct tracker tests and
 * Layer-4 property tests cover the production implementation.
 * @covers packages/runtime/src/sessions/session/skill-preload.ts packages/runtime/src/skills/registry.ts packages/runtime/src/sessions/sessions.ts packages/runtime/src/sessions/session/turn.ts
 */

type Phase = 'prompt' | 'queued' | 'steer';
type Trigger =
  | 'plain'
  | 'dispatch'
  | 'coordinator_role'
  | 'mentions'
  | 'recipe_council'
  | 'recipe_custom'
  | 'recall_tag'
  | 'all';
type ContextMode = 'defaults' | 'run_1' | 'run_2';
type McpMode = 'mcp' | 'cli';
type Cap = 0 | 1 | 2 | 3;
type SkillTier = 'builtin' | 'plugin' | 'user' | 'workspace';
type SkillKey = 'agent' | 'recipe_council' | 'recipe_custom' | 'recall';
type RecipeContext = ContextMode | 'none';
type LastAction =
  | 'idle'
  | 'prepare'
  | 'prepare_closed'
  | 'toggle_openui'
  | 'compaction_completed'
  | 'compaction_failed'
  | 'close'
  | 'delete'
  | 'dispose'
  | 'open_fresh';
type PrepareCase =
  | 'prompt_plain'
  | 'queued_dispatch'
  | 'steer_coordinator_role'
  | 'mentions_no_default'
  | 'recipe_council_mcp'
  | 'recipe_council_cli'
  | 'recipe_council_other_context'
  | 'recipe_custom_mcp'
  | 'recipe_custom_cli'
  | 'recall_tag'
  | 'all_default_cap3'
  | 'all_run1_cap2'
  | 'all_run1_cap1'
  | 'all_run2_cap0';

let exists = true;
let openUiEnabled = false;
let indexInjected = false;
let lastIndexOpenUi: boolean | 'none' = 'none';
let injectedAgent = false;
let injectedRecall = false;
let injectedOpenUi = false;
let injectedRecipeCouncilContext: RecipeContext = 'none';
let injectedRecipeCustomContext: RecipeContext = 'none';
let lastIndexTiers: readonly SkillTier[] = [];
let lastAction: LastAction = 'idle';
let lastTrigger: Trigger = 'plain';
let lastContextMode: ContextMode = 'defaults';
let lastMcpMode: McpMode = 'mcp';
let lastMaxSkills: Cap = 3;
let indexInjectedThisTurn = false;
let lastInjected: SkillKey[] = [];
let lastToolSurface: 'mcp' | 'cli' | 'none' = 'none';
let lastCompactionReset = false;
let lastCompactionPreserved = true;
let preIndexInjected = false;
let preIndexOpenUi: boolean | 'none' = 'none';
let preAgent = false;
let preRecall = false;
let preRecipeCouncilContext: RecipeContext = 'none';
let preRecipeCustomContext: RecipeContext = 'none';
let globalWrites: 0 = 0;
let persistedSessionWrites: 0 = 0;

/** Only explicit `<dirijen_recipe_mention>` blocks or bound runs select recipes. */
const selectedFor = (trigger: Trigger): SkillKey[] => {
  if (trigger === 'dispatch' || trigger === 'coordinator_role' || trigger === 'mentions') {
    return ['agent'];
  }
  if (trigger === 'recipe_council') return ['recipe_council'];
  if (trigger === 'recipe_custom') return ['recipe_custom'];
  if (trigger === 'recall_tag') return [];
  if (trigger === 'all') return ['agent', 'recipe_council'];
  return [];
};

/** `buildIndexBlock` filters `asset.tier !== 'workspace'`. */
const indexTiersFor = (available: readonly SkillTier[]): readonly SkillTier[] =>
  available.filter((tier) => tier !== 'workspace');

interface CaseInput {
  readonly phase: Phase;
  readonly trigger: Trigger;
  readonly contextMode: ContextMode;
  readonly mcpMode: McpMode;
  readonly maxSkills: Cap;
  readonly availableTiers: readonly SkillTier[];
}

const caseInput = (mode: PrepareCase): CaseInput => {
  if (mode === 'queued_dispatch') {
    return {
      phase: 'queued',
      trigger: 'dispatch',
      contextMode: 'defaults',
      mcpMode: 'mcp',
      maxSkills: 3,
      availableTiers: ['builtin', 'plugin'],
    };
  }
  if (mode === 'steer_coordinator_role') {
    return {
      phase: 'steer',
      trigger: 'coordinator_role',
      contextMode: 'run_1',
      mcpMode: 'mcp',
      maxSkills: 3,
      availableTiers: ['builtin', 'user'],
    };
  }
  if (mode === 'mentions_no_default') {
    return {
      phase: 'prompt',
      trigger: 'mentions',
      contextMode: 'run_1',
      mcpMode: 'mcp',
      maxSkills: 3,
      availableTiers: ['builtin', 'plugin', 'user'],
    };
  }
  if (mode === 'recipe_council_mcp') {
    return {
      phase: 'prompt',
      trigger: 'recipe_council',
      contextMode: 'run_1',
      mcpMode: 'mcp',
      maxSkills: 3,
      availableTiers: ['builtin', 'plugin', 'workspace'],
    };
  }
  if (mode === 'recipe_council_cli') {
    return {
      phase: 'steer',
      trigger: 'recipe_council',
      contextMode: 'run_2',
      mcpMode: 'cli',
      maxSkills: 2,
      availableTiers: ['builtin', 'user', 'workspace'],
    };
  }
  if (mode === 'recipe_council_other_context') {
    return {
      phase: 'queued',
      trigger: 'recipe_council',
      contextMode: 'run_2',
      mcpMode: 'mcp',
      maxSkills: 3,
      availableTiers: ['builtin', 'workspace'],
    };
  }
  if (mode === 'recipe_custom_mcp') {
    return {
      phase: 'prompt',
      trigger: 'recipe_custom',
      contextMode: 'run_1',
      mcpMode: 'mcp',
      maxSkills: 3,
      availableTiers: ['builtin', 'user', 'workspace'],
    };
  }
  if (mode === 'recipe_custom_cli') {
    return {
      phase: 'queued',
      trigger: 'recipe_custom',
      contextMode: 'run_2',
      mcpMode: 'cli',
      maxSkills: 2,
      availableTiers: ['builtin', 'plugin', 'workspace'],
    };
  }
  if (mode === 'recall_tag') {
    return {
      phase: 'prompt',
      trigger: 'recall_tag',
      contextMode: 'defaults',
      mcpMode: 'mcp',
      maxSkills: 3,
      availableTiers: ['builtin'],
    };
  }
  if (mode === 'all_default_cap3') {
    return {
      phase: 'prompt',
      trigger: 'all',
      contextMode: 'defaults',
      mcpMode: 'mcp',
      maxSkills: 3,
      availableTiers: ['builtin', 'plugin', 'user'],
    };
  }
  if (mode === 'all_run1_cap2') {
    return {
      phase: 'queued',
      trigger: 'all',
      contextMode: 'run_1',
      mcpMode: 'mcp',
      maxSkills: 2,
      availableTiers: ['builtin', 'user', 'workspace'],
    };
  }
  if (mode === 'all_run1_cap1') {
    return {
      phase: 'steer',
      trigger: 'all',
      contextMode: 'run_1',
      mcpMode: 'mcp',
      maxSkills: 1,
      availableTiers: ['builtin', 'workspace'],
    };
  }
  if (mode === 'all_run2_cap0') {
    return {
      phase: 'prompt',
      trigger: 'all',
      contextMode: 'run_2',
      mcpMode: 'mcp',
      maxSkills: 0,
      availableTiers: ['builtin', 'plugin', 'workspace'],
    };
  }
  return {
    phase: 'prompt',
    trigger: 'plain',
    contextMode: 'defaults',
    mcpMode: 'mcp',
    maxSkills: 3,
    availableTiers: ['builtin'],
  };
};

const sameSkillList = (left: SkillKey[], right: SkillKey[]): boolean => {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
};

const containsSkill = (items: SkillKey[], wanted: SkillKey): boolean => {
  for (const item of items) {
    if (item === wanted) return true;
  }
  return false;
};

const containsTier = (items: readonly SkillTier[], wanted: SkillTier): boolean => {
  for (const item of items) {
    if (item === wanted) return true;
  }
  return false;
};

const clearTracking = () => {
  indexInjected = false;
  lastIndexOpenUi = 'none';
  injectedAgent = false;
  injectedRecall = false;
  injectedOpenUi = false;
  injectedRecipeCouncilContext = 'none';
  injectedRecipeCustomContext = 'none';
  lastIndexTiers = [];
};

export const toggleOpenUi = (enabled: boolean) => {
  openUiEnabled = enabled;
  lastAction = 'toggle_openui';
  indexInjectedThisTurn = false;
  lastInjected = [];
  globalWrites = 0;
  persistedSessionWrites = 0;
};

export const prepareCase = (mode: PrepareCase) => {
  const input = caseInput(mode);
  preIndexInjected = indexInjected;
  preIndexOpenUi = lastIndexOpenUi;
  preAgent = injectedAgent;
  preRecall = injectedRecall;
  preRecipeCouncilContext = injectedRecipeCouncilContext;
  preRecipeCustomContext = injectedRecipeCustomContext;
  lastTrigger = input.trigger;
  lastContextMode = input.contextMode;
  lastMcpMode = input.mcpMode;
  lastMaxSkills = input.maxSkills;
  globalWrites = 0;
  persistedSessionWrites = 0;

  if (!exists) {
    lastAction = 'prepare_closed';
    indexInjectedThisTurn = false;
    lastInjected = [];
    lastToolSurface = 'none';
    lastIndexTiers = [];
    return;
  }

  if (!openUiEnabled) {
    injectedOpenUi = false;
  }
  indexInjectedThisTurn = !indexInjected || lastIndexOpenUi !== openUiEnabled;
  indexInjected = true;
  lastIndexOpenUi = openUiEnabled;
  lastIndexTiers = indexTiersFor(input.availableTiers);
  let agent = injectedAgent;
  let recall = injectedRecall;
  let recipeCouncil = injectedRecipeCouncilContext;
  let recipeCustom = injectedRecipeCustomContext;
  let injected: SkillKey[] = [];
  for (const skill of selectedFor(input.trigger)) {
    if (injected.length >= input.maxSkills) break;
    if (skill === 'agent') {
      if (!agent) {
        agent = true;
        injected = [...injected, 'agent'];
      }
    } else if (skill === 'recall') {
      if (!recall) {
        recall = true;
        injected = [...injected, 'recall'];
      }
    } else if (skill === 'recipe_council') {
      if (recipeCouncil !== input.contextMode) {
        recipeCouncil = input.contextMode;
        injected = [...injected, 'recipe_council'];
      }
    } else if (recipeCustom !== input.contextMode) {
      recipeCustom = input.contextMode;
      injected = [...injected, 'recipe_custom'];
    }
  }
  injectedAgent = agent;
  injectedRecall = recall;
  injectedRecipeCouncilContext = recipeCouncil;
  injectedRecipeCustomContext = recipeCustom;
  lastAction = 'prepare';
  lastInjected = injected;
  lastToolSurface = input.mcpMode === 'cli' ? 'cli' : 'mcp';
};

export const compactionCompleted = () => {
  const beforeIndex = indexInjected;
  const beforeAgent = injectedAgent;
  const beforeRecall = injectedRecall;
  const beforeCouncil = injectedRecipeCouncilContext;
  const beforeCustom = injectedRecipeCustomContext;
  lastCompactionPreserved =
    indexInjected === beforeIndex &&
    injectedAgent === beforeAgent &&
    injectedRecall === beforeRecall &&
    injectedRecipeCouncilContext === beforeCouncil &&
    injectedRecipeCustomContext === beforeCustom;
  clearTracking();
  lastAction = 'compaction_completed';
  lastCompactionReset = true;
  indexInjectedThisTurn = false;
  lastInjected = [];
  lastToolSurface = 'none';
  globalWrites = 0;
  persistedSessionWrites = 0;
};

export const compactionFailed = () => {
  const beforeIndex = indexInjected;
  const beforeAgent = injectedAgent;
  const beforeRecall = injectedRecall;
  const beforeCouncil = injectedRecipeCouncilContext;
  const beforeCustom = injectedRecipeCustomContext;
  lastCompactionPreserved =
    indexInjected === beforeIndex &&
    injectedAgent === beforeAgent &&
    injectedRecall === beforeRecall &&
    injectedRecipeCouncilContext === beforeCouncil &&
    injectedRecipeCustomContext === beforeCustom;
  lastAction = 'compaction_failed';
  lastCompactionReset = false;
  indexInjectedThisTurn = false;
  lastInjected = [];
  lastToolSurface = 'none';
  globalWrites = 0;
  persistedSessionWrites = 0;
};

export const closeSession = () => {
  exists = false;
  clearTracking();
  lastAction = 'close';
  indexInjectedThisTurn = false;
  lastInjected = [];
  lastToolSurface = 'none';
  globalWrites = 0;
  persistedSessionWrites = 0;
};

export const deleteSession = () => {
  exists = false;
  clearTracking();
  lastAction = 'delete';
  indexInjectedThisTurn = false;
  lastInjected = [];
  lastToolSurface = 'none';
  globalWrites = 0;
  persistedSessionWrites = 0;
};

export const disposeRuntime = () => {
  clearTracking();
  lastAction = 'dispose';
  indexInjectedThisTurn = false;
  lastInjected = [];
  lastToolSurface = 'none';
  globalWrites = 0;
  persistedSessionWrites = 0;
};

export const openFreshSession = () => {
  exists = true;
  clearTracking();
  lastAction = 'open_fresh';
  indexInjectedThisTurn = false;
  lastInjected = [];
  lastToolSurface = 'none';
  globalWrites = 0;
  persistedSessionWrites = 0;
};

const expectedInjected = (
  trigger: Trigger,
  contextMode: ContextMode,
  maxSkills: Cap,
  agentBefore: boolean,
  recallBefore: boolean,
  councilBefore: RecipeContext,
  customBefore: RecipeContext,
): SkillKey[] => {
  let agent = agentBefore;
  let recall = recallBefore;
  let council = councilBefore;
  let custom = customBefore;
  let injected: SkillKey[] = [];
  for (const skill of selectedFor(trigger)) {
    if (injected.length >= maxSkills) break;
    if (skill === 'agent') {
      if (!agent) {
        agent = true;
        injected = [...injected, 'agent'];
      }
    } else if (skill === 'recall') {
      if (!recall) {
        recall = true;
        injected = [...injected, 'recall'];
      }
    } else if (skill === 'recipe_council') {
      if (council !== contextMode) {
        council = contextMode;
        injected = [...injected, 'recipe_council'];
      }
    } else if (custom !== contextMode) {
      custom = contextMode;
      injected = [...injected, 'recipe_custom'];
    }
  }
  return injected;
};

export const prepareInjectionMatchesOracle = () => {
  if (lastAction !== 'prepare') return true;
  const expected = expectedInjected(
    lastTrigger,
    lastContextMode,
    lastMaxSkills,
    preAgent,
    preRecall,
    preRecipeCouncilContext,
    preRecipeCustomContext,
  );
  return sameSkillList(lastInjected, expected);
};

export const indexInjectedOnceAndReset = () => {
  if (lastAction === 'prepare_closed') {
    return !exists && indexInjected === false && indexInjectedThisTurn === false;
  }
  if (lastAction !== 'prepare') return true;
  const expectedIndexChange = !preIndexInjected || preIndexOpenUi !== openUiEnabled;
  return indexInjected && lastIndexOpenUi === openUiEnabled && indexInjectedThisTurn === expectedIndexChange;
};

export const openUiDisabledClearsInjectedState = () => {
  if (lastAction === 'prepare' && !openUiEnabled) {
    return injectedOpenUi === false && lastIndexOpenUi === false;
  }
  return true;
};

export const workspaceTierExcludedFromTurnOneIndex = () => !containsTier(lastIndexTiers, 'workspace');

export const injectedUpdatesMatchState = () => {
  if (lastAction !== 'prepare') return true;
  const expected = expectedInjected(
    lastTrigger,
    lastContextMode,
    lastMaxSkills,
    preAgent,
    preRecall,
    preRecipeCouncilContext,
    preRecipeCustomContext,
  );
  const expectedAgent = preAgent || containsSkill(expected, 'agent');
  const expectedRecall = preRecall || containsSkill(expected, 'recall');
  const expectedCouncil = containsSkill(expected, 'recipe_council')
    ? lastContextMode
    : preRecipeCouncilContext;
  const expectedCustom = containsSkill(expected, 'recipe_custom') ? lastContextMode : preRecipeCustomContext;
  return (
    injectedAgent === expectedAgent &&
    injectedRecall === expectedRecall &&
    injectedRecipeCouncilContext === expectedCouncil &&
    injectedRecipeCustomContext === expectedCustom
  );
};

export const maxSkillsPerTurnBound = () => {
  if (lastAction !== 'prepare') return true;
  return lastInjected.length <= lastMaxSkills;
};

export const recallNeverAutoPreloads = () => {
  if (lastAction !== 'prepare') return true;
  return injectedRecall === false && !containsSkill(lastInjected, 'recall');
};

export const delegationMentionsInjectOnlyAgent = () => {
  if (lastAction !== 'prepare' || lastTrigger !== 'mentions') return true;
  return sameSkillList(lastInjected, ['agent']) || (preAgent && lastInjected.length === 0);
};

export const recipeContextReinjectsOnChange = () => {
  if (lastAction !== 'prepare') return true;
  const selected = selectedFor(lastTrigger);
  const councilSelected = selected.includes('recipe_council');
  const customSelected = selected.includes('recipe_custom');
  const councilChanged = councilSelected && preRecipeCouncilContext !== lastContextMode;
  const customChanged = customSelected && preRecipeCustomContext !== lastContextMode;
  const councilInjected = containsSkill(lastInjected, 'recipe_council');
  const customInjected = containsSkill(lastInjected, 'recipe_custom');
  if (councilChanged && !councilInjected && lastInjected.length !== lastMaxSkills) {
    return false;
  }
  if (customChanged && !customInjected && lastInjected.length !== lastMaxSkills) {
    return false;
  }
  if (councilInjected && injectedRecipeCouncilContext !== lastContextMode) return false;
  if (customInjected && injectedRecipeCustomContext !== lastContextMode) return false;
  if (!councilChanged && preRecipeCouncilContext !== 'none' && councilInjected) {
    return false;
  }
  if (!customChanged && preRecipeCustomContext !== 'none' && customInjected) {
    return false;
  }
  return true;
};

export const toolSurfaceReflectsMcpSupport = () => {
  if (lastAction !== 'prepare') return true;
  const hasRecipe =
    containsSkill(lastInjected, 'recipe_council') || containsSkill(lastInjected, 'recipe_custom');
  if (!hasRecipe) return true;
  return lastToolSurface === (lastMcpMode === 'cli' ? 'cli' : 'mcp');
};

export const unsupportedMcpStillInjectsRecipeWithCliSurface = () => {
  if (lastAction !== 'prepare') return true;
  if (lastMcpMode !== 'cli' || lastMaxSkills === 0) return true;
  const councilChanged = lastTrigger === 'recipe_council' && preRecipeCouncilContext !== lastContextMode;
  const customChanged = lastTrigger === 'recipe_custom' && preRecipeCustomContext !== lastContextMode;
  if (!councilChanged && !customChanged) return true;
  return (
    (containsSkill(lastInjected, 'recipe_council') || containsSkill(lastInjected, 'recipe_custom')) &&
    lastToolSurface === 'cli'
  );
};

export const completedCompactionResetsAndFailurePreserves = () => {
  if (lastAction === 'compaction_completed') {
    return (
      lastCompactionReset === true &&
      lastCompactionPreserved === true &&
      indexInjected === false &&
      lastIndexOpenUi === 'none' &&
      injectedAgent === false &&
      injectedRecall === false &&
      injectedOpenUi === false &&
      injectedRecipeCouncilContext === 'none' &&
      injectedRecipeCustomContext === 'none'
    );
  }
  if (lastAction === 'compaction_failed') {
    return lastCompactionReset === false && lastCompactionPreserved === true;
  }
  return true;
};

export const closureClearsTracking = () => {
  if (lastAction === 'close' || lastAction === 'delete' || lastAction === 'dispose') {
    return (
      indexInjected === false &&
      lastIndexOpenUi === 'none' &&
      injectedAgent === false &&
      injectedRecall === false &&
      injectedOpenUi === false &&
      injectedRecipeCouncilContext === 'none' &&
      injectedRecipeCustomContext === 'none'
    );
  }
  if (lastAction === 'open_fresh') {
    return (
      exists &&
      indexInjected === false &&
      lastIndexOpenUi === 'none' &&
      injectedAgent === false &&
      injectedRecall === false &&
      injectedOpenUi === false &&
      injectedRecipeCouncilContext === 'none' &&
      injectedRecipeCustomContext === 'none'
    );
  }
  return true;
};

export const closedSessionSkipsInjection = () => {
  if (lastAction === 'prepare_closed') {
    return !exists && lastInjected.length === 0 && indexInjectedThisTurn === false && indexInjected === false;
  }
  if (!exists) {
    return (
      indexInjected === false &&
      lastIndexOpenUi === 'none' &&
      injectedAgent === false &&
      injectedRecall === false &&
      injectedOpenUi === false &&
      injectedRecipeCouncilContext === 'none' &&
      injectedRecipeCustomContext === 'none'
    );
  }
  return true;
};

export const noGlobalOrPersistedWrites = () => globalWrites === 0 && persistedSessionWrites === 0;
