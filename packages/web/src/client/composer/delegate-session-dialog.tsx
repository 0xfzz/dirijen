import type { PromptReference, Session } from '@dirijen/web-sdk';
import type { CoordinationApi, CoordParticipantDto, SessionApi } from '@dirijen/web-sdk/client';
import { describeError } from '@dirijen/web-sdk/client';
import { useAsyncResource } from '@dirijen/web-sdk/client/hooks';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  ListFrame,
  Overridable,
  SearchInput,
} from '@dirijen/web-sdk/ui';
import { folderName, formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { UserSwitch } from '@phosphor-icons/react';
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { HarnessGlyph } from '../lib/harness-meta.tsx';
import { buildSessionAttachReference } from './mention-sources.ts';

export type DelegateSessionDialogClient = {
  readonly sessions?: SessionApi['sessions'] | undefined;
  readonly coordinationParticipants?: CoordinationApi['coordinationParticipants'] | undefined;
};

interface DelegateResourceData {
  readonly sessions: readonly Session[];
  readonly participants: readonly CoordParticipantDto[];
}

const EMPTY_DELEGATE_DATA: DelegateResourceData = { sessions: [], participants: [] };

export interface DelegateSessionCandidate {
  readonly session: Session;
  readonly title: string;
  readonly attached: boolean;
  readonly otherRun: boolean;
  readonly current: boolean;
  readonly disabled: boolean;
  readonly reason?: string | undefined;
}

export interface DelegateSessionDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly client: DelegateSessionDialogClient;
  readonly activeSession?: Session | undefined;
  readonly onAddReference: (reference: PromptReference) => void;
}

/** Pure candidate/disabled-state derivation shared by the picker and tests. */
export function buildDelegateSessionCandidates({
  sessions,
  participants,
  activeSessionId,
}: {
  readonly sessions: readonly Session[];
  readonly participants: readonly CoordParticipantDto[];
  readonly activeSessionId?: string | undefined;
}): DelegateSessionCandidate[] {
  const activeId = activeSessionId;
  const selfParticipant =
    activeId === undefined ? undefined : participants.find((entry) => entry.sessionId === activeId);
  const activeRootId = selfParticipant?.rootId;
  return [...sessions]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((session) => {
      const title = session.title?.trim() || session.id;
      const participant = participants.find((entry) => entry.sessionId === session.id);
      const current = activeId !== undefined && session.id === activeId;
      const attached =
        participant !== undefined &&
        activeRootId !== undefined &&
        participant.rootId === activeRootId &&
        !current;
      const otherRun = participant !== undefined && !attached && !current;
      const disabled = current || otherRun;
      return {
        session,
        title,
        attached,
        otherRun,
        current,
        disabled,
        ...(current ? { reason: 'Current chat' } : otherRun ? { reason: 'Already part of another run' } : {}),
      };
    });
}

