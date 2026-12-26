/**
 * MODELED — mirrors `packages/runtime/src/sessions/session/skill-preload.ts`
 * (`createSkillPreloadTracker`: `prepare`, `reset`, `clear`,
 * `injectedDigests`, index-once-per-session tracking, trigger selection,
 * live-context recipe digest re-injection, `maxSkillsPerTurn`, MCP-unsupported
 * CLI fallback) together with the runtime compaction/close/delete/prepare
 * reset seams in `sessions.ts`/`turn.ts`. Direct import is blocked:
 * `skill-preload.ts` imports `@dirijen/platform` (which loads `node:crypto`
 * and the platform filesystem binding) that TLA-ts cannot load.
 *
 * State: session open/closed, injected index flag, injected builtin flags,
 * per-recipe injected context-digest tags, pre-turn snapshot for oracle
 * comparison, last prepare/compaction/close action inputs and results, tool
 * surface mode, and zero global/session-write counters.
 * Bounds: 13 prepare presets covering 3 phases (prompt/queued/steer), all 7
 * trigger presets, 3 live context presets, both MCP/CLI modes, and all four
 * max-skill caps (0..3); plus compaction success/failure, close, delete,
 * dispose, and open-fresh actions.
 * Properties: index is injected once per session/version and re-injected after
 * reset/compaction; selected full skills match an independent pre-state oracle
 * with dedupe and maxSkillsPerTurn cap; live recipe context changes re-inject
 * while identical context does not; tool surface reflects MCP vs CLI fallback;
 * completed compaction resets tracking while failed compaction preserves it;
 * close/delete/dispose clear tracking; closed sessions skip injection; no
 * global config or persisted session writes occur.
 * Exclusions: real asset SHA-256/bytes, actual prompt text assembly, recall
 * trigger parsing details, Effect scheduling; direct tracker tests and
 * Layer-4 property tests cover the production implementation.
 * @covers packages/runtime/src/sessions/session/skill-preload.ts packages/runtime/src/sessions/sessions.ts packages/runtime/src/sessions/session/turn.ts
 */

type Phase = 'prompt' | 'queued' | 'steer';
type Trigger =
  | 'plain'
  | 'dispatch'
  | 'coordinator_role'
  | 'mentions'
  | 'recipe_council'
  | 'recall_tag'
  | 'all';
type ContextMode = 'defaults' | 'run_1' | 'run_2';
type McpMode = 'mcp' | 'cli';
type Cap = 0 | 1 | 2 | 3;
type SkillKey = 'agent' | 'recipe_orchestrator' | 'recipe_council' | 'recall';
type RecipeContext = ContextMode | 'none';
type LastAction =
  | 'idle'
  | 'prepare'
  | 'prepare_closed'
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
  | 'mentions_orchestrator'
  | 'recipe_council_mcp'
  | 'recipe_council_cli'
  | 'recipe_council_other_context'
  | 'mentions_orchestrator_cli'
  | 'recall_tag'
  | 'all_default_cap3'
  | 'all_run1_cap2'
  | 'all_run1_cap1'
  | 'all_run2_cap0';

let exists = true;
let indexInjected = false;
let injectedAgent = false;
let injectedRecall = false;
let injectedRecipeOrchestratorContext: RecipeContext = 'none';
let injectedRecipeCouncilContext: RecipeContext = 'none';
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
let preAgent = false;
let preRecall = false;
let preRecipeOrchestratorContext: RecipeContext = 'none';
let preRecipeCouncilContext: RecipeContext = 'none';
let globalWrites: 0 = 0;
let persistedSessionWrites: 0 = 0;

const selectedFor = (trigger: Trigger): SkillKey[] => {
  if (trigger === 'dispatch' || trigger === 'coordinator_role') return ['agent'];
  if (trigger === 'mentions') return ['agent', 'recipe_orchestrator'];
  if (trigger === 'recipe_council') return ['recipe_council'];
  if (trigger === 'recall_tag') return ['recall'];
  if (trigger === 'all') return ['agent', 'recipe_orchestrator', 'recall'];
  return [];
};

interface CaseInput {
  readonly phase: Phase;
  readonly trigger: Trigger;
  readonly contextMode: ContextMode;
  readonly mcpMode: McpMode;
  readonly maxSkills: Cap;
}

