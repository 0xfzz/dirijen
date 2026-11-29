import { ArrowsClockwise, ChatCircleDots, Plus } from '@phosphor-icons/react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import type { AdapterSummary, Session } from '../../shared/api.ts';
import { EmptyState } from './empty-state.tsx';
import { NewSessionDialog } from './new-session-dialog.tsx';

/**
 * The first-run state (PLAN §7, `14-open-questions.md` #7).
 *
 * Zero adapters is a first-class screen — never a blank panel — and it GATES the
 * first conversation: with no harness installed there is nothing a session could
 * run, so the only honest action is to explain that and offer a refresh. The
 * moment one adapter exists, the form opens.
 *
 * `onCreate` stays supported for an embedder that wants to own the dialog, but
 * the default is self-contained: this screen opens the new-conversation form
 * itself, so no prop is required for the product to work.
 */
export interface OnboardingProps {
  adapters: readonly AdapterSummary[];
  sessions: readonly Session[];
  refreshing: boolean;
  onRefresh: () => void;
  /** Optional override: let the caller drive the new-conversation form. */
  onCreate?: (() => void) | undefined;
  /**
   * Called with the session the form just created, so the shell can select it.
   * Without this the user creates a conversation and then has to hunt for it.
   */
  onSessionCreated?: ((session: Session) => void) | undefined;
}

export function OnboardingState({
  adapters,
  sessions,
  refreshing,
  onRefresh,
  onCreate,
  onSessionCreated,
}: OnboardingProps) {
  const [createOpen, setCreateOpen] = useState(false);

  if (adapters.length === 0) {
    return (
      <EmptyState
        icon={<ArrowsClockwise size={28} aria-hidden="true" />}
        title="No harnesses yet"
        hint="A harness is a coding agent — Claude, Codex, Gemini, opencode. Install and log into one, then refresh. Dirijen will list it here automatically. A conversation needs at least one."
        action={
          <Button type="button" variant="outline" onClick={onRefresh} disabled={refreshing}>
            <ArrowsClockwise size={15} aria-hidden="true" />
            {refreshing ? 'Refreshing...' : 'Refresh'}
          </Button>
        }
      />
    );
  }

  return (
    <>
      <EmptyState
        icon={<ChatCircleDots size={28} aria-hidden="true" />}
        title="Start your first conversation"
        hint="Pick a harness and a folder, and Dirijen opens a session. Your conversation and its full event log stay on this machine."
        action={
          <div className="flex flex-col items-center gap-4">
            <div className="flex flex-wrap items-center justify-center gap-2">
              {adapters.map((adapter) => (
                <Badge key={adapter.id} variant="secondary" className="gap-1.5">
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
                  if (onCreate === undefined) setCreateOpen(true);
                  else onCreate();
                }}
              >
                <Plus size={15} aria-hidden="true" />
                New conversation
              </Button>
              <Button type="button" variant="ghost" onClick={onRefresh} disabled={refreshing}>
                <ArrowsClockwise size={15} aria-hidden="true" />
                Refresh
              </Button>
            </div>
            {sessions.length === 0 ? (
              <p className="text-ui-2xs text-muted-foreground">
                No conversations yet. Creating one opens it in the conversation list.
              </p>
            ) : null}
          </div>
        }
      />

      <NewSessionDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={onSessionCreated} />
    </>
  );
}
