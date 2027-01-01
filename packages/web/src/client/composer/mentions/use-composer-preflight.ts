import type {
  CoordinationRecipeDto,
  PluginAgentToolPluginDto,
  PromptReference,
  Session,
} from '@dirijen/web-sdk';
import { useEffect, useMemo, useState } from 'react';
import { useSessionGitContext } from '../../hooks/use-git-context.ts';
import {
  hasBlockingCoordinationIssue,
  preflightCoordinationTargets,
  preflightPluginMentions,
  preflightRecipeMentions,
} from '../../lib/preflight.ts';
import type { ComposerClient } from '../use-composer-controller.tsx';

const EMPTY_RECIPES: readonly CoordinationRecipeDto[] = [];
const EMPTY_PLUGINS: readonly PluginAgentToolPluginDto[] = [];

/**
 * Resolves coordination catalog/run, recipe tier, and active agent-tools plugin
 * context for composer mentions and derives the preflight issues shown above it.
 */
export function useComposerPreflight(
  client: Pick<
    ComposerClient,
    'coordinationCatalog' | 'coordinationRun' | 'coordinationRecipes' | 'agentToolsPlugins'
  >,
  session: Session | undefined,
  references: readonly PromptReference[],
) {
  const targetReferences = useMemo(
    () => references.filter((ref) => ref.kind === 'agent-session' || ref.kind === 'agent-profile'),
    [references],
  );
  const recipeReferences = useMemo(() => references.filter((ref) => ref.kind === 'recipe'), [references]);
  const pluginReferences = useMemo(() => references.filter((ref) => ref.kind === 'plugin'), [references]);
  const [preflightCatalog, setPreflightCatalog] = useState<
    Awaited<ReturnType<NonNullable<ComposerClient['coordinationCatalog']>>>['entries'] | undefined
  >(undefined);
  const [preflightRun, setPreflightRun] = useState<
    Awaited<ReturnType<NonNullable<ComposerClient['coordinationRun']>>> | undefined
  >(undefined);
  const [preflightRecipes, setPreflightRecipes] = useState<readonly CoordinationRecipeDto[] | undefined>(
    undefined,
  );
  const [preflightPlugins, setPreflightPlugins] = useState<readonly PluginAgentToolPluginDto[] | undefined>(
    undefined,
  );
  // Spawns need this chat's run and the catalog; handing a task to an existing chat needs neither.
  const targetCount = targetReferences.filter((ref) => ref.kind === 'agent-profile').length;
  const recipeCount = recipeReferences.length;
  const pluginCount = pluginReferences.length;
  const needsCatalog = targetCount > 0;
  const needsRun = targetCount > 0 || recipeCount > 0;
  const needsRecipes = recipeCount > 0;
  const needsPlugins = pluginCount > 0;
  const sessionIdForPreflight = session?.id;
  const sessionCwdForPreflight = session?.cwd;

  useEffect(() => {
    if (!needsCatalog && !needsRun && !needsRecipes && !needsPlugins) {
      setPreflightCatalog(undefined);
      setPreflightRun(undefined);
      setPreflightRecipes(undefined);
      setPreflightPlugins(undefined);
      return;
    }
    let cancelled = false;
    void Promise.allSettled([
      needsCatalog && client.coordinationCatalog !== undefined
        ? client
            .coordinationCatalog(
              sessionCwdForPreflight !== undefined ? { cwd: sessionCwdForPreflight } : undefined,
            )
            .then((res) => res.entries)
        : Promise.resolve(undefined),
      needsRun && sessionIdForPreflight !== undefined && client.coordinationRun !== undefined
        ? client.coordinationRun(sessionIdForPreflight)
        : Promise.resolve(undefined),
      needsRecipes && client.coordinationRecipes !== undefined
        ? client
            .coordinationRecipes(
              sessionCwdForPreflight !== undefined ? { cwd: sessionCwdForPreflight } : undefined,
            )
            .then((res) => res.recipes)
        : Promise.resolve(undefined),
      needsPlugins && client.agentToolsPlugins !== undefined
        ? client.agentToolsPlugins().then((res) => res.plugins)
        : Promise.resolve(undefined),
    ]).then(([catalogResult, runResult, recipesResult, pluginsResult]) => {
      if (cancelled) return;
      setPreflightCatalog(
        needsCatalog && catalogResult.status === 'fulfilled' ? catalogResult.value : undefined,
      );
      setPreflightRun(needsRun && runResult.status === 'fulfilled' ? runResult.value : undefined);
      setPreflightRecipes(
        needsRecipes && recipesResult.status === 'fulfilled' ? recipesResult.value : undefined,
      );
      setPreflightPlugins(
        needsPlugins && pluginsResult.status === 'fulfilled' ? pluginsResult.value : undefined,
      );
    });
    return () => {
      cancelled = true;
    };
  }, [
    client.coordinationCatalog,
    client.coordinationRun,
    client.coordinationRecipes,
    client.agentToolsPlugins,
    sessionCwdForPreflight,
    sessionIdForPreflight,
    needsCatalog,
    needsRun,
    needsRecipes,
    needsPlugins,
  ]);

  const { gitContext } = useSessionGitContext(session);
  const preflightIssues = useMemo(() => {
    const coordinationIssues =
      targetReferences.length > 0
        ? preflightCoordinationTargets(targetReferences, {
            ...(session !== undefined ? { activeSessionId: session.id } : {}),
            ...(gitContext !== undefined ? { isGitRepo: gitContext.isGitRepo } : {}),
            ...(preflightRun !== undefined
              ? { rootId: preflightRun.rootId, participants: preflightRun.participants }
              : {}),
            ...(preflightRun?.caps !== undefined ? { caps: preflightRun.caps } : {}),
            ...(preflightCatalog !== undefined ? { catalogEntries: preflightCatalog } : {}),
          })
        : [];
    const recipeIssues = preflightRecipeMentions(recipeReferences, {
      ...(preflightRecipes !== undefined ? { recipes: preflightRecipes } : {}),
      ...(preflightRun !== undefined
        ? {
            run: preflightRun.run,
            participants: preflightRun.participants,
            messages: preflightRun.messages,
          }
        : {}),
    });
    const pluginIssues = preflightPluginMentions(pluginReferences, {
      ...(preflightPlugins !== undefined ? { plugins: preflightPlugins } : {}),
    });
    return [...coordinationIssues, ...recipeIssues, ...pluginIssues];
  }, [
    gitContext,
    pluginReferences,
    preflightCatalog,
    preflightPlugins,
    preflightRecipes,
    preflightRun,
    recipeReferences,
    session,
    targetReferences,
  ]);
  const coordinationBlocked = hasBlockingCoordinationIssue(preflightIssues);
  return {
    targetReferences,
    targetCount,
    preflightIssues,
    coordinationBlocked,
    preflightRecipes: preflightRecipes ?? EMPTY_RECIPES,
    preflightPlugins: preflightPlugins ?? EMPTY_PLUGINS,
  };
}