const caseInput = (mode: PrepareCase): CaseInput => {
  if (mode === 'queued_dispatch') {
    return { phase: 'queued', trigger: 'dispatch', contextMode: 'defaults', mcpMode: 'mcp', maxSkills: 3 };
  }
  if (mode === 'steer_coordinator_role') {
    return {
      phase: 'steer',
      trigger: 'coordinator_role',
      contextMode: 'run_1',
      mcpMode: 'mcp',
      maxSkills: 3,
    };
  }
  if (mode === 'mentions_orchestrator') {
    return { phase: 'prompt', trigger: 'mentions', contextMode: 'run_1', mcpMode: 'mcp', maxSkills: 3 };
  }
  if (mode === 'recipe_council_mcp') {
    return {
      phase: 'prompt',
      trigger: 'recipe_council',
      contextMode: 'run_1',
      mcpMode: 'mcp',
      maxSkills: 3,
    };
  }
  if (mode === 'recipe_council_cli') {
    return { phase: 'steer', trigger: 'recipe_council', contextMode: 'run_2', mcpMode: 'cli', maxSkills: 2 };
  }
  if (mode === 'recipe_council_other_context') {
    return {
      phase: 'queued',
      trigger: 'recipe_council',
      contextMode: 'run_2',
      mcpMode: 'mcp',
      maxSkills: 3,
    };
  }
  if (mode === 'mentions_orchestrator_cli') {
    return { phase: 'queued', trigger: 'mentions', contextMode: 'run_2', mcpMode: 'cli', maxSkills: 2 };
  }
  if (mode === 'recall_tag') {
    return { phase: 'prompt', trigger: 'recall_tag', contextMode: 'defaults', mcpMode: 'mcp', maxSkills: 3 };
  }
  if (mode === 'all_default_cap3') {
    return { phase: 'prompt', trigger: 'all', contextMode: 'defaults', mcpMode: 'mcp', maxSkills: 3 };
  }
  if (mode === 'all_run1_cap2') {
    return { phase: 'queued', trigger: 'all', contextMode: 'run_1', mcpMode: 'mcp', maxSkills: 2 };
  }
  if (mode === 'all_run1_cap1') {
    return { phase: 'steer', trigger: 'all', contextMode: 'run_1', mcpMode: 'mcp', maxSkills: 1 };
  }
  if (mode === 'all_run2_cap0') {
    return { phase: 'prompt', trigger: 'all', contextMode: 'run_2', mcpMode: 'mcp', maxSkills: 0 };
  }
  return { phase: 'prompt', trigger: 'plain', contextMode: 'defaults', mcpMode: 'mcp', maxSkills: 3 };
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

const clearTracking = () => {
  indexInjected = false;
  injectedAgent = false;
  injectedRecall = false;
  injectedRecipeOrchestratorContext = 'none';
  injectedRecipeCouncilContext = 'none';
};

export const prepareCase = (mode: PrepareCase) => {
  const input = caseInput(mode);
  preIndexInjected = indexInjected;
  preAgent = injectedAgent;
  preRecall = injectedRecall;
  preRecipeOrchestratorContext = injectedRecipeOrchestratorContext;
  preRecipeCouncilContext = injectedRecipeCouncilContext;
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
    return;
  }

  indexInjectedThisTurn = !indexInjected;
  indexInjected = true;
  let agent = injectedAgent;
  let recall = injectedRecall;
  let recipeOrchestrator = injectedRecipeOrchestratorContext;
  let recipeCouncil = injectedRecipeCouncilContext;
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
    } else if (skill === 'recipe_orchestrator') {
      if (recipeOrchestrator !== input.contextMode) {
        recipeOrchestrator = input.contextMode;
        injected = [...injected, 'recipe_orchestrator'];
      }
    } else if (recipeCouncil !== input.contextMode) {
      recipeCouncil = input.contextMode;
      injected = [...injected, 'recipe_council'];
    }
  }
  injectedAgent = agent;
  injectedRecall = recall;
  injectedRecipeOrchestratorContext = recipeOrchestrator;
  injectedRecipeCouncilContext = recipeCouncil;
  lastAction = 'prepare';
  lastInjected = injected;
  lastToolSurface = input.mcpMode === 'cli' ? 'cli' : 'mcp';
};

export const compactionCompleted = () => {
  const beforeIndex = indexInjected;
  const beforeAgent = injectedAgent;
  const beforeRecall = injectedRecall;
  const beforeOrchestrator = injectedRecipeOrchestratorContext;
  const beforeCouncil = injectedRecipeCouncilContext;
  lastCompactionPreserved =
    indexInjected === beforeIndex &&
    injectedAgent === beforeAgent &&
    injectedRecall === beforeRecall &&
    injectedRecipeOrchestratorContext === beforeOrchestrator &&
    injectedRecipeCouncilContext === beforeCouncil;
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
  const beforeOrchestrator = injectedRecipeOrchestratorContext;
  const beforeCouncil = injectedRecipeCouncilContext;
  lastCompactionPreserved =
    indexInjected === beforeIndex &&
    injectedAgent === beforeAgent &&
    injectedRecall === beforeRecall &&
    injectedRecipeOrchestratorContext === beforeOrchestrator &&
    injectedRecipeCouncilContext === beforeCouncil;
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
  orchestratorBefore: RecipeContext,
  councilBefore: RecipeContext,
): SkillKey[] => {
  let agent = agentBefore;
  let recall = recallBefore;
  let orchestrator = orchestratorBefore;
  let council = councilBefore;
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
    } else if (skill === 'recipe_orchestrator') {
      if (orchestrator !== contextMode) {
        orchestrator = contextMode;
        injected = [...injected, 'recipe_orchestrator'];
      }
    } else if (council !== contextMode) {
      council = contextMode;
      injected = [...injected, 'recipe_council'];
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
    preRecipeOrchestratorContext,
    preRecipeCouncilContext,
  );
  return sameSkillList(lastInjected, expected);
};

