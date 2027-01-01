/**
 * Run tab: the roster (flat rows in the narrow Agents column, a six-column
 * table when the panel is expanded) plus the selected participant's detail.
 */

import type { CoordParticipantDto } from '@dirijen/web-sdk/client';
import { useContainerSplit } from '@dirijen/web-sdk/client/hooks/use-container-split';
import { Alert, Button, defineSurface, EmptyState, SearchInput } from '@dirijen/web-sdk/ui';
import { ArrowLeft, CircleNotch, MagnifyingGlass, UsersThree, WarningCircle } from '@phosphor-icons/react';
import { type ComponentProps, useEffect, useMemo, useRef, useState } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
import { setParticipantSelection } from '../lib/participant-hover-store.ts';
import { agentsFocusParticipantSignal } from '../lib/shell-signals.ts';
import { COORDINATION_TABLE_MIN_WIDTH } from '../lib/viewport.ts';
import { buildParticipantIndex, eventInvolvesParticipant } from './activity-model.ts';
import { DetachedRunsGate } from './detached/detached-runs-gate.tsx';
import { ParticipantDetail } from './participant-detail.tsx';
import { ParticipantTree } from './participant-tree.tsx';
import { coordinationEventFormatterFor } from './registry.ts';
import { ParticipantTable } from './roster/participant-table.tsx';
import { selectRoster } from './selectors.ts';
import { AgentsTabEmptyState } from './tab-empty-state.tsx';
import type { CoordinationRunHook } from './use-coordination-run.ts';

export interface RunViewProps {
  readonly run: CoordinationRunHook;
  readonly sessionId: string;
  readonly sessionTitle?: string | undefined;
  readonly onOpenSession?: ((sessionId: string) => void) | undefined;
  readonly onOpenSplit?: ((sessionId: string) => void) | undefined;
  readonly onOpenDiffParticipant?: ((participant: CoordParticipantDto) => void) | undefined;
  readonly onOpenInbox: () => void;
  readonly onSelectParticipant?: ((participantId: string) => void) | undefined;
  /** Roster filter lifted to the panel so its header can show the active filter; local when omitted. */
  readonly rosterFilter?: string | undefined;
  readonly onRosterFilterChange?: ((value: string) => void) | undefined;
  /** The search field only opens from the panel's Filter action; the roster stays clean otherwise. */
  readonly filterEditing?: boolean | undefined;
  readonly onFilterEditingChange?: ((open: boolean) => void) | undefined;
}

/** Bordered state card used for the Run tab's empty, loading and error copy. */
const ParticipantDetailSurface = defineSurface(
  'inspector.agents.detail',
  ({
    run: _run,
    ...detail
  }: ComponentProps<typeof ParticipantDetail> & { readonly run: RunViewProps['run'] }) => (
    <ParticipantDetail {...detail} />
  ),
);

export const RunView = defineSurface('agents.run', RunViewView);

