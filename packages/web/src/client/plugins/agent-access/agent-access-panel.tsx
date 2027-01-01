import type { PluginAgentToolPluginDto, PluginAutoMode } from '@dirijen/web-sdk/contracts';
import {
  Alert,
  AlertDescription,
  Badge,
  defineSurface,
  EmptyState,
  PaneHeading,
  SegmentedControl,
  Skeleton,
} from '@dirijen/web-sdk/ui';
import { UsersThree, WarningCircle } from '@phosphor-icons/react';
import { type AgentAccessApi, type AgentAccessState, useAgentAccess } from './use-agent-access.ts';

const MODE_OPTIONS = [
  { value: 'mention', label: 'Mention', title: 'The agent uses this plugin only when you mention it' },
  { value: 'auto-read', label: 'Auto: read', title: 'The agent may read from this plugin on its own' },
  {
    value: 'auto-write',
    label: 'Auto: read + write',
    title: 'The agent may also make safe changes; deleting still needs a mention',
  },
] as const satisfies readonly { value: PluginAutoMode; label: string; title: string }[];

export interface AgentAccessViewProps {
  readonly state: Pick<AgentAccessState, 'plugins' | 'loading' | 'error' | 'busyId'>;
  readonly onModeChange: (pluginId: string, mode: PluginAutoMode) => void;
}

function PluginAccessRow({
  plugin,
  busy,
  onModeChange,
}: {
  readonly plugin: PluginAgentToolPluginDto;
  readonly busy: boolean;
  readonly onModeChange: (pluginId: string, mode: PluginAutoMode) => void;
}) {
  const mode = plugin.autoMode ?? 'mention';
  const canBeAuto = plugin.agent !== undefined;
  return (
    <li
      data-ui="agent-access-row"
      data-plugin-id={plugin.id}
      className="flex flex-col gap-2 border-b border-border-subtle py-3 last:border-b-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="type-label text-foreground">{plugin.displayName}</p>
          <p className="type-caption text-muted-foreground">
            {canBeAuto ? plugin.agent?.useWhen : 'Declares no job, so it needs a mention.'}
          </p>
        </div>
        {canBeAuto ? (
          <SegmentedControl
            aria-label={`${plugin.displayName} agent access`}
            options={MODE_OPTIONS}
            value={mode}
            disabled={busy}
            onValueChange={(next) => onModeChange(plugin.id, next)}
          />
        ) : (
          <Badge variant="outline">Mention only</Badge>
        )}
      </div>
      {canBeAuto && plugin.agent !== undefined ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {plugin.agent.claims.map((claim) => (
            <Badge key={claim} variant="secondary" mono title="The job this plugin does for an agent">
              {claim}
            </Badge>
          ))}
          {plugin.agent.avoidWhen !== undefined ? (
            <span className="type-caption text-muted-foreground">Not for: {plugin.agent.avoidWhen}</span>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** Presentational list: every state (loading, empty, error, saving) is a prop, so the gallery can show each. */
export function AgentAccessView({ state, onModeChange }: AgentAccessViewProps) {
  return (
    <section data-ui="agent-access" className="flex flex-col gap-3">
      <PaneHeading
        as="h3"
        size="section"
        title="Agent access"
        description="Let an agent use a plugin without you mentioning it. Deleting always needs a mention, and only one Auto plugin can hold a job."
      />
      {state.error !== null ? (
        <Alert variant="destructive" data-testid="agent-access-error">
          <WarningCircle size={15} className="text-destructive" aria-hidden="true" />
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      ) : null}
      {state.loading && state.plugins.length === 0 ? (
        <div className="flex flex-col gap-2" role="status" aria-label="Loading agent access">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : null}
      {!state.loading && state.plugins.length === 0 && state.error === null ? (
        <EmptyState
          className="max-w-none"
          variant="sheet"
          icon={<UsersThree size={20} aria-hidden="true" />}
          title="No plugins offer tools to agents"
          hint="A plugin that registers agent tools appears here."
        />
      ) : null}
      {state.plugins.length > 0 ? (
        <ul className="m-0 flex list-none flex-col p-0">
          {state.plugins.map((plugin) => (
            <PluginAccessRow
              key={plugin.id}
              plugin={plugin}
              busy={state.busyId === plugin.id}
              onModeChange={onModeChange}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

const AgentAccessSurface = defineSurface(
  'settings.plugins.agent-access',
  ({ state }: { readonly state: ReturnType<typeof useAgentAccess> }) => (
    <AgentAccessView state={state} onModeChange={(id, mode) => void state.setMode(id, mode)} />
  ),
);

/** Settings → Plugins → Agent access. Renders nothing on a host without Auto mode. */
export function PluginAgentAccess({ api }: { readonly api: AgentAccessApi }) {
  const state = useAgentAccess(api);
  if (api.agentToolsPlugins === undefined || api.setAgentMode === undefined) return null;
  return <AgentAccessSurface state={state} />;
}