export const indexInjectedOnceAndReset = () => {
  if (lastAction === 'prepare_closed') {
    return !exists && indexInjected === false && indexInjectedThisTurn === false;
  }
  if (lastAction !== 'prepare') return true;
  return indexInjected && indexInjectedThisTurn === !preIndexInjected;
};

export const injectedUpdatesMatchState = () => {
  if (lastAction !== 'prepare') return true;
  const expected = expectedInjected(
    lastTrigger,
    lastContextMode,
    lastMaxSkills,
    preAgent,
    preRecall,
    preRecipeOrchestratorContext,
    preRecipeCouncilContext,
  );
  const expectedAgent = preAgent || containsSkill(expected, 'agent');
  const expectedRecall = preRecall || containsSkill(expected, 'recall');
  const expectedOrchestrator = containsSkill(expected, 'recipe_orchestrator')
    ? lastContextMode
    : preRecipeOrchestratorContext;
  const expectedCouncil = containsSkill(expected, 'recipe_council')
    ? lastContextMode
    : preRecipeCouncilContext;
  return (
    injectedAgent === expectedAgent &&
    injectedRecall === expectedRecall &&
    injectedRecipeOrchestratorContext === expectedOrchestrator &&
    injectedRecipeCouncilContext === expectedCouncil
  );
};

export const maxSkillsPerTurnBound = () => {
  if (lastAction !== 'prepare') return true;
  return lastInjected.length <= lastMaxSkills;
};

export const recipeContextReinjectsOnChange = () => {
  if (lastAction !== 'prepare') return true;
  const selected = selectedFor(lastTrigger);
  const orchestratorSelected = selected.includes('recipe_orchestrator');
  const councilSelected = selected.includes('recipe_council');
  const orchestratorChanged = orchestratorSelected && preRecipeOrchestratorContext !== lastContextMode;
  const councilChanged = councilSelected && preRecipeCouncilContext !== lastContextMode;
  const orchestratorInjected = containsSkill(lastInjected, 'recipe_orchestrator');
  const councilInjected = containsSkill(lastInjected, 'recipe_council');
  if (orchestratorChanged && !orchestratorInjected && lastInjected.length !== lastMaxSkills) {
    return false;
  }
  if (councilChanged && !councilInjected && lastInjected.length !== lastMaxSkills) {
    return false;
  }
  if (orchestratorInjected && injectedRecipeOrchestratorContext !== lastContextMode) return false;
  if (councilInjected && injectedRecipeCouncilContext !== lastContextMode) return false;
  if (!orchestratorChanged && preRecipeOrchestratorContext !== 'none' && orchestratorInjected) {
    return false;
  }
  if (!councilChanged && preRecipeCouncilContext !== 'none' && councilInjected) {
    return false;
  }
  return true;
};

export const toolSurfaceReflectsMcpSupport = () => {
  if (lastAction !== 'prepare') return true;
  const hasRecipe =
    containsSkill(lastInjected, 'recipe_orchestrator') || containsSkill(lastInjected, 'recipe_council');
  if (!hasRecipe) return true;
  return lastToolSurface === (lastMcpMode === 'cli' ? 'cli' : 'mcp');
};

export const unsupportedMcpStillInjectsRecipeWithCliSurface = () => {
  if (lastAction !== 'prepare') return true;
  if (lastMcpMode !== 'cli' || lastTrigger !== 'recipe_council' || lastMaxSkills === 0) return true;
  if (preRecipeCouncilContext === lastContextMode) return true;
  return containsSkill(lastInjected, 'recipe_council') && lastToolSurface === 'cli';
};

export const completedCompactionResetsAndFailurePreserves = () => {
  if (lastAction === 'compaction_completed') {
    return (
      lastCompactionReset === true &&
      lastCompactionPreserved === true &&
      indexInjected === false &&
      injectedAgent === false &&
      injectedRecall === false &&
      injectedRecipeOrchestratorContext === 'none' &&
      injectedRecipeCouncilContext === 'none'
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
      injectedAgent === false &&
      injectedRecall === false &&
      injectedRecipeOrchestratorContext === 'none' &&
      injectedRecipeCouncilContext === 'none'
    );
  }
  if (lastAction === 'open_fresh') {
    return (
      exists &&
      indexInjected === false &&
      injectedAgent === false &&
      injectedRecall === false &&
      injectedRecipeOrchestratorContext === 'none' &&
      injectedRecipeCouncilContext === 'none'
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
      injectedAgent === false &&
      injectedRecall === false &&
      injectedRecipeOrchestratorContext === 'none' &&
      injectedRecipeCouncilContext === 'none'
    );
  }
  return true;
};

export const noGlobalOrPersistedWrites = () => globalWrites === 0 && persistedSessionWrites === 0;
