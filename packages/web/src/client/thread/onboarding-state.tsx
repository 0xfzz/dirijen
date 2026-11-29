import { ArrowSquareIn, ArrowsClockwise, ChatCircleDots, Plus } from '@phosphor-icons/react';
import { useState } from 'react';
import { EmptyState } from '@/components/empty-state.tsx';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import type { AdapterSummary, Session } from '../../shared/api.ts';
import { NewSessionDialog } from './new-session-dialog.tsx';

export interface OnboardingProps {
  adapters: readonly AdapterSummary[];
  sessions: readonly Session[];
  refreshing: boolean;
  onRefresh: () => void;
  /** Optional override: let the caller drive the new-conversation form. */
  onCreate?: (() => void) | undefined;
  /** Optional override: let the caller open the import tab. */
  onImport?: (() => void) | undefined;
  /** Called with the session the form just created or imported. */
  onSessionCreated?: ((session: Session) => void) | undefined;
}

/**
 * First-run and no-selection state: calm centered launchpad with available
 * harnesses, "New conversation", and "Import existing".
 */
export function OnboardingState({
  adapters,
  sessions,
  refreshing,
  onRefresh,
  onCreate,
  onImport,
  onSessionCreated,
}: OnboardingProps) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogTab, setDialogTab] = useState<'create' | 'import'>('create');

  if (adapters.length === 0) {
    return (
      <EmptyState
        icon={<ArrowsClockwise size={22} aria-hidden="true" />}
        title="No harnesses detected"
        hint="Install and sign in to a coding agent (Claude, Codex, Gemini, or OpenCode), then refresh to list it here."
        action={
          <Button type="button" variant="outline" onClick={onRefresh} disabled={refreshing}>
            <ArrowsClockwise size={15} aria-hidden="true" />
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </Button>
        }
      />
    );
  }

  return (
    <>
      <EmptyState
        icon={<ChatCircleDots size={22} aria-hidden="true" />}
        title={sessions.length === 0 ? 'Start your first conversation' : 'Select or start a conversation'}
        hint="Choose a harness and working folder to start a new thread, or import an existing session from disk."
        action={
          <div className="flex flex-col items-center gap-4">
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {adapters.map((adapter) => (
                <Badge key={adapter.id} variant="secondary" className="gap-1">
                  {adapter.name}
                  {adapter.tier === 'T0' ? null : (
                    <span className="text-muted-foreground">· {adapter.tier}</span>
                  )}
                </Badge>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button
                type="button"
                onClick={() => {
                  if (onCreate !== undefined) onCreate();
                  else {
                    setDialogTab('create');
                    setDialogOpen(true);
                  }
                }}
              >
                <Plus size={15} aria-hidden="true" />
                New conversation
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  if (onImport !== undefined) onImport();
                  else {
                    setDialogTab('import');
                    setDialogOpen(true);
                  }
                }}
              >
                <ArrowSquareIn size={15} aria-hidden="true" />
                Import existing
              </Button>
              <Button type="button" variant="ghost" onClick={onRefresh} disabled={refreshing}>
                <ArrowsClockwise size={15} aria-hidden="true" />
                Refresh
              </Button>
            </div>
          </div>
        }
      />

      <NewSessionDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onCreated={onSessionCreated}
        initialTab={dialogTab}
      />
    </>
  );
}
