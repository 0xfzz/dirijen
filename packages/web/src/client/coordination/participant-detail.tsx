/**
 * Participant detail: lifecycle truth, inline human instruction, pending
 * message cards, report, limits, workspace actions, and cancel confirmation.
 */

import type {
  CoordCapsDto,
  CoordJournalEventDto,
  CoordMessageDto,
  CoordParticipantDto,
  CoordWorkspaceDiffDto,
  CoordWorkspaceDto,
} from '@dirijen/web-sdk/client';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  CopyButton,
  Dialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  FactList,
  Field,
  IconButton,
  Input,
  InspectorSection,
  Label,
  Slot,
  StatusBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  CaretRight,
  ChatCircle,
  Columns,
  DotsThree,
  PaperPlaneRight,
  WarningCircle,
} from '@phosphor-icons/react';
import { useMemo, useState } from 'react';
import { HarnessGlyph } from '../lib/harness-meta.tsx';
import { displayModelName } from '../lib/live-values.ts';
import { modKeyLabel } from '../lib/platform.ts';
import { correlateActivityItems } from './activity-model.ts';
import { ConnectedAgentAvatar, participantAvatarId } from './connected-agent-avatar.tsx';
import { coordinationErrorCopy } from './coordination-target-errors.ts';
import { LifecycleTimeline } from './lifecycle-timeline.tsx';
import { CoordMessageCard } from './message-card.tsx';
import { type CoordinationEventFormatter, participantStateMeta } from './registry.ts';
import { type IntegrateStrategy, WorkspaceSection } from './workspace-section.tsx';

type DetailTab = 'timeline' | 'messages' | 'details';

const DETAIL_TAB_CLASS =
  'h-8 min-h-8 flex-1 rounded-none border-b-2 border-transparent bg-transparent px-2 py-1 text-ui-xs shadow-none hover:bg-muted/30 data-[state=active]:border-brand data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none dark:data-[state=active]:bg-transparent dark:data-[state=active]:ring-0 touch-or-compact:h-10 touch-or-compact:min-h-10';

function descendantCount(participantId: string, participants: readonly CoordParticipantDto[]): number {
  const childrenByParent = new Map<string, CoordParticipantDto[]>();
  for (const participant of participants) {
    if (participant.parentId === null) continue;
    const list = childrenByParent.get(participant.parentId) ?? [];
    list.push(participant);
    childrenByParent.set(participant.parentId, list);
  }
  let count = 0;
  const stack = [...(childrenByParent.get(participantId) ?? [])];
  while (stack.length > 0) {
    const next = stack.pop();
    if (next === undefined) continue;
    if (next.state === 'cancelled' || next.state === 'completed' || next.state === 'failed') continue;
    count += 1;
    stack.push(...(childrenByParent.get(next.id) ?? []));
  }
  return count;
}

