import type { PromptReference, Session } from '@dirijen/web-sdk';
import { useEffect, useMemo, useState } from 'react';
import { useSessionGitContext } from '../hooks/use-git-context.ts';
import { hasBlockingCoordinationIssue, preflightCoordinationTargets } from '../lib/preflight.ts';
import type { ComposerClient } from './use-composer-controller.tsx';

/**
 * Resolves coordination catalog/run context for agent target references and
 * derives the blocking preflight issues shown by the composer.
 */
export function useComposerPreflight(
  client: Pick<ComposerClient, 'coordinationCatalog' | 'coordinationRun'>,
  session: Session | undefined,
  references: readonly PromptReference[],
) {
  const targetReferences = useMemo(
    () => references.filter((ref) => ref.kind === 'agent-session' || ref.kind === 'agent-profile'),
    [references],
  );
  const [preflightCatalog, setPreflightCatalog] = useState<
    Awaited<ReturnType<NonNullable<ComposerClient['coordinationCatalog']>>>['entries'] | undefined
  >(undefined);
  const [preflightRun, setPreflightRun] = useState<
    Awaited<ReturnType<NonNullable<ComposerClient['coordinationRun']>>> | undefined
  >(undefined);
  const targetCount = targetReferences.length;
  const sessionIdForPreflight = session?.id;
  const sessionCwdForPreflight = session?.cwd;
  useEffect(() => {
    if (targetCount === 0) {
      setPreflightCatalog(undefined);
      setPreflightRun(undefined);
      return;
    }
    let cancelled = false;
    void Promise.allSettled([
      client.coordinationCatalog !== undefined
        ? client
            .coordinationCatalog(
              sessionCwdForPreflight !== undefined ? { cwd: sessionCwdForPreflight } : undefined,
            )
            .then((res) => res.entries)
        : Promise.resolve(undefined),
      sessionIdForPreflight !== undefined && client.coordinationRun !== undefined
        ? client.coordinationRun(sessionIdForPreflight)
        : Promise.resolve(undefined),
    ]).then(([catalogResult, runResult]) => {
      if (cancelled) return;
      setPreflightCatalog(catalogResult.status === 'fulfilled' ? catalogResult.value : undefined);
      setPreflightRun(runResult.status === 'fulfilled' ? runResult.value : undefined);
    });
    return () => {
      cancelled = true;
    };
  }, [
    client.coordinationCatalog,
    client.coordinationRun,
    sessionCwdForPreflight,
    sessionIdForPreflight,
    targetCount,
  ]);
  const { gitContext } = useSessionGitContext(session);
  const preflightIssues = useMemo(
    () =>
      preflightCoordinationTargets(targetReferences, {
        ...(session !== undefined ? { activeSessionId: session.id } : {}),
        ...(gitContext !== undefined ? { isGitRepo: gitContext.isGitRepo } : {}),
        ...(preflightRun !== undefined
          ? { rootId: preflightRun.rootId, participants: preflightRun.participants }
          : {}),
        ...(preflightRun?.caps !== undefined ? { caps: preflightRun.caps } : {}),
        ...(preflightCatalog !== undefined ? { catalogEntries: preflightCatalog } : {}),
      }),
    [gitContext, preflightCatalog, preflightRun, session, targetReferences],
  );
  const coordinationBlocked = hasBlockingCoordinationIssue(preflightIssues);
  return { targetReferences, targetCount, preflightIssues, coordinationBlocked };
}
