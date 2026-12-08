import type { AttentionRequest, Session, Workspace } from '@dirijen/web-sdk';
import {
  Button,
  EmptyState,
  type FactItem,
  FactList,
  InspectorSection,
  ScrollArea,
} from '@dirijen/web-sdk/ui';
import { ShieldCheck, SlidersHorizontal } from '@phosphor-icons/react';
import { useApp } from '../hooks/app-context.tsx';
import {
  formatGitBranchLabel,
  formatGitStatusTokens,
  useSessionGitContext,
} from '../hooks/use-git-context.ts';
import { declaredDefaultMode, liveModeLabel, liveModelLabel } from '../lib/live-values.ts';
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
}

/**
 * Inspector Overview panel: displays active session facts, waiting attention
 * requests, adapter slash commands, export actions, and policy entry point.
 */
export function OverviewPanel({ session, workspace, waiting, onOpenPolicy }: OverviewPanelProps) {
  const { client } = useApp();
  const { adapter } = useAdapterInfo(client, session?.adapterId);
  const { gitContext } = useSessionGitContext(session);

  if (session === undefined) {
    return (
      <div className="flex h-full items-center justify-center overflow-y-auto p-4">
        <EmptyState
          size="compact"
          surface="card"
          icon={<SlidersHorizontal size={18} aria-hidden="true" />}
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
    { label: 'Adapter', value: session.adapterId },
    { label: 'State', value: sessionStateLabel(session.state), mono: false },
    { label: 'Model', value: liveModelLabel(session) },
    { label: 'Mode', value: liveModeLabel(session, declaredDefaultMode(session.availableModes)) },
    { label: 'Workspace', value: workspace?.name ?? session.workspaceId, mono: false },
    { label: 'Folder', value: session.cwd, copyable: true },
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