function capitalize(value: string): string {
  return value === '' ? value : `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}

export interface ParticipantDetailProps {
  readonly participant: CoordParticipantDto;
  readonly workspace: CoordWorkspaceDto | null;
  readonly caps?: CoordCapsDto | undefined;
  readonly participants: readonly CoordParticipantDto[];
  readonly messages: readonly CoordMessageDto[];
  readonly events: readonly CoordJournalEventDto[];
  readonly originSessionId?: string | undefined;
  readonly formatterFor: (type: string) => CoordinationEventFormatter;
  readonly onSendInstruction?:
    | ((input: {
        readonly to: string;
        readonly fromSessionId?: string;
        readonly rootId?: string;
        readonly kind: 'instruction';
        readonly body: string;
      }) => Promise<void>)
    | undefined;
  readonly onReply?: (
    messageId: string,
    payload: { readonly answer?: string; readonly option?: string; readonly detail?: string },
  ) => Promise<void>;
  readonly onCancel: (body: { readonly reason?: string; readonly cascade?: boolean }) => Promise<void>;
  readonly onIntegrate: (
    strategy: IntegrateStrategy,
    opts: { readonly keepConflict?: boolean; readonly keepWorktree?: boolean; readonly dryRun?: boolean },
  ) => Promise<{
    readonly status: 'integrated' | 'discarded' | 'conflict';
    readonly dryRun?: boolean;
    readonly message?: string;
  }>;
  readonly onFetchDiff?:
    | ((participantId: string, opts?: { readonly stat?: boolean }) => Promise<CoordWorkspaceDiffDto | null>)
    | undefined;
  readonly onSelectParticipant?: ((participantId: string) => void) | undefined;
  readonly onOpenSession?: ((sessionId: string) => void) | undefined;
  readonly onOpenSplit?: ((sessionId: string) => void) | undefined;
  readonly onOpenDiff?: (() => void) | undefined;
  readonly onOpenInbox?: (() => void) | undefined;
}

export function ParticipantDetail({
  participant,
  workspace,
  caps,
  participants,
  messages,
  events,
  originSessionId,
  formatterFor,
  onSendInstruction,
  onReply,
  onCancel,
  onIntegrate,
  onFetchDiff,
  onSelectParticipant,
  onOpenSession,
  onOpenSplit,
  onOpenDiff,
  onOpenInbox,
}: ParticipantDetailProps) {
  const compact = useCompactViewport();
  const meta = participantStateMeta(participant.state);
  const label = participant.name?.trim() || participant.role;
  const cancellable =
    participant.state !== 'completed' && participant.state !== 'failed' && participant.state !== 'cancelled';
  const isTerminal = !cancellable;
  const canSend = participant.sessionId !== null && onSendInstruction !== undefined;
  const workspaceResolved = workspace ?? participant.workspace ?? null;
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [instruction, setInstruction] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelCascade, setCancelCascade] = useState(true);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<DetailTab>('timeline');

  const byId = useMemo(() => new Map(participants.map((entry) => [entry.id, entry])), [participants]);
  const byAddress = useMemo(
    () => new Map(participants.map((entry) => [entry.address, entry])),
    [participants],
  );
  const needsReplyMessages = useMemo(
    () =>
      messages
        .filter(
          (message) =>
            (message.from === participant.address || message.to === participant.address) &&
            (message.kind === 'question' || message.kind === 'escalation') &&
            (message.status === 'pending' || message.status === 'delivered'),
        )
        .sort((a, b) => a.createdAt - b.createdAt),
    [messages, participant.address],
  );
  const conversationMessages = useMemo(() => {
    const pendingIds = new Set(needsReplyMessages.map((message) => message.id));
    return messages
      .filter(
        (message) =>
          message.kind !== 'report' &&
          !pendingIds.has(message.id) &&
          (message.from === participant.address || message.to === participant.address),
      )
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [messages, needsReplyMessages, participant.address]);
  const timelineCount = useMemo(
    () => correlateActivityItems(events, participants, messages, { formatterFor }).length,
    [events, formatterFor, messages, participants],
  );
  const descendants = descendantCount(participant.id, participants);
  const showMenu = cancellable || (isTerminal && canSend);

  const sendInstruction = async (): Promise<void> => {
    if (!canSend || instruction.trim() === '' || onSendInstruction === undefined) return;
    setSending(true);
    setSendError(null);
    try {
      await onSendInstruction({
        to: participant.address,
        ...(originSessionId !== undefined ? { fromSessionId: originSessionId } : {}),
        rootId: participant.rootId,
        kind: 'instruction',
        body: instruction.trim(),
      });
      setInstruction('');
      setComposerExpanded(false);
    } catch (caught) {
      setSendError(coordinationErrorCopy(caught).message);
    } finally {
      setSending(false);
    }
  };

  const confirmCancel = async (): Promise<void> => {
    setCancelling(true);
    setCancelError(null);
    try {
      await onCancel({
        ...(cancelReason.trim() !== '' ? { reason: cancelReason.trim() } : {}),
        cascade: cancelCascade,
      });
      setCancelOpen(false);
      setCancelReason('');
    } catch (caught) {
      setCancelError(coordinationErrorCopy(caught).message);
    } finally {
      setCancelling(false);
    }
  };

  const turnSummary =
    participant.caps !== undefined
      ? `${participant.turnCount}/${participant.caps.maxTurnsPerParticipant}`
      : `${participant.turnCount}`;
  const modelDisplay =
    participant.model !== null && participant.model !== undefined
      ? displayModelName(participant.model)
      : participant.adapterId !== null
        ? `${participant.adapterId} (default)`
        : '—';
  const metadata = `${participant.role} · ${modelDisplay} · ${turnSummary} turns · ${workspaceResolved !== null ? 'Isolated worktree' : 'Shared folder'}`;
  const reportOutcomeClass =
    participant.report?.outcome === 'succeeded'
      ? 'border-l-positive'
      : participant.report?.outcome === 'blocked'
        ? 'border-l-warning'
        : 'border-l-destructive';

  const configurationFacts = [
    ...(participant.profileId !== undefined ? [{ label: 'Profile', value: participant.profileId }] : []),
    { label: 'Model', value: modelDisplay },
    ...(participant.effort !== undefined ? [{ label: 'Effort', value: participant.effort }] : []),
    ...(participant.costTier !== undefined ? [{ label: 'Cost tier', value: participant.costTier }] : []),
    {
      label: 'Turns limit',
      value: `${participant.caps?.maxTurnsPerParticipant ?? caps?.maxTurnsPerParticipant ?? '—'}`,
    },
    ...(workspaceResolved !== null
      ? [{ label: 'Worktree', value: workspaceResolved.worktreePath, copyable: true }]
      : participant.cwd !== undefined
        ? [{ label: 'Folder', value: participant.cwd, copyable: true }]
        : []),
  ];
  const identifierFacts = [
    { label: 'Address', value: participant.address, copyable: true },
    { label: 'Session', value: participant.sessionId ?? 'none', copyable: participant.sessionId !== null },
    { label: 'Auto-settle', value: participant.autoSettle ?? 'on_turn_end' },
    ...(participant.onDepFailure !== undefined
      ? [{ label: 'On dependency failure', value: participant.onDepFailure }]
      : []),
    ...(participant.meta !== undefined
      ? Object.entries(participant.meta).map(([key, value]) => ({
          label: `Meta · ${key}`,
          value: typeof value === 'string' ? value : JSON.stringify(value),
        }))
      : []),
  ];

  const dependencyPeers = (participant.dependsOn ?? []).map((id) => ({
    id,
    peer: byId.get(id),
  }));
  const inspectPeers = (participant.inspectParticipantIds ?? []).map((id) => ({
    id,
    peer: byId.get(id),
  }));

  return (
    <div className="flex min-h-full min-w-0 flex-col" data-ui="coordination-participant-detail">
      <div className="sticky top-0 z-10 border-b border-border/50 bg-sidebar/95 px-3 py-2 backdrop-blur-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <ConnectedAgentAvatar
              id={participantAvatarId(participant)}
              role={participant.role}
              size={32}
              animation={participant.state === 'running' ? 'bounce' : 'idle'}
            />
            <div className="min-w-0 space-y-0.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <h2 className="m-0 min-w-0 truncate text-ui-md font-semibold text-foreground">{label}</h2>
                <StatusBadge
                  tone={meta.tone}
                  size="sm"
                  pulse={participant.state === 'running'}
                  className="shrink-0"
                >
                  {meta.label}
                </StatusBadge>
              </div>
              <div
                className="flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground"
                title={metadata}
              >
                {participant.adapterId !== null ? (
                  <HarnessGlyph adapterId={participant.adapterId} size={12} />
                ) : null}
                <span className="truncate">{metadata}</span>
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <Slot id="agents.participant.header.actions" context={{ participant }} />
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={participant.sessionId === null || onOpenSession === undefined}
              title={participant.sessionId === null ? 'This agent has no session' : 'Open chat'}
              onClick={() => {
                if (participant.sessionId !== null) onOpenSession?.(participant.sessionId);
              }}
            >
              <ChatCircle size={12} aria-hidden="true" />
              <span>Open</span>
            </Button>
            {compact ? null : (
              <IconButton
                type="button"
                size="icon-sm"
                variant="ghost"
                label="Open in split"
                disabled={participant.sessionId === null || onOpenSplit === undefined}
                onClick={() => {
                  if (participant.sessionId !== null) onOpenSplit?.(participant.sessionId);
                }}
                className="size-7 text-muted-foreground hover:text-foreground"
              >
                <Columns size={12} aria-hidden="true" />
              </IconButton>
            )}
            {showMenu ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton type="button" size="icon-sm" variant="ghost" label={`Actions for ${label}`}>
                    <DotsThree size={14} aria-hidden="true" />
                  </IconButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  {isTerminal && canSend ? (
                    <DropdownMenuItem
                      onSelect={() => {
                        setSendError(null);
                        setComposerExpanded(true);
                      }}
                    >
                      <span>Send follow-up</span>
                    </DropdownMenuItem>
                  ) : null}
                  {cancellable ? (
                    <DropdownMenuItem
                      onSelect={() => {
                        setCancelError(null);
                        setCancelOpen(true);
                      }}
                    >
                      <span>Cancel agent…</span>
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        </div>
      </div>

      {dependencyPeers.length > 0 || inspectPeers.length > 0 ? (
        <div
          data-ui="coordination-participant-deps"
          className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/50 px-3 py-1.5 text-ui-2xs"
        >
          {dependencyPeers.length > 0 ? (
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <span className="text-muted-foreground">Depends on</span>
              {dependencyPeers.map(({ id, peer }) => (
                <Button
                  key={id}
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={onSelectParticipant === undefined}
                  onClick={() => onSelectParticipant?.(id)}
                  className="h-6 gap-1 px-1.5 text-ui-2xs touch-or-compact:min-h-9"
                >
                  <span>{peer?.name?.trim() || peer?.role || id}</span>
                  <Badge variant="secondary" size="sm" className="text-ui-2xs">
                    {peer?.state ?? 'unknown'}
                  </Badge>
                </Button>
              ))}
              {participant.onDepFailure !== undefined ? (
                <span className="text-muted-foreground">{`· fails ${participant.onDepFailure}`}</span>
              ) : null}
            </div>
          ) : null}
          {inspectPeers.length > 0 ? (
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <span className="text-muted-foreground">Can inspect</span>
              {inspectPeers.map(({ id, peer }) => (
                <Button
                  key={id}
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={onSelectParticipant === undefined}
                  onClick={() => onSelectParticipant?.(id)}
                  className="h-6 gap-1 px-1.5 text-ui-2xs touch-or-compact:min-h-9"
                >
                  <span>{peer?.name?.trim() || peer?.role || id}</span>
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex-1 space-y-3 p-3">
        {needsReplyMessages.length > 0 ? (
          <InspectorSection title={`Needs reply (${needsReplyMessages.length})`}>
            <div className="space-y-1.5">
              {needsReplyMessages.map((message) => (
                <CoordMessageCard
                  key={message.id}
                  message={message}
                  byAddress={byAddress}
                  onReply={onReply}
                  onOpenAgent={(entry) => {
                    if (entry.sessionId !== null) onOpenSession?.(entry.sessionId);
                  }}
                  onOpenChat={onOpenSession}
                  onOpenInbox={onOpenInbox}
                  highlightPending
                />
              ))}
            </div>
          </InspectorSection>
        ) : null}

        {participant.state === 'blocked' && needsReplyMessages.length === 0 ? (
          <Alert variant="warning" className="px-2.5 py-2 text-ui-xs">
            <WarningCircle size={13} aria-hidden="true" />
            <AlertDescription className="flex flex-wrap items-center gap-2 text-ui-xs">
              <span>Waiting on an answer before continuing.</span>
              {onOpenInbox !== undefined ? (
                <Button type="button" size="xs" variant="outline" onClick={onOpenInbox}>
                  Answer in Inbox
                </Button>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}

        {participant.report !== undefined ? (
          <InspectorSection
            title="Report"
            action={
              <CopyButton
                text={participant.report.summary}
                label="Copy report"
                idleText="Copy"
                copiedText="Copied"
                iconSize={11}
                className="h-6 min-h-0 px-1.5 text-ui-2xs touch-or-compact:min-h-9"
              />
            }
          >
            <div
              className={cn(
                'space-y-2 rounded-lg border border-l-2 border-border/60 bg-card/40 p-2.5 text-ui-xs',
                reportOutcomeClass,
              )}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge
                  tone={
                    participant.report.outcome === 'succeeded'
                      ? 'success'
                      : participant.report.outcome === 'blocked'
                        ? 'warning'
                        : 'danger'
                  }
                  size="sm"
                >
                  {capitalize(participant.report.outcome)}
                </StatusBadge>
                <Badge variant="outline" size="sm" className="text-ui-2xs">
                  {participant.reportSource === 'explicit_cli' ? 'Explicit report' : 'Auto-summarized'}
                </Badge>
              </div>
              <p className="break-words whitespace-pre-wrap text-ui-xs text-foreground/90">
                {participant.report.summary}
              </p>
              {participant.report.artifacts !== undefined && participant.report.artifacts.length > 0 ? (
                <ul className="m-0 list-none space-y-1">
                  {participant.report.artifacts.map((artifact) => (
                    <li
                      key={`${artifact.label}:${artifact.path}`}
                      className="flex items-center gap-1.5 text-ui-2xs"
                    >
                      <Badge variant="secondary" size="sm">
                        {artifact.label}
                      </Badge>
                      <span
                        className="min-w-0 truncate font-mono text-muted-foreground"
                        title={artifact.path}
                      >
                        {artifact.path}
                      </span>
                      <CopyButton
                        text={artifact.path}
                        label="Copy artifact path"
                        idleText=""
                        copiedText=""
                        iconSize={11}
                        className="h-5 px-1 touch-or-compact:min-h-9"
                      />
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </InspectorSection>
        ) : participant.error !== undefined ? (
          <Alert variant="destructive" className="px-2.5 py-2 text-ui-xs">
            <WarningCircle size={13} aria-hidden="true" />
            <AlertDescription className="text-ui-xs">{participant.error}</AlertDescription>
          </Alert>
        ) : null}

        <WorkspaceSection
          participant={participant}
          workspace={workspaceResolved}
          participants={participants}
          onSelectParticipant={onSelectParticipant}
          onOpenDiff={onOpenDiff}
          onFetchDiff={onFetchDiff}
          onIntegrate={onIntegrate}
        />

        <Slot id="agents.participant.sections" context={{ participant, workspace: workspaceResolved }} />

        <Tabs value={activeTab} onValueChange={(value) => setActiveTab(value as DetailTab)} className="gap-2">
          <TabsList variant="line" aria-label="Agent detail views" className="w-full">
            <TabsTrigger value="timeline" className={DETAIL_TAB_CLASS}>
              <span className="truncate">{`Timeline (${timelineCount})`}</span>
            </TabsTrigger>
            <TabsTrigger value="messages" className={DETAIL_TAB_CLASS}>
              <span className="truncate">{`Messages (${conversationMessages.length})`}</span>
            </TabsTrigger>
            <TabsTrigger value="details" className={DETAIL_TAB_CLASS}>
              <span className="truncate">Details</span>
            </TabsTrigger>
          </TabsList>
          <TabsContent value="timeline">
            <LifecycleTimeline
              participant={participant}
              events={events}
              formatterFor={formatterFor}
              messages={messages}
              participants={participants}
            />
          </TabsContent>
          <TabsContent value="messages">
            {conversationMessages.length === 0 ? (
              <EmptyState
                variant="list"
                title="No messages yet"
                hint="Instructions, questions, answers, and updates will appear here."
              />
            ) : (
              <div className="space-y-1.5">
                {conversationMessages.map((message) => (
                  <CoordMessageCard
                    key={message.id}
                    message={message}
                    byAddress={byAddress}
                    onOpenAgent={(entry) => {
                      if (entry.sessionId !== null) onOpenSession?.(entry.sessionId);
                    }}
                    onOpenChat={onOpenSession}
                    onOpenInbox={onOpenInbox}
                  />
                ))}
              </div>
            )}
          </TabsContent>
          <TabsContent value="details" className="space-y-3">
            <div className="space-y-1.5">
              <h4 className="m-0 text-ui-xs font-medium text-muted-foreground">Configuration</h4>
              <FactList items={configurationFacts} density="compact" />
            </div>
            {identifierFacts.length > 0 ? (
              <Collapsible>
                <CollapsibleTrigger
                  variant="subtle"
                  className="group/identifiers inline-flex items-center gap-1"
                >
                  <CaretRight
                    size={11}
                    aria-hidden="true"
                    className="shrink-0 transition-transform group-data-[state=open]/identifiers:rotate-90"
                  />
                  <span>Identifiers</span>
                </CollapsibleTrigger>
                <CollapsibleContent className="pt-1.5">
                  <FactList items={identifierFacts} density="compact" />
                </CollapsibleContent>
              </Collapsible>
            ) : null}
          </TabsContent>
        </Tabs>
      </div>

      {canSend ? (
        <div
          data-ui="coordination-instruction-dock"
          className="sticky bottom-0 z-10 shrink-0 space-y-1.5 border-t border-border/60 bg-sidebar/95 px-3 py-2 backdrop-blur-xs"
        >
          {sendError !== null ? (
            <Alert variant="destructive" className="px-2.5 py-1.5 text-ui-xs">
              <WarningCircle size={13} aria-hidden="true" />
              <AlertDescription className="text-ui-xs">{sendError}</AlertDescription>
            </Alert>
          ) : null}
          <div
            className={cn(
              'rounded-lg border border-border/60 bg-card/40 transition-[padding]',
              composerExpanded || instruction.trim() !== '' ? 'space-y-1.5 p-2' : 'p-1',
            )}
          >
            <div className={compact ? 'flex flex-col gap-1.5' : 'flex items-end gap-1.5'}>
              <Textarea
                id={`instruction-${participant.id}`}
                aria-label={`Message ${label}`}
                value={instruction}
                disabled={sending}
                placeholder={`Message ${label}…`}
                onFocus={() => setComposerExpanded(true)}
                onChange={(event) => setInstruction(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    void sendInstruction();
                  } else if (event.key === 'Escape' && instruction.trim() === '') {
                    setComposerExpanded(false);
                    event.currentTarget.blur();
                  }
                }}
                className={cn(
                  'flex-1 resize-none text-ui-xs transition-[min-height] touch-or-compact:text-ui-xl',
                  composerExpanded || instruction.trim() !== '' ? 'min-h-16' : 'h-7 min-h-7 py-1',
                )}
              />
              {composerExpanded || instruction.trim() !== '' ? (
                <Button
                  type="button"
                  size="xs"
                  disabled={sending || instruction.trim() === ''}
                  onClick={() => void sendInstruction()}
                  className={compact ? 'self-end' : ''}
                >
                  <PaperPlaneRight size={12} aria-hidden="true" />
                  <span>{sending ? 'Sending…' : 'Send'}</span>
                </Button>
              ) : null}
            </div>
            {composerExpanded || instruction.trim() !== '' ? (
              <div className="flex items-center justify-between gap-2">
                <p className="m-0 text-ui-2xs text-muted-foreground">
                  Wakes the agent if idle. {compact ? '' : `${modKeyLabel()}+Enter to send.`}
                </p>
                {instruction.trim() === '' ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="h-6 px-1.5 text-ui-2xs"
                    onClick={() => setComposerExpanded(false)}
                  >
                    Close
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      <Dialog
        open={cancelOpen}
        onOpenChange={(open) => {
          if (!open && !cancelling) setCancelOpen(false);
        }}
      >
        {cancelOpen ? (
          <>
            <DialogHeader>
              <DialogTitle>{`Cancel ${label}?`}</DialogTitle>
              <DialogDescription>
                Cancels the active agent and settles its pending questions.
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-3">
              <Field label="Reason (optional)" htmlFor="cancel-reason">
                <Input
                  id="cancel-reason"
                  value={cancelReason}
                  onChange={(event) => setCancelReason(event.target.value)}
                  placeholder="Stopped by user"
                  className="h-8 text-ui-xs"
                />
              </Field>
              {descendants > 0 ? (
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="cancel-descendants"
                    checked={cancelCascade}
                    onCheckedChange={setCancelCascade}
                  />
                  <Label htmlFor="cancel-descendants" className="text-ui-xs font-normal">
                    {`Also cancel ${descendants} descendant agent${descendants === 1 ? '' : 's'}`}
                  </Label>
                </div>
              ) : null}
              {cancelError !== null ? (
                <Alert variant="destructive">
                  <AlertDescription>{cancelError}</AlertDescription>
                </Alert>
              ) : null}
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={cancelling}
                onClick={() => setCancelOpen(false)}
              >
                Keep running
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="xs"
                disabled={cancelling}
                onClick={() => void confirmCancel()}
              >
                {cancelling ? 'Cancelling…' : 'Cancel agent'}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </Dialog>
    </div>
  );
}
