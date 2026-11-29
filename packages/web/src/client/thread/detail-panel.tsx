import type { AttentionRequest, Session, Workspace } from '../../shared/api.ts';
import { ScrollArea } from '@/components/ui/scroll-area.tsx';
import { Separator } from '@/components/ui/separator.tsx';
import { cn } from '@/lib/utils.ts';
import { sessionStateLabel } from './session-title.ts';

interface DetailPanelProps {
  session: Session | undefined;
  workspace: Workspace | undefined;
  pending: readonly AttentionRequest[];
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-ui-2xs font-medium tracking-wide text-muted-foreground uppercase">{label}</div>
      <div className="truncate font-mono text-ui-sm" title={value}>
        {value}
      </div>
    </div>
  );
}

/**
 * The detail side panel: the facts behind the open conversation.
 *
 * W5 grows this into the controls surface (model/mode/config, fork, compact,
 * rollback, export). W3 shows what is already known without a control to wire.
 */
export function DetailPanel({ session, workspace, pending }: DetailPanelProps) {
  if (session === undefined) {
    return (
      <div className="flex h-full items-center justify-center bg-sidebar p-6 text-center text-ui-sm text-muted-foreground">
        Select a conversation to see its details.
      </div>
    );
  }

  const waiting = pending.filter((request) => request.sessionId === session.id);
  const facts: Array<{ label: string; value: string }> = [
    { label: 'Adapter', value: session.adapterId },
    { label: 'State', value: sessionStateLabel(session.state) },
    { label: 'Model', value: session.model ?? session.activeModel ?? '(harness default)' },
    { label: 'Permission mode', value: session.permissionMode ?? '(default)' },
    { label: 'Workspace', value: workspace?.name ?? session.workspaceId },
    { label: 'Folder', value: session.cwd },
    { label: 'Native id', value: session.nativeId ?? '(none yet)' },
    { label: 'Commands', value: `${session.commands.length}` },
  ];

  return (
    <div className={cn('flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground')}>
      <div className="flex h-14 shrink-0 items-center border-b border-sidebar-border px-3">
        <span className="truncate text-ui-xl font-semibold">Details</span>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-4 p-3">
          <div className="space-y-3">
            {facts.map((fact) => (
              <Fact key={fact.label} label={fact.label} value={fact.value} />
            ))}
          </div>

          <Separator />

          <div className="space-y-2">
            <div className="text-ui-2xs font-medium tracking-wide text-muted-foreground uppercase">
              Waiting on you
            </div>
            {waiting.length === 0 ? (
              <div className="text-ui-sm text-muted-foreground">Nothing pending.</div>
            ) : (
              <ul className="space-y-2">
                {waiting.map((request) => (
                  <li key={request.id} className="rounded-md border border-warning/50 bg-status-warning-soft p-2">
                    <div className="text-ui-sm font-medium">{request.title}</div>
                    <div className="text-ui-2xs text-muted-foreground">{request.kind}</div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {session.commands.length === 0 ? null : (
            <>
              <Separator />
              <div className="space-y-2">
                <div className="text-ui-2xs font-medium tracking-wide text-muted-foreground uppercase">
                  Harness commands
                </div>
                <ul className="space-y-1">
                  {session.commands.map((command) => (
                    <li key={command.name} className="min-w-0">
                      <span className="font-mono text-ui-sm">{command.name}</span>
                      {command.description === undefined ? null : (
                        <span className="text-ui-2xs text-muted-foreground"> — {command.description}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
