import type { Session } from '@dirijen/web-sdk';
import { recipeRunViewExtensionPoint } from '@dirijen/web-sdk/client';
import { renderWithPluginSdk, useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import { PluginErrorBoundary } from '@dirijen/web-sdk/ui';
import type { CoordinationRunHook } from '../coordination/use-coordination-run.ts';

export function RecipeRunViewHost({
  session,
  run,
}: {
  readonly session: Session;
  readonly run: CoordinationRunHook;
}) {
  const contributions = useExtensionContributions(recipeRunViewExtensionPoint);
  const viewerKind =
    typeof run.run?.meta?.['viewerKind'] === 'string' && run.run.meta['viewerKind'].trim() !== ''
      ? run.run.meta['viewerKind'].trim()
      : 'default';
  const snapshot =
    run.rootId === null
      ? null
      : {
          sessionId: session.id,
          rootId: run.rootId,
          run: run.run,
          selfParticipant: run.selfParticipant,
          ...(run.caps !== undefined ? { caps: run.caps } : {}),
          participants: run.participants,
          messages: run.messages,
          stateEntries: run.stateEntries,
          events: run.events,
          headSeq: run.headSeq,
          truncated: run.truncated,
          pendingAnswerCount: run.pendingAnswerCount,
        };
  const context = { sessionId: session.id, run: run.run, snapshot, viewerKind };
  const active = contributions.find((entry) => entry.spec.supports(context));
  if (active === undefined) return null;
  return (
    <div data-ui="recipe-run-view-slot" className="shrink-0 border-b border-border-subtle">
      <PluginErrorBoundary
        pluginId={active.pluginId}
        resetKey={`${active.pluginId}:${active.spec.id}:${run.rootId ?? 'none'}`}
      >
        {renderWithPluginSdk(active.sdk, active.spec.render(context))}
      </PluginErrorBoundary>
    </div>
  );
}
