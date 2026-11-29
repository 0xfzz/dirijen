import { ShieldWarning, SlidersHorizontal, X } from '@phosphor-icons/react';
import { EmptyState } from '@/components/empty-state.tsx';
import { type FactItem, FactList, InspectorSection } from '@/components/fact-list.tsx';
import { IconButton } from '@/components/icon-button.tsx';
import { Button } from '@/components/ui/button.tsx';
import { ScrollArea } from '@/components/ui/scroll-area.tsx';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs.tsx';
import type { AttentionRequest, Session, Workspace } from '../../shared/api.ts';
import { useApp } from '../hooks/app-context.tsx';
import { useAdapterInfo } from './controls/adapter-info.ts';
import { CommandsList } from './controls/commands-list.tsx';
import { ExportControl } from './controls/export-control.tsx';
import { SessionControls } from './controls/session-controls.tsx';
import { sessionStateLabel } from './session-title.ts';

interface DetailPanelProps {
  session: Session | undefined;
  workspace: Workspace | undefined;
  pending: readonly AttentionRequest[];
  onClose?: (() => void) | undefined;
  onOpenPolicy?: (() => void) | undefined;
}

/**
 * The Inspector side panel: clean Overview (facts, pending requests, commands,
 * quick export) and Tools (harness config, shell/tasks, rollback, import).
 *
 * Collapsed by default on desktop so the conversation stays calm; opens on
 * demand without duplicating composer or header controls.
 */
export function DetailPanel({ session, workspace, pending, onClose, onOpenPolicy }: DetailPanelProps) {
  const { client } = useApp();
  const { adapter } = useAdapterInfo(client, session?.adapterId);

  const header = (
    <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-sidebar-border px-3">
      <span className="truncate text-ui-lg font-semibold">Inspector</span>
      {onClose === undefined ? null : (
        <IconButton label="Close inspector" size="icon-sm" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </IconButton>
      )}
    </div>
  );

  if (session === undefined) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground">
        {header}
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-4">
          <EmptyState
            icon={<SlidersHorizontal size={22} aria-hidden="true" />}
            title="No conversation"
            hint="Select or start a conversation to inspect its metadata, commands, and harness tools."
            action={
              onOpenPolicy === undefined ? undefined : (
                <Button type="button" variant="outline" size="sm" onClick={onOpenPolicy}>
                  <ShieldWarning size={14} aria-hidden="true" />
                  Policy rules…
                </Button>
              )
            }
            className="py-6"
          />
        </div>
      </div>
    );
  }

  const waiting = pending.filter((request) => request.sessionId === session.id);
  const facts: FactItem[] = [
    { label: 'Adapter', value: session.adapterId },
    { label: 'State', value: sessionStateLabel(session.state), mono: false },
    { label: 'Model', value: session.model ?? session.activeModel ?? 'harness default' },
    { label: 'Mode', value: session.permissionMode ?? session.modeCurrent ?? 'default' },
    { label: 'Workspace', value: workspace?.name ?? session.workspaceId, mono: false },
    { label: 'Folder', value: session.cwd },
    { label: 'Native id', value: session.nativeId ?? 'none yet' },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground">
      {header}
      <Tabs defaultValue="overview" className="flex min-h-0 flex-1 flex-col gap-0">
        <div className="shrink-0 border-b border-sidebar-border px-3 py-2">
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="tools">Tools</TabsTrigger>
          </TabsList>
        </div>

        <ScrollArea className="min-h-0 flex-1">
          <TabsContent value="overview" className="space-y-4 p-3">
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

            <CommandsList client={client} session={session} adapter={adapter} />

            <InspectorSection title="Export & Policy">
              <div className="space-y-2">
                <ExportControl client={client} session={session} adapter={adapter} />
                {onOpenPolicy === undefined ? null : (
                  <Button type="button" variant="ghost" size="sm" onClick={onOpenPolicy}>
                    <ShieldWarning size={14} aria-hidden="true" />
                    Policy rules…
                  </Button>
                )}
              </div>
            </InspectorSection>
          </TabsContent>

          <TabsContent value="tools" className="p-3">
            {/* Keyed by session: staged values and refusals belong to one conversation. */}
            <SessionControls key={session.id} client={client} session={session} />
          </TabsContent>
        </ScrollArea>
      </Tabs>
    </div>
  );
}
