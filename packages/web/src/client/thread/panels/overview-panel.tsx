import { ShieldCheck, SlidersHorizontal } from '@phosphor-icons/react';
import { EmptyState } from '@/components/empty-state.tsx';
import { type FactItem, FactList, InspectorSection } from '@/components/fact-list.tsx';
import { Button } from '@/components/ui/button.tsx';
import { ScrollArea } from '@/components/ui/scroll-area.tsx';
import type { AttentionRequest, Session, Workspace } from '../../../shared/api.ts';
import { useApp } from '../../hooks/app-context.tsx';
import { useAdapterInfo } from '../controls/adapter-info.ts';
import { CommandsList } from '../controls/commands-list.tsx';
import { ExportControl } from '../controls/export-control.tsx';
import { McpServersList } from '../controls/mcp-servers-list.tsx';
import { sessionStateLabel } from '../session-title.ts';
import { findSessionSubworkspace } from '../workspace-grouping.ts';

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

  const subworkspace = findSessionSubworkspace(session, workspace);
  const facts: FactItem[] = [
    { label: 'Adapter', value: session.adapterId },
    { label: 'State', value: sessionStateLabel(session.state), mono: false },
    { label: 'Model', value: session.model ?? session.activeModel ?? 'harness default' },
    { label: 'Mode', value: session.permissionMode ?? session.modeCurrent ?? 'default' },
    { label: 'Workspace', value: workspace?.name ?? session.workspaceId, mono: false },
    ...(subworkspace && (subworkspace.kind === 'worktree' || subworkspace.branch)
      ? [
          {
            label: subworkspace.kind === 'worktree' ? 'Worktree' : 'Branch',
            value:
              subworkspace.branch && subworkspace.branch !== subworkspace.name
                ? `${subworkspace.name} (${subworkspace.branch})`
                : (subworkspace.branch ?? subworkspace.name),
            mono: false,
          } satisfies FactItem,
        ]
      : []),
    { label: 'Folder', value: session.cwd, copyable: true },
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
                  className="rounded-lg border border-warning/50 bg-status-warning-soft px-3 py-2"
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
