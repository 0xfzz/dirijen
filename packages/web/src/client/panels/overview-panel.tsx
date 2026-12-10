import type { AdapterInfo, AttentionRequest, Session, SessionGitContext, Workspace } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import {
  Button,
  EmptyState,
  type FactItem,
  FactList,
  InspectorSection,
  ScrollArea,
} from '@dirijen/web-sdk/ui';
import { folderName } from '@dirijen/web-sdk/ui/format';
import { Info, ShieldCheck } from '@phosphor-icons/react';
import { useApp } from '../hooks/app-context.tsx';
import {
  formatGitBranchLabel,
  formatGitStatusTokens,
  useSessionGitContext,
} from '../hooks/use-git-context.ts';
import { HarnessBadge } from '../lib/harness-meta.tsx';
import { declaredDefaultMode, displayModelName, liveModeLabel, liveModelLabel } from '../lib/live-values.ts';
import { sessionStateLabel } from '../sidebar/session-title.ts';
import { useAdapterInfo } from '../thread/controls/adapter-info.ts';
import { CommandsList } from '../thread/controls/commands-list.tsx';
import { ExportControl } from '../thread/controls/export-control.tsx';
import { McpServersList } from '../thread/controls/mcp-servers-list.tsx';

interface OverviewPanelProps {
  session: Session | undefined;
  workspace: Workspace | undefined;
  waiting: readonly AttentionRequest[];
  onOpenPolicy?: (() => void) | undefined;
  /** Optional injected ports make the panel deterministic in gallery, plugins and tests. */
  client?: Pick<SessionApi, 'mcpServers' | 'exportSession'> | undefined;
  adapter?: AdapterInfo | undefined;
  gitContext?: SessionGitContext | null | undefined;
}

/**
 * Inspector Overview panel: displays active session facts, waiting attention
 * requests, adapter slash commands, export actions, and policy entry point.
 */
export function OverviewPanel({
  session,
  workspace,
  waiting,
  onOpenPolicy,
  client: injectedClient,
  adapter: injectedAdapter,
  gitContext: injectedGitContext,
}: OverviewPanelProps) {
  const { client: liveClient } = useApp();
  const client = injectedClient ?? liveClient;
  const { adapter: liveAdapter } = useAdapterInfo(
    liveClient,
    injectedAdapter === undefined ? session?.adapterId : undefined,
  );
  const adapter = injectedAdapter ?? liveAdapter;
  const { gitContext: liveGitContext } = useSessionGitContext(
    injectedGitContext === undefined ? session : undefined,
  );
  const gitContext = injectedGitContext === undefined ? liveGitContext : (injectedGitContext ?? undefined);

  if (session === undefined) {
    return (
      <div className="flex h-full items-center justify-center overflow-y-auto p-4">
        <EmptyState
          size="compact"
          surface="card"
          icon={<Info size={18} aria-hidden="true" />}
          title="No chat selected"
          hint="Select a chat on the left or start a new one to see its details, commands, and policy."
          action={
            onOpenPolicy === undefined ? undefined : (
              <Button type="button" variant="outline" size="sm" onClick={onOpenPolicy} className="gap-1.5">
                <ShieldCheck size={14} aria-hidden="true" />
                <span>Policy rules…</span>
              </Button>
            )
          }
        />
      </div>
    );
  }

  const branchLabel = formatGitBranchLabel(gitContext);
  const gitDetail = formatGitStatusTokens(gitContext).join(' · ');
  const facts: FactItem[] = [
    { label: 'State', value: sessionStateLabel(session.state), mono: false },
    { label: 'Model', value: displayModelName(liveModelLabel(session)) },
    { label: 'Mode', value: liveModeLabel(session, declaredDefaultMode(session.availableModes)) },
    { label: 'Workspace', value: workspace?.name ?? session.workspaceId, mono: false },
    {
      label: 'Folder',
      value: folderName(session.cwd),
      hint: session.cwd,
      copyable: true,
      copyValue: session.cwd,
    },
    ...(gitContext?.repoRoot !== undefined && gitContext.relativeSubdir !== undefined
      ? [
          { label: 'Repo root', value: gitContext.repoRoot, copyable: true },
          { label: 'Subfolder', value: gitContext.relativeSubdir, copyable: true },
        ]
      : []),
    ...(branchLabel !== null
      ? [
          {
            label: 'Branch',
            value: gitDetail === '' ? branchLabel : `${branchLabel} (${gitDetail})`,
            copyable: true,
            copyValue: branchLabel,
          },
        ]
      : []),
    { label: 'Native id', value: session.nativeId ?? 'none yet', copyable: session.nativeId !== null },
  ];

  return (
    <ScrollArea className="h-full">
      <div className="space-y-4 p-3">
        {waiting.length === 0 ? null : (
          <InspectorSection title="Waiting on you">
            <ul className="space-y-2">
              {waiting.map((request) => (
                <li
                  key={request.id}
                  className="rounded-lg border border-warning/50 bg-warning-soft px-3 py-2"
                >
                  <div className="text-ui-sm font-medium text-foreground">{request.title}</div>
                  <div className="text-ui-2xs text-muted-foreground">{request.kind}</div>
                </li>
              ))}
            </ul>
          </InspectorSection>
        )}

        <InspectorSection title="Session">
          <div className="flex items-center gap-2.5 rounded-xl bg-card px-3 py-2">
            <HarnessBadge adapterId={session.adapterId} size="md" showId />
          </div>
          <FactList items={facts} />
        </InspectorSection>

        <CommandsList session={session} adapter={adapter} />

        <McpServersList client={client} session={session} adapter={adapter} variant="panel" />

        <InspectorSection title="Export & Policy">
          <div className="space-y-2">
            <ExportControl client={client} session={session} adapter={adapter} />
            {onOpenPolicy === undefined ? null : (
              <Button type="button" variant="ghost" size="sm" onClick={onOpenPolicy} className="gap-1.5">
                <ShieldCheck size={14} aria-hidden="true" />
                <span>Policy rules…</span>
              </Button>
            )}
          </div>
        </InspectorSection>
      </div>
    </ScrollArea>
  );
}
