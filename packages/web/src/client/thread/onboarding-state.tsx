import type { AdapterSummary, Session } from '../../shared/api.ts';
import { ArrowsClockwise, ChatCircleDots, Plus } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { EmptyState } from './empty-state.tsx';

/**
 * The first-run state (PLAN §7, `14-open-questions.md` #7).
 *
 * Zero adapters, or zero sessions, is a first-class screen — never a blank
 * panel. W5 adds the new-conversation form; here the screen explains where the
 * user is and offers the two things that make sense without it: create the first
 * conversation (a callback W5 will fill in) and refresh discovery.
 */
export interface OnboardingProps {
  adapters: readonly AdapterSummary[];
  sessions: readonly Session[];
  refreshing: boolean;
  onRefresh: () => void;
  /** W5's new-conversation entry point. W3 leaves it unwired. */
  onCreate?: (() => void) | undefined;
}

export function OnboardingState({
  adapters,
  sessions,
  refreshing,
  onRefresh,
  onCreate,
}: OnboardingProps) {
  if (adapters.length === 0) {
    return (
      <EmptyState
        icon={<ArrowsClockwise size={28} aria-hidden="true" />}
        title="No harnesses yet"
        hint="A harness is a coding agent — Claude, Codex, Gemini, opencode. Install and log into one, then refresh. Dirijen will list it here automatically."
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
                {adapter.tier === 'T0' ? null : <span className="text-muted-foreground">· {adapter.tier}</span>}
              </Badge>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {onCreate === undefined ? null : (
              <Button type="button" onClick={onCreate}>
                <Plus size={15} aria-hidden="true" />
                New conversation
              </Button>
            )}
            <Button type="button" variant="ghost" onClick={onRefresh} disabled={refreshing}>
              <ArrowsClockwise size={15} aria-hidden="true" />
              Refresh
            </Button>
          </div>
          {sessions.length === 0 ? (
            <p className="text-ui-2xs text-muted-foreground">
              No conversations yet.
            </p>
          ) : null}
        </div>
      }
    />
  );
}
