import { inspectorPanelExtensionPoint } from '@dirijen/web-sdk/client';
import { renderWithPluginSdk, useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import { PluginErrorBoundary, ScrollArea, Skeleton } from '@dirijen/web-sdk/ui';
import { FolderOpen, GitDiff, Info, SlidersHorizontal, Terminal, UsersThree } from '@phosphor-icons/react';
import { lazy, Suspense, useMemo } from 'react';
import { openFileSignal, openGitDiffSignal } from '../lib/shell-signals.ts';
import { InspectorNoSessionState } from './inspector-empty-state.tsx';
import { getRightPanelMeta, RIGHT_PANELS, type RightPanelId } from './panel-pins.ts';
import { readPanelSignalSources } from './panel-signals.ts';
import {
  createInspectorPanelRegistry,
  type InspectorPanelPlugin,
  type InspectorPanelRegistry,
  type InspectorPanelRenderContext,
} from './plugin-registry.ts';

const LazyFilesPanel = lazy(() => import('@/files/files-panel.tsx').then((m) => ({ default: m.FilesPanel })));
const LazyGitPanel = lazy(() => import('@/git/git-panel.tsx').then((m) => ({ default: m.GitPanel })));
const LazySessionControls = lazy(() =>
  import('../thread/controls/session-controls.tsx').then((m) => ({ default: m.SessionControls })),
);
const LazyLogsPanel = lazy(() => import('./logs-panel.tsx').then((m) => ({ default: m.LogsPanel })));
const LazyAgentsPanel = lazy(() => import('./agents-panel.tsx').then((m) => ({ default: m.AgentsPanel })));
const LazyOverviewPanel = lazy(() =>
  import('./overview-panel.tsx').then((m) => ({ default: m.OverviewPanel })),
);

const INSPECTOR_LOADING = (
  <div className="space-y-2 p-3" role="status" aria-label="Loading inspector panel">
    <Skeleton className="h-4 w-1/3" />
    <Skeleton className="h-16 w-full" />
  </div>
);

export type { InspectorPanelPlugin, InspectorPanelRegistry, InspectorPanelRenderContext };
export { createInspectorPanelRegistry };

export const defaultInspectorPanels: readonly InspectorPanelPlugin[] = [
  {
    ...getRightPanelMeta('files'),
    wide: true,
    pin: {
      order: 10,
      className: 'inline-flex',
      compactClassName: 'hidden @[420px]/thread:inline-flex',
    },
    signalTargets: [openFileSignal],
    renderIcon: (size) => <FolderOpen size={size} aria-hidden="true" />,
    renderBody: ({ session }) => (
      <Suspense fallback={INSPECTOR_LOADING}>
        <LazyFilesPanel session={session} />
      </Suspense>
    ),
  },
  {
    ...getRightPanelMeta('git'),
    wide: true,
    pin: {
      order: 20,
      className: 'inline-flex',
      compactClassName: 'hidden @[480px]/thread:inline-flex',
    },
    signalTargets: [openGitDiffSignal],
    renderIcon: (size) => <GitDiff size={size} aria-hidden="true" />,
    renderBody: ({ session, open }) => (
      <Suspense fallback={INSPECTOR_LOADING}>
        <LazyGitPanel session={session} active={open} />
      </Suspense>
    ),
  },
  {
    ...getRightPanelMeta('overview'),
    badgeCount: ({ waitingCount }) => waitingCount,
    renderIcon: (size) => <Info size={size} aria-hidden="true" />,
    renderBody: ({ session, workspace, waiting, onOpenPolicy, onClose }) => (
      <Suspense fallback={INSPECTOR_LOADING}>
        <LazyOverviewPanel
          session={session}
          workspace={workspace}
          waiting={waiting}
          onOpenPolicy={onOpenPolicy}
          onClose={onClose}
        />
      </Suspense>
    ),
  },
  {
    ...getRightPanelMeta('tools'),
    renderIcon: (size) => <SlidersHorizontal size={size} aria-hidden="true" />,
    renderBody: ({ client, session, messages }) =>
      session === undefined ? (
        <InspectorNoSessionState
          panelId="tools"
          icon={<SlidersHorizontal size={28} aria-hidden="true" />}
          hint="Select or start a conversation to configure its model, permissions, shell, and tasks."
        />
      ) : (
        <ScrollArea className="h-full">
          <div className="p-3">
            {/* Keyed by session: staged values and refusals belong to one conversation. */}
            <Suspense fallback={INSPECTOR_LOADING}>
              <LazySessionControls key={session.id} client={client} session={session} messages={messages} />
            </Suspense>
          </div>
        </ScrollArea>
      ),
  },
  {
    ...getRightPanelMeta('agents'),
    wide: true,
    badgeCount: ({ coordinationPendingCount }) => coordinationPendingCount ?? 0,
    renderIcon: (size) => <UsersThree size={size} aria-hidden="true" />,
    renderBody: ({ session }) => (
      <Suspense fallback={INSPECTOR_LOADING}>
        <LazyAgentsPanel session={session} />
      </Suspense>
    ),
  },
  {
    ...getRightPanelMeta('logs'),
    renderIcon: (size) => <Terminal size={size} aria-hidden="true" />,
    renderBody: ({ open }) => (
      <Suspense fallback={INSPECTOR_LOADING}>
        <LazyLogsPanel active={open} />
      </Suspense>
    ),
  },
];

const builtinPanelsBySpec = new WeakMap<object, InspectorPanelPlugin<RightPanelId>>();

let builtinInspectorPanelsRegistered = false;
function ensureBuiltinInspectorPanels(): void {
  if (builtinInspectorPanelsRegistered) return;
  builtinInspectorPanelsRegistered = true;
  defaultInspectorPanels.forEach((panel, index) => {
    const spec = {
      id: panel.id,
      title: panel.title,
      description: panel.description,
      sessionOnly: panel.sessionOnly,
      ...(panel.wide !== undefined ? { wide: panel.wide } : {}),
      ...(panel.pin !== undefined ? { pin: panel.pin } : {}),
      ...(panel.signalTargets !== undefined ? { signalTargets: panel.signalTargets } : {}),
      ariaLabel: panel.ariaLabel,
      ...(panel.activeAriaLabel !== undefined ? { activeAriaLabel: panel.activeAriaLabel } : {}),
      order: index,
      priority: 0,
      layer: 'builtin' as const,
      pluginId: 'host',
      ...(panel.badgeCount !== undefined ? { badgeCount: panel.badgeCount } : {}),
      renderIcon: panel.renderIcon,
      renderBody: (ctx: unknown) => panel.renderBody(ctx as InspectorPanelRenderContext),
    };
    builtinPanelsBySpec.set(spec, panel);
    inspectorPanelExtensionPoint.contribute({
      id: panel.id,
      pluginId: 'host',
      layer: 'builtin',
      priority: 0,
      order: index,
      spec,
    });
  });
}

ensureBuiltinInspectorPanels();

export const defaultInspectorPanelRegistry: InspectorPanelRegistry<RightPanelId> =
  createInspectorPanelRegistry<RightPanelId>(defaultInspectorPanels, 'overview');

/** Reactive right-panel registry combining self-hosted built-ins and plugin contributions. */
export function useInspectorPanelRegistry(): InspectorPanelRegistry<RightPanelId> {
  const contributions = useExtensionContributions(inspectorPanelExtensionPoint);

  return useMemo(() => {
    const plugins: InspectorPanelPlugin<RightPanelId>[] = contributions.map((contribution) => {
      const builtin = builtinPanelsBySpec.get(contribution.spec);
      if (builtin !== undefined) return builtin;
      const panel = contribution.spec;
      const signalTargets = readPanelSignalSources(
        (panel as { readonly signalTargets?: unknown }).signalTargets,
      );
      return {
        id: panel.id,
        title: panel.title,
        description: panel.description,
        sessionOnly: panel.sessionOnly ?? false,
        ariaLabel: panel.ariaLabel ?? panel.title,
        ...(panel.activeAriaLabel !== undefined ? { activeAriaLabel: panel.activeAriaLabel } : {}),
        ...(panel.wide !== undefined ? { wide: panel.wide } : {}),
        ...(signalTargets !== undefined ? { signalTargets } : {}),
        ...(panel.badgeCount !== undefined ? { badgeCount: panel.badgeCount } : {}),
        renderIcon: panel.renderIcon,
        renderBody: (ctx) => (
          <PluginErrorBoundary
            pluginId={contribution.pluginId}
            resetKey={`${contribution.pluginId}:${panel.id}`}
          >
            {renderWithPluginSdk(
              contribution.sdk ?? panel.sdk,
              panel.renderBody({
                session: ctx.session,
                workspace: ctx.workspace,
                messages: ctx.messages,
                pending: ctx.pending,
                waiting: ctx.waiting,
                open: ctx.open,
              }),
            )}
          </PluginErrorBoundary>
        ),
      };
    });

    if (plugins.length === 0) return defaultInspectorPanelRegistry;
    return createInspectorPanelRegistry<RightPanelId>(plugins, 'overview');
  }, [contributions]);
}

// Sanity guard: keep panel plugin registration aligned with RIGHT_PANELS policy order.
void RIGHT_PANELS;
