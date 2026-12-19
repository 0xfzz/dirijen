/**
 * Run tab: master-detail roster tree + participant detail for the active
 * session's coordination run.
 */

import type { CoordParticipantDto } from '@dirijen/web-sdk/client';
import { useContainerSplit } from '@dirijen/web-sdk/client/hooks/use-container-split';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  EmptyState,
  Overridable,
  SearchInput,
  Skeleton,
  StatusDot,
} from '@dirijen/web-sdk/ui';
import { ArrowLeft, Clock, UsersThree, WarningCircle } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
import { setParticipantSelection } from '../lib/participant-hover-store.ts';
import { agentsFocusParticipantSignal } from '../lib/shell-signals.ts';
import { buildParticipantIndex, eventInvolvesParticipant } from './activity-model.ts';
import { participantLabel } from './message-card.tsx';
import { ParticipantDetail } from './participant-detail.tsx';
import { ParticipantTree } from './participant-tree.tsx';
import { coordinationEventFormatterFor } from './registry.ts';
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
}

export function RunView({
  run,
  sessionId,
  sessionTitle,
  onOpenSession,
  onOpenSplit,
  onOpenDiffParticipant,
  onOpenInbox,
  onSelectParticipant,
}: RunViewProps) {
  const INSPECTOR_SPLIT_MIN_WIDTH = 520;
  const { ref: containerRef, wide: splitWide } = useContainerSplit(INSPECTOR_SPLIT_MIN_WIDTH);
  const narrowLayout = !splitWide;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [narrowDetail, setNarrowDetail] = useState(false);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    void sessionId;
    setSelectedId(null);
    setNarrowDetail(false);
  }, [sessionId]);

  const filteredParticipants = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (query === '') return run.participants;
    return run.participants.filter((participant) => {
      const label = `${participant.name ?? ''} ${participant.role} ${participant.state}`.toLowerCase();
      return label.includes(query);
    });
  }, [filter, run.participants]);

  const defaultSelection = useMemo(() => {
    const selfId = run.selfParticipant?.id;
    const active = run.participants.find(
      (participant) =>
        participant.id !== selfId &&
        (participant.state === 'running' ||
          participant.state === 'blocked' ||
          participant.state === 'waiting'),
    );
    const queued = run.participants.find(
      (participant) => participant.id !== selfId && participant.state === 'queued',
    );
    const other = run.participants.find((participant) => participant.id !== selfId);
    return active?.id ?? queued?.id ?? other?.id ?? selfId ?? null;
  }, [run.participants, run.selfParticipant]);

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
      if (narrowLayout) setNarrowDetail(true);
    }
    return agentsFocusParticipantSignal.subscribe((participantId) => {
      if (!run.participants.some((participant) => participant.id === participantId)) return;
      setSelectedId(participantId);
      if (narrowLayout) setNarrowDetail(true);
    });
  }, [narrowLayout, run.participants]);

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
  const needsYou = useMemo(
    () =>
      run.messages.filter(
        (message) =>
          (message.kind === 'question' || message.kind === 'escalation') &&
          (message.status === 'pending' || message.status === 'delivered'),
      ),
    [run.messages],
  );
  const byAddress = useMemo(
    () => new Map(run.participants.map((participant) => [participant.address, participant])),
    [run.participants],
  );
  const formatterFor = (type: string) => coordinationEventFormatterFor(type);

  const selfId = run.selfParticipant?.id;
  const runningCount = run.participants.filter(
    (participant) => participant.id !== selfId && participant.state === 'running',
  ).length;
  const blockedCount = run.participants.filter(
    (participant) => participant.id !== selfId && participant.state === 'blocked',
  ).length;

  const selectParticipant = (id: string): void => {
    setSelectedId(id);
    if (narrowLayout) setNarrowDetail(true);
    onSelectParticipant?.(id);
  };

  const treeColumn = (
    <div className="flex min-h-0 flex-col border-b border-border @[36rem]/inspector:border-r @[36rem]/inspector:border-b-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2">
        <span className="text-ui-2xs font-semibold tracking-wider text-muted-foreground uppercase">
          {`AGENTS · ${run.participants.length}`}
        </span>
        {runningCount > 0 ? (
          <span className="inline-flex items-center gap-1 text-ui-2xs text-info">
            <StatusDot tone="info" size="xs" />
            {`${runningCount} running`}
          </span>
        ) : null}
        {blockedCount > 0 ? (
          <span className="inline-flex items-center gap-1 text-ui-2xs text-warning">
            <StatusDot tone="warning" size="xs" />
            {`${blockedCount} blocked`}
          </span>
        ) : null}
      </div>
      {needsYou.length > 0 ? (
        <div
          data-ui="coordination-needs-you-strip"
          className="mx-2 mb-2 flex flex-col gap-1.5 rounded-md border border-warning-border bg-warning-soft px-2 py-1.5 text-ui-xs"
        >
          <div className="flex items-center gap-1.5">
            <WarningCircle size={13} className="shrink-0 text-warning" aria-hidden="true" />
            <span className="shrink-0 font-semibold text-foreground">Needs you</span>
            <Badge variant="warning-subtle" size="sm" className="shrink-0">
              {needsYou.length}
            </Badge>
          </div>
          <span className="min-w-0 truncate text-ui-2xs text-muted-foreground">
            {`${participantLabel(needsYou[0]?.from ?? '', byAddress)}: ${needsYou[0]?.body ?? ''}`}
          </span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={onOpenInbox}
            className="w-full justify-center whitespace-nowrap"
          >
            Answer in Inbox
          </Button>
        </div>
      ) : null}
      {run.participants.length > 4 ? (
        <div className="px-2 pb-2">
          <SearchInput
            aria-label="Filter roster"
            value={filter}
            onValueChange={setFilter}
            placeholder="Filter agents…"
            wrapperClassName="w-full"
            className="h-7 text-ui-xs"
          />
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {filteredParticipants.length === 0 ? (
          <EmptyState
            variant="list"
            title={
              run.participants.length === 0 ? 'No participants yet' : 'No participants match this filter'
            }
            {...(run.participants.length === 0
              ? {
                  hint: 'Mention an agent in the composer; the coordinator prepares it via the dirijen-agent CLI.',
                }
              : {})}
          />
        ) : (
          <ParticipantTree
            participants={filteredParticipants}
            messages={run.messages}
            selfParticipant={run.selfParticipant}
            selectedId={selectedId}
            onSelect={selectParticipant}
            onOpenSession={onOpenSession}
            onOpenSplit={onOpenSplit}
            rootLabel={sessionTitle}
          />
        )}
      </div>
    </div>
  );

  const detailColumn =
    selected === null ? (
      <EmptyState
        variant="list"
        title="Select a participant"
        hint="Pick an agent in the tree to see lifecycle details."
      />
    ) : (
      <Overridable
        id="inspector.agents.detail"
        props={{ participant: selected, run }}
        fallback={() => (
          <ParticipantDetail
            key={selected.id}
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
        )}
      />
    );

  let content: React.ReactNode;
  if (run.rootId === null && run.hasLoaded) {
    content = (
      <div className="flex min-h-0 flex-1 flex-col" data-ui="coordination-run-empty">
        <EmptyState
          icon={<UsersThree size={22} aria-hidden="true" />}
          title="No coordination run yet"
          hint="Mention a catalog agent or session in the composer to delegate work. Your coordinator will prepare it with the dirijen-agent skill."
        />
      </div>
    );
  } else if (run.loading && !run.hasLoaded) {
    content = (
      <div className="space-y-2 p-3" data-ui="coordination-run-loading">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  } else if (run.error !== null && (!run.hasLoaded || run.participants.length === 0)) {
    content = (
      <div className="p-3" data-ui="coordination-run-error">
        <Alert variant="destructive">
          <WarningCircle size={13} aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>{run.error}</span>
            <Button type="button" size="xs" variant="outline" onClick={() => void run.refresh()}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      </div>
    );
  } else if (narrowLayout) {
    content =
      narrowDetail && selected !== null ? (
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
          <div className="min-h-0 flex-1 overflow-y-auto">{detailColumn}</div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{treeColumn}</div>
      );
  } else {
    content = (
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(11.5rem,13.75rem)_minmax(0,1fr)] overflow-hidden">
        {treeColumn}
        <div className="min-h-0 overflow-y-auto">{detailColumn}</div>
      </div>
    );
  }

  const totalTurns = useMemo(
    () => run.participants.reduce((acc, item) => acc + item.turnCount, 0),
    [run.participants],
  );
  const runMetadataStrip =
    run.rootId !== null && (run.run !== null || run.caps?.maxTotalTurns !== undefined) ? (
      <div
        data-ui="coordination-run-summary"
        className="flex items-center justify-between gap-2 border-b border-border bg-card/30 px-3 py-1.5 text-ui-xs"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {run.run?.kind !== undefined ? (
            <Badge variant="secondary" size="sm" className="shrink-0 text-ui-2xs">
              {run.run.kind}
            </Badge>
          ) : null}
          <span className="min-w-0 truncate font-medium text-foreground">
            {run.run?.title?.trim() || sessionTitle?.trim() || 'Active coordination run'}
          </span>
          {run.run !== null ? (
            <Badge variant="outline" size="sm" className="shrink-0 text-ui-2xs">
              {run.run.state}
            </Badge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2 text-ui-2xs text-muted-foreground">
          {run.caps?.maxTotalTurns !== undefined ? (
            <span className="tabular-nums">{`Turns ${totalTurns}/${run.caps.maxTotalTurns}`}</span>
          ) : totalTurns > 0 ? (
            <span className="tabular-nums">{`Turns ${totalTurns}`}</span>
          ) : null}
          {run.run?.deadlineAt != null ? (
            <span className="inline-flex items-center gap-1 tabular-nums">
              <Clock size={11} aria-hidden="true" />
              {`Due ${new Date(run.run.deadlineAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}
            </span>
          ) : null}
        </div>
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
          fallback={runMetadataStrip}
        />
      ) : (
        runMetadataStrip
      )}
      {content}
    </div>
  );
}
