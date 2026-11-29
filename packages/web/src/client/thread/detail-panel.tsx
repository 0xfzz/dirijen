import { ScrollArea } from '@/components/ui/scroll-area.tsx';
import { Separator } from '@/components/ui/separator.tsx';
import { cn } from '@/lib/utils.ts';
import type { AttentionRequest, Session, Workspace } from '../../shared/api.ts';
import { useApp } from '../hooks/app-context.tsx';
import { SessionControls } from './controls/session-controls.tsx';
import { PolicyPanel } from './policy-panel.tsx';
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
 * The detail side panel: the facts behind the open conversation, and every
 * control its harness can honour.
 *
 * The controls read the adapter's declaration and disable-with-a-reason whatever
 * it does not declare (see `controls/capability.ts`), so this panel is also the
 * answer to "what can this harness not do?".
 *
 * The policy panel is global rather than per-session, so it is rendered even with
 * nothing selected — a user whose harness cannot ask still needs to load rules.
 */
export function DetailPanel({ session, workspace, pending }: DetailPanelProps) {
  const { client } = useApp();

  if (session === undefined) {
    return (
      <div className={cn('flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground')}>
        <div className="flex h-14 shrink-0 items-center border-b border-sidebar-border px-3">
          <span className="truncate text-ui-xl font-semibold">Details</span>
        </div>
        <ScrollArea className="min-h-0 flex-1">
          <div className="space-y-3 p-3">
            <p className="text-ui-sm text-muted-foreground">
              Select a conversation to see its details and controls.
            </p>
            <PolicyPanel />
          </div>
        </ScrollArea>
      </div>
    );
  }

  const waiting = pending.filter((request) => request.sessionId === session.id);
  const facts: Array<{ label: string; value: string }> = [
    { label: 'Adapter', value: session.adapterId },
    { label: 'State', value: sessionStateLabel(session.state) },
    { label: 'Model', value: session.model ?? session.activeModel ?? '(harness default)' },
    { label: 'Permission mode', value: session.permissionMode ?? session.modeCurrent ?? '(default)' },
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
                  <li
                    key={request.id}
                    className="rounded-md border border-warning/50 bg-status-warning-soft p-2"
                  >
                    <div className="text-ui-sm font-medium">{request.title}</div>
                    <div className="text-ui-2xs text-muted-foreground">{request.kind}</div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <Separator />

          {/* Keyed by session: staged values and refusals belong to one conversation. */}
          <SessionControls key={session.id} client={client} session={session} />

          <Separator />

          <PolicyPanel sessionId={session.id} />
        </div>
      </ScrollArea>
    </div>
  );
}