/** Pure text filter used by the delegate picker and its tests. */
export function filterDelegateSessionCandidates(
  candidates: readonly DelegateSessionCandidate[],
  query: string,
): DelegateSessionCandidate[] {
  const terms = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term !== '');
  if (terms.length === 0) return [...candidates];
  return candidates.filter((candidate) => {
    const haystack = [
      candidate.title,
      candidate.session.id,
      candidate.session.adapterId,
      candidate.session.cwd ?? '',
      candidate.reason ?? '',
    ]
      .join(' ')
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

function DelegateSessionPanel({
  client,
  activeSession,
  open,
  onAddReference,
  onSelectDone,
}: {
  readonly client: DelegateSessionDialogClient;
  readonly activeSession?: Session | undefined;
  readonly open: boolean;
  readonly onAddReference: (reference: PromptReference) => void;
  readonly onSelectDone: () => void;
}) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const resource = useAsyncResource<DelegateResourceData>({
    enabled: open,
    deps: [client],
    initialData: EMPTY_DELEGATE_DATA,
    resetOnError: true,
    onStart: () => {
      setQuery('');
      setActiveIndex(0);
    },
    formatError: (caught) => describeError(caught, 'Could not load sessions.'),
    load: async () => {
      const loadSessions: Promise<readonly Session[]> =
        client.sessions !== undefined ? client.sessions({ archived: false }) : Promise.resolve([]);
      const loadParticipants: Promise<{ readonly participants: readonly CoordParticipantDto[] }> =
        client.coordinationParticipants !== undefined
          ? client.coordinationParticipants().catch(() => ({ participants: [] }))
          : Promise.resolve({ participants: [] });
      const [loadedSessions, loadedParticipants] = await Promise.all([loadSessions, loadParticipants]);
      return { sessions: loadedSessions, participants: loadedParticipants.participants };
    },
  });
  const sessions = resource.data?.sessions ?? EMPTY_DELEGATE_DATA.sessions;
  const participants = resource.data?.participants ?? EMPTY_DELEGATE_DATA.participants;
  const loading = resource.loading;
  const error = resource.error;

  const candidates = useMemo(
    () =>
      filterDelegateSessionCandidates(
        buildDelegateSessionCandidates({
          sessions,
          participants,
          ...(activeSession !== undefined ? { activeSessionId: activeSession.id } : {}),
        }),
        query,
      ),
    [activeSession, participants, query, sessions],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset active option when results change
  useEffect(() => {
    setActiveIndex(0);
  }, [candidates.length, query]);

  useEffect(() => {
    if (activeIndex >= candidates.length) setActiveIndex(Math.max(0, candidates.length - 1));
  }, [activeIndex, candidates.length]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll active option into view
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const choose = (candidate: DelegateSessionCandidate | undefined): void => {
    if (candidate === undefined || candidate.disabled) return;
    const reference = buildSessionAttachReference(candidate.session);
    if (reference === null) return;
    onAddReference(reference);
    onSelectDone();
  };

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Home' && candidates.length > 0) {
      event.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (event.key === 'End' && candidates.length > 0) {
      event.preventDefault();
      setActiveIndex(candidates.length - 1);
      return;
    }
    if (event.key === 'ArrowDown' && candidates.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => Math.min(candidates.length - 1, prev + 1));
      return;
    }
    if (event.key === 'ArrowUp' && candidates.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => Math.max(0, prev - 1));
      return;
    }
    if (event.key === 'Enter') {
      const candidate = candidates[activeIndex];
      if (candidate !== undefined) {
        event.preventDefault();
        choose(candidate);
      }
    }
  };

  return (
    <div className="space-y-2.5">
      <SearchInput
        autoFocus
        role="combobox"
        aria-expanded={open}
        value={query}
        onValueChange={setQuery}
        onKeyDown={handleSearchKeyDown}
        placeholder="Search sessions to delegate to…"
        aria-label="Search sessions to delegate to"
        aria-autocomplete="list"
        aria-controls="delegate-session-listbox"
        aria-activedescendant={
          candidates[activeIndex] !== undefined
            ? `delegate-session-option-${candidates[activeIndex].session.id}`
            : undefined
        }
        clearLabel="Clear session search"
        className="h-8 text-ui-xs touch-or-compact:text-ui-xl"
      />

      <div
        ref={listRef}
        aria-live="polite"
        className="max-h-72 overflow-y-auto overscroll-contain rounded-lg border border-border bg-background/60"
      >
        {loading && candidates.length === 0 ? (
          <div className="px-3 py-4 text-center text-ui-xs text-muted-foreground">Loading sessions…</div>
        ) : error !== null ? (
          <Alert variant="destructive" className="py-2">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-ui-xs text-destructive">
              <span className="min-w-0 flex-1 break-words">{error}</span>
              <Button type="button" variant="outline" size="xs" onClick={resource.retry}>
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        ) : candidates.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-3 py-5 text-center text-ui-xs text-muted-foreground">
            <UserSwitch size={18} aria-hidden="true" />
            <span>
              {sessions.length === 0
                ? 'No sessions available to delegate to.'
                : 'No matching sessions found.'}
            </span>
          </div>
        ) : (
          <ListFrame
            variant="bare"
            id="delegate-session-listbox"
            role="listbox"
            aria-label="Sessions to delegate to"
          >
            {candidates.map((candidate, index) => {
              const active = index === activeIndex;
              const folder = candidate.session.cwd ? folderName(candidate.session.cwd) : '';
              const age = formatRelativeTime(candidate.session.updatedAt);
              return (
                <Button
                  key={candidate.session.id}
                  id={`delegate-session-option-${candidate.session.id}`}
                  type="button"
                  variant="ghost"
                  size="sm"
                  role="option"
                  aria-selected={active}
                  aria-disabled={candidate.disabled || undefined}
                  disabled={candidate.disabled}
                  data-active={active ? 'true' : undefined}
                  data-ui="delegate-session-option"
                  onMouseMove={() => {
                    if (!active) setActiveIndex(index);
                  }}
                  onClick={() => choose(candidate)}
                  className={cn(
                    'h-auto w-full items-center justify-between gap-2 rounded-none px-2.5 py-2 text-left font-normal whitespace-normal hover:bg-accent/50',
                    active ? 'bg-accent/50' : '',
                    candidate.disabled ? 'opacity-60' : '',
                  )}
                >
                  <span className="flex min-w-0 flex-1 items-start gap-2">
                    <HarnessGlyph
                      adapterId={candidate.session.adapterId}
                      size={15}
                      className="mt-0.5 shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-ui-xs font-medium text-foreground">
                        {candidate.title}
                      </span>
                      <span className="block truncate text-ui-xs text-muted-foreground">
                        {[folder, age].filter(Boolean).join(' · ') || candidate.session.id}
                      </span>
                      {candidate.disabled && candidate.reason !== undefined ? (
                        <span className="block truncate text-ui-xs text-warning">{candidate.reason}</span>
                      ) : null}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <span className="flex shrink-0 items-center gap-1">
                      {candidate.attached ? (
                        <Badge variant="outline" size="sm" className="text-ui-xs">
                          Attached
                        </Badge>
                      ) : null}
                      {candidate.otherRun ? (
                        <Badge variant="outline" size="sm" className="text-ui-xs text-warning">
                          Other run
                        </Badge>
                      ) : null}
                      {candidate.current ? (
                        <Badge variant="outline" size="sm" className="text-ui-xs text-muted-foreground">
                          Current chat
                        </Badge>
                      ) : null}
                    </span>
                    <span className="max-w-28 truncate text-ui-xs text-muted-foreground">
                      {candidate.session.adapterId}
                    </span>
                  </span>
                </Button>
              );
            })}
          </ListFrame>
        )}
      </div>
    </div>
  );
}

/**
 * Dedicated session-attach picker opened from the composer `+` menu. Selecting
 * an eligible session appends its agent-session PromptReference directly.
 */
export function DelegateSessionDialog({
  open,
  onOpenChange,
  client,
  activeSession,
  onAddReference,
}: DelegateSessionDialogProps) {
  return (
    <Overridable
      id="dialog.delegateSession"
      props={{ open, onOpenChange, client, activeSession, onAddReference }}
      fallback={() => (
        <Dialog open={open} onOpenChange={onOpenChange} aria-label="Delegate to session">
          <DialogHeader>
            <DialogTitle className="flex-1">Delegate to session</DialogTitle>
            <DialogClose label="Close delegate to session" onClick={() => onOpenChange(false)} />
          </DialogHeader>
          <DialogDescription className="sr-only">
            Choose an existing session to attach as a delegation target reference in the composer.
          </DialogDescription>
          <DialogBody className="space-y-2.5">
            <DelegateSessionPanel
              client={client}
              activeSession={activeSession}
              open={open}
              onAddReference={onAddReference}
              onSelectDone={() => onOpenChange(false)}
            />
          </DialogBody>
        </Dialog>
      )}
    />
  );
}