function RunViewView({
  run,
  sessionId,
  onOpenSession,
  onOpenSplit,
  onOpenDiffParticipant,
  onOpenInbox,
  onSelectParticipant,
  rosterFilter,
  onRosterFilterChange,
  filterEditing = false,
  onFilterEditingChange,
}: RunViewProps) {
  const { ref: containerRef, wide: splitWide } = useContainerSplit(COORDINATION_TABLE_MIN_WIDTH);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const wideLayout = splitWide;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [narrowDetail, setNarrowDetail] = useState(false);
  const [localFilter, setLocalFilter] = useState('');
  const filter = rosterFilter ?? localFilter;
  const setFilter = onRosterFilterChange ?? setLocalFilter;

  // The menu that opened the field still traps focus for a moment; focus once it has closed.
  useEffect(() => {
    if (!filterEditing) return;
    const timer = window.setTimeout(() => filterInputRef.current?.focus(), 50);
    return () => window.clearTimeout(timer);
  }, [filterEditing]);

  useEffect(() => {
    void sessionId;
    setSelectedId(null);
    setNarrowDetail(false);
  }, [sessionId]);

  const selfId = run.selfParticipant?.id;
  // The viewer's own root row is the session itself, not a roster entry.
  const roster = useMemo(() => selectRoster(run.participants, selfId), [run.participants, selfId]);

  const filteredParticipants = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (query === '') return roster;
    return roster.filter((participant) => {
      const label = `${participant.name ?? ''} ${participant.role} ${participant.state}`.toLowerCase();
      return label.includes(query);
    });
  }, [filter, roster]);

  const defaultSelection = useMemo(() => {
    const active = roster.find(
      (participant) =>
        participant.state === 'running' || participant.state === 'blocked' || participant.state === 'waiting',
    );
    const queued = roster.find((participant) => participant.state === 'queued');
    return active?.id ?? queued?.id ?? roster[0]?.id ?? selfId ?? null;
  }, [roster, selfId]);

  useEffect(() => {
    if (selectedId !== null && run.participants.some((participant) => participant.id === selectedId)) return;
    setSelectedId(defaultSelection);
  }, [defaultSelection, run.participants, selectedId]);

  useEffect(() => {
    setParticipantSelection(selectedId);
  }, [selectedId]);

  useEffect(
    () => () => {
      setParticipantSelection(null);
    },
    [],
  );

  useEffect(() => {
    const pending = agentsFocusParticipantSignal.consumePending();
    if (pending !== null && run.participants.some((participant) => participant.id === pending)) {
      setSelectedId(pending);
      if (!wideLayout) setNarrowDetail(true);
    }
    return agentsFocusParticipantSignal.subscribe((participantId) => {
      if (!run.participants.some((participant) => participant.id === participantId)) return;
      setSelectedId(participantId);
      if (!wideLayout) setNarrowDetail(true);
    });
  }, [wideLayout, run.participants]);

  const participantIndex = useMemo(() => buildParticipantIndex(run.participants), [run.participants]);
  const selected = useMemo(
    () => run.participants.find((participant) => participant.id === selectedId) ?? null,
    [run.participants, selectedId],
  );

  const subjectEvents = useMemo(
    () =>
      selected === null
        ? []
        : run.events.filter((event) => eventInvolvesParticipant(event, selected, participantIndex)),
    [participantIndex, run.events, selected],
  );
  const formatterFor = (type: string) => coordinationEventFormatterFor(type);

  const selectParticipant = (id: string): void => {
    setSelectedId(id);
    if (!wideLayout) setNarrowDetail(true);
    onSelectParticipant?.(id);
  };

  const stopParticipant = (participant: CoordParticipantDto): void => {
    void run.cancelParticipant(participant.id, {});
  };

  const rosterColumn =
    roster.length === 0 ? (
      <AgentsTabEmptyState
        dataUi="coordination-run-no-agents"
        icon={<UsersThree size={18} aria-hidden="true" />}
        title="No agents running"
        hint="Mention an agent in the composer to delegate work."
      />
    ) : filteredParticipants.length === 0 ? (
      <div className="pt-1">
        <EmptyState
          variant="sheet"
          iconTile={false}
          icon={<MagnifyingGlass aria-hidden="true" />}
          title="No matching participants"
          hint="No participants match this filter. Clear the filter to show everyone."
          action={
            <Button type="button" size="xs" variant="outline" onClick={() => setFilter('')}>
              Clear filter
            </Button>
          }
        />
      </div>
    ) : wideLayout ? (
      <ParticipantTable
        participants={filteredParticipants}
        messages={run.messages}
        events={run.events}
        index={participantIndex}
        selectedId={selectedId}
        onSelect={selectParticipant}
        onReply={onOpenInbox}
        onStop={stopParticipant}
      />
    ) : (
      <div className="px-3 pt-3 pb-2">
        <ParticipantTree
          participants={filteredParticipants}
          messages={run.messages}
          selfParticipant={run.selfParticipant}
          selectedId={selectedId}
          onSelect={selectParticipant}
          onOpenSession={onOpenSession}
          onOpenSplit={onOpenSplit}
        />
      </div>
    );

  const rosterFilterField = filterEditing ? (
    <div className="px-3 pt-3 pb-1">
      <SearchInput
        ref={filterInputRef}
        aria-label="Filter agents"
        value={filter}
        onValueChange={setFilter}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onFilterEditingChange?.(false);
        }}
        // A set filter stays applied; the field tucks away so the chip takes over.
        onBlur={() => {
          if (filter.trim() !== '') onFilterEditingChange?.(false);
        }}
        placeholder="Filter agents…"
        wrapperClassName="w-full"
        className="h-7 text-ui-xs"
      />
    </div>
  ) : null;

  const rosterBody = (
    <div className="flex shrink-0 flex-col" data-ui="coordination-roster">
      {rosterFilterField}
      <div>{rosterColumn}</div>
      <DetachedRunsGate sessionId={sessionId} onAdopted={() => void run.refresh()} />
    </div>
  );

  const detailPane =
    selected === null ? null : (
      <ParticipantDetailSurface
        key={selected.id}
        run={run}
        participant={selected}
        workspace={selected.workspace ?? null}
        caps={run.caps}
        participants={run.participants}
        messages={run.messages}
        events={subjectEvents}
        originSessionId={sessionId}
        formatterFor={formatterFor}
        onSendInstruction={run.sendInstruction}
        onReply={run.replyMessage}
        onCancel={(body) => run.cancelParticipant(selected.id, body)}
        onIntegrate={(strategy, opts) => run.integrateParticipant(selected.id, { strategy, ...opts })}
        onFetchDiff={run.fetchParticipantDiff}
        onSelectParticipant={selectParticipant}
        onOpenSession={onOpenSession}
        onOpenSplit={onOpenSplit}
        onOpenDiff={() => onOpenDiffParticipant?.(selected)}
        onOpenInbox={onOpenInbox}
      />
    );

  let content: React.ReactNode;
  if (run.rootId === null && run.hasLoaded) {
    content = (
      <div className="flex min-h-0 flex-1 flex-col" data-ui="coordination-run-empty">
        <AgentsTabEmptyState
          dataUi="coordination-run-none"
          icon={<UsersThree size={18} aria-hidden="true" />}
          title="No coordination run yet"
          hint="Mention a catalog agent or session in the composer to delegate work."
        />
      </div>
    );
  } else if (run.loading && !run.hasLoaded) {
    content = (
      <div className="flex min-h-0 flex-1 flex-col" data-ui="coordination-run-loading">
        <AgentsTabEmptyState
          dataUi="coordination-run-loading-card"
          icon={<CircleNotch size={18} className="animate-spin" aria-hidden="true" />}
          title="Loading agents"
          hint="Reading the agent roster."
        />
      </div>
    );
  } else if (run.error !== null && (!run.hasLoaded || run.participants.length === 0)) {
    content = (
      <div className="flex min-h-0 flex-1 flex-col" data-ui="coordination-run-error">
        <AgentsTabEmptyState
          dataUi="coordination-run-error-card"
          icon={<WarningCircle className="text-destructive" size={18} aria-hidden="true" />}
          title="Could not load agents"
          hint="Retry to load the agent roster."
          action={
            <Button type="button" size="xs" variant="outline" onClick={() => void run.refresh()}>
              Retry
            </Button>
          }
        />
      </div>
    );
  } else if (wideLayout) {
    content = (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {rosterBody}
        {detailPane !== null ? <div className="shrink-0 border-t border-border">{detailPane}</div> : null}
      </div>
    );
  } else if (narrowDetail && selected !== null) {
    content = (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-border px-3 py-1.5">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => setNarrowDetail(false)}
            className="gap-1"
          >
            <ArrowLeft size={12} aria-hidden="true" />
            <span>Roster</span>
          </Button>
          <span className="truncate text-ui-xs text-muted-foreground">
            {selected.name?.trim() || selected.role}
          </span>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{detailPane}</div>
      </div>
    );
  } else {
    content = <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">{rosterBody}</div>;
  }

  const refreshBanner =
    run.error !== null && run.hasLoaded && run.participants.length > 0 ? (
      <div className="px-3 pt-2" data-ui="coordination-refresh-error">
        <Alert variant="warning" className="px-2.5 py-2 text-ui-xs">
          <WarningCircle size={13} aria-hidden="true" />
          <div className="flex min-w-0 flex-1 items-center gap-2 text-ui-xs">
            <span className="min-w-0 flex-1">
              Agent updates are temporarily unavailable. Showing the latest saved run.
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={run.refreshing}
              onClick={() => void run.refresh()}
            >
              Retry
            </Button>
          </div>
        </Alert>
      </div>
    ) : null;

  return (
    <div ref={containerRef} data-ui="coordination-run-view" className="flex min-h-0 flex-1 flex-col">
      {run.run !== null ? (
        <DisplayTarget
          input={{
            id: `coord-run:${run.run.id}`,
            domain: 'coordination.run',
            kind: run.run.kind ?? 'origin',
            surface: 'inspector',
            payload: run.run,
            context: { compact: true },
          }}
          fallback={null}
        />
      ) : null}
      {refreshBanner}
      {content}
    </div>
  );
}
