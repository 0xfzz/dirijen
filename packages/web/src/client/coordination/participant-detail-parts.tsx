import type { CoordJournalEventDto, CoordMessageDto, CoordParticipantDto } from '@dirijen/web-sdk/client';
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
  defineSurface,
  EmptyState,
  type FactItem,
  FactList,
  Field,
  IconButton,
  Input,
  InspectorSection,
  Kbd,
  Label,
  Slot,
  StatusBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from '@dirijen/web-sdk/ui';
import { capitalize } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  CaretRight,
  ChatCircle,
  Columns,
  DotsThree,
  PaperPlaneRight,
  WarningCircle,
} from '@phosphor-icons/react';
import { HarnessGlyph } from '../lib/harness-meta.tsx';
import { modKeyLabel } from '../lib/platform.ts';
import { AgentIcon } from './agent-icon.tsx';
import { LifecycleTimeline } from './lifecycle-timeline.tsx';
import { CoordMessageCard } from './message-card.tsx';
import type { DetailTab } from './participant-detail-types.ts';
import type { CoordinationEventFormatter, ParticipantStateMeta } from './registry.ts';

export const ParticipantDetailHeader = defineSurface(
  'agents.participant.header',
  ParticipantDetailHeaderView,
);

function ParticipantDetailHeaderView({
  participant,
  meta,
  label,
  metadata,
  compact,
  showMenu,
  cancellable,
  isTerminal,
  canSend,
  onOpenSession,
  onOpenSplit,
  onSendFollowUp,
  onRequestCancel,
}: {
  readonly participant: CoordParticipantDto;
  readonly meta: ParticipantStateMeta;
  readonly label: string;
  readonly metadata: string;
  readonly compact: boolean;
  readonly showMenu: boolean;
  readonly cancellable: boolean;
  readonly isTerminal: boolean;
  readonly canSend: boolean;
  readonly onOpenSession?: ((sessionId: string) => void) | undefined;
  readonly onOpenSplit?: ((sessionId: string) => void) | undefined;
  readonly onSendFollowUp: () => void;
  readonly onRequestCancel: () => void;
}) {
  return (
    <div className="sticky top-0 z-10 border-b border-border-subtle bg-sidebar px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <AgentIcon adapterId={participant.adapterId} size={24} />
          <h2 className="m-0 min-w-0 flex-1 truncate text-ui-md font-semibold text-foreground">{label}</h2>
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
                  <DropdownMenuItem onSelect={onSendFollowUp}>
                    <span>Send follow-up</span>
                  </DropdownMenuItem>
                ) : null}
                {cancellable ? (
                  <DropdownMenuItem onSelect={onRequestCancel}>
                    <span>Cancel agent…</span>
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </div>
      <div
        className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui-xs text-muted-foreground"
        title={metadata}
      >
        <StatusBadge
          tone={meta.tone}
          size="sm"
          pulse={participant.state === 'running'}
          className="max-w-full shrink-0"
        >
          {meta.label}
        </StatusBadge>
        <span className="flex min-w-0 items-center gap-1.5">
          {participant.adapterId !== null ? (
            <HarnessGlyph adapterId={participant.adapterId} size={12} />
          ) : null}
          <span className="truncate">{metadata}</span>
        </span>
      </div>
    </div>
  );
}

export const ParticipantDependencyBar = defineSurface(
  'agents.participant.dependencies',
  ParticipantDependencyBarView,
);

function ParticipantDependencyBarView({
  participant,
  dependencyPeers,
  inspectPeers,
  onSelectParticipant,
}: {
  readonly participant: CoordParticipantDto;
  readonly dependencyPeers: readonly {
    readonly id: string;
    readonly peer: CoordParticipantDto | undefined;
  }[];
  readonly inspectPeers: readonly { readonly id: string; readonly peer: CoordParticipantDto | undefined }[];
  readonly onSelectParticipant?: ((participantId: string) => void) | undefined;
}) {
  if (dependencyPeers.length === 0 && inspectPeers.length === 0) return null;
  return (
    <div
      data-ui="coordination-participant-deps"
      className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border-subtle px-3 py-1.5 text-ui-xs"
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
              className="h-6 gap-1 px-1.5 text-ui-xs touch-or-compact:min-h-9"
            >
              <span>{peer?.name?.trim() || peer?.role || id}</span>
              <Badge variant="secondary" size="sm" className="text-ui-xs">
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
              className="h-6 gap-1 px-1.5 text-ui-xs touch-or-compact:min-h-9"
            >
              <span>{peer?.name?.trim() || peer?.role || id}</span>
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export const ParticipantNeedsReply = defineSurface(
  'agents.participant.needsReply',
  ParticipantNeedsReplyView,
);

function ParticipantNeedsReplyView({
  needsReplyMessages,
  byAddress,
  onReply,
  onOpenAgentSession,
  onOpenSession,
  onOpenInbox,
}: {
  readonly needsReplyMessages: readonly CoordMessageDto[];
  readonly byAddress: ReadonlyMap<string, CoordParticipantDto>;
  readonly onReply?:
    | ((
        messageId: string,
        payload: { readonly answer?: string; readonly option?: string; readonly detail?: string },
      ) => Promise<void>)
    | undefined;
  readonly onOpenAgentSession: (sessionId: string) => void;
  readonly onOpenSession?: ((sessionId: string) => void) | undefined;
  readonly onOpenInbox?: (() => void) | undefined;
}) {
  if (needsReplyMessages.length === 0) return null;
  return (
    <InspectorSection title={`Needs reply (${needsReplyMessages.length})`}>
      <div className="space-y-1.5">
        {needsReplyMessages.map((message) => (
          <CoordMessageCard
            key={message.id}
            message={message}
            byAddress={byAddress}
            onReply={onReply}
            onOpenAgent={(entry) => {
              if (entry.sessionId !== null) onOpenAgentSession(entry.sessionId);
            }}
            onOpenChat={onOpenSession}
            onOpenInbox={onOpenInbox}
            highlightPending
          />
        ))}
      </div>
    </InspectorSection>
  );
}

export const ParticipantReportSection = defineSurface(
  'agents.participant.report',
  ParticipantReportSectionView,
);

function ParticipantReportSectionView({ participant }: { readonly participant: CoordParticipantDto }) {
  if (participant.report !== undefined) {
    return (
      <InspectorSection
        title="Report"
        action={
          <CopyButton
            text={participant.report.summary}
            label="Copy report"
            idleText="Copy"
            copiedText="Copied"
            iconSize={11}
            className="h-6 min-h-0 px-1.5 text-ui-xs touch-or-compact:min-h-9"
          />
        }
      >
        <div className="space-y-2 rounded-lg border border-border bg-card/40 p-2.5 text-ui-xs">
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
            <Badge variant="outline" size="sm" className="text-ui-xs">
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
                  className="flex items-center gap-1.5 text-ui-xs"
                >
                  <Badge variant="secondary" size="sm">
                    {artifact.label}
                  </Badge>
                  <span
                    className="min-w-0 truncate type-identifier text-muted-foreground"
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
    );
  }
  if (participant.error === undefined) return null;
  return (
    <Alert variant="destructive" className="px-2.5 py-2 text-ui-xs">
      <WarningCircle size={13} aria-hidden="true" />
      <AlertDescription className="text-ui-xs">{participant.error}</AlertDescription>
    </Alert>
  );
}

export const ParticipantDetailTabs = defineSurface('agents.participant.tabs', ParticipantDetailTabsView);

function ParticipantDetailTabsView({
  activeTab,
  onTabChange,
  timelineCount,
  conversationMessages,
  participant,
  events,
  formatterFor,
  messages,
  participants,
  byAddress,
  configurationFacts,
  identifierFacts,
  onOpenAgentSession,
  onOpenSession,
  onOpenInbox,
}: {
  readonly activeTab: DetailTab;
  readonly onTabChange: (tab: DetailTab) => void;
  readonly timelineCount: number;
  readonly conversationMessages: readonly CoordMessageDto[];
  readonly participant: CoordParticipantDto;
  readonly events: readonly CoordJournalEventDto[];
  readonly formatterFor: (type: string) => CoordinationEventFormatter;
  readonly messages: readonly CoordMessageDto[];
  readonly participants: readonly CoordParticipantDto[];
  readonly byAddress: ReadonlyMap<string, CoordParticipantDto>;
  readonly configurationFacts: readonly FactItem[];
  readonly identifierFacts: readonly FactItem[];
  readonly onOpenAgentSession: (sessionId: string) => void;
  readonly onOpenSession?: ((sessionId: string) => void) | undefined;
  readonly onOpenInbox?: (() => void) | undefined;
}) {
  return (
    <Tabs value={activeTab} onValueChange={(value) => onTabChange(value as DetailTab)} className="gap-2">
      <TabsList variant="line" aria-label="Agent detail views" className="w-full">
        <TabsTrigger value="timeline" className="flex-1">
          <span className="truncate">{`Timeline (${timelineCount})`}</span>
        </TabsTrigger>
        <TabsTrigger value="messages" className="flex-1">
          <span className="truncate">{`Messages (${conversationMessages.length})`}</span>
        </TabsTrigger>
        <TabsTrigger value="details" className="flex-1">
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
                  if (entry.sessionId !== null) onOpenAgentSession(entry.sessionId);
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
            <CollapsibleTrigger variant="subtle" className="group/identifiers inline-flex items-center gap-1">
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
  );
}

export const ParticipantInstructionDock = defineSurface(
  'agents.participant.instructions',
  ParticipantInstructionDockView,
);

function ParticipantInstructionDockView({
  participant,
  label,
  compact,
  composerExpanded,
  setComposerExpanded,
  instruction,
  setInstruction,
  sending,
  sendError,
  sendInstruction,
}: {
  readonly participant: CoordParticipantDto;
  readonly label: string;
  readonly compact: boolean;
  readonly composerExpanded: boolean;
  readonly setComposerExpanded: (expanded: boolean) => void;
  readonly instruction: string;
  readonly setInstruction: (value: string) => void;
  readonly sending: boolean;
  readonly sendError: string | null;
  readonly sendInstruction: () => Promise<void>;
}) {
  const expanded = composerExpanded || instruction.trim() !== '';
  return (
    <div
      data-ui="coordination-instruction-dock"
      className="sticky bottom-0 z-10 shrink-0 space-y-1.5 border-t border-border bg-sidebar px-3 py-2"
    >
      {sendError !== null ? (
        <Alert variant="destructive" className="px-2.5 py-1.5 text-ui-xs">
          <WarningCircle size={13} aria-hidden="true" />
          <AlertDescription className="text-ui-xs">{sendError}</AlertDescription>
        </Alert>
      ) : null}
      <div className={cn('rounded-lg bg-card/40 transition-[padding]', expanded ? 'space-y-1.5 p-2' : 'p-1')}>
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
              expanded ? 'min-h-16' : 'h-7 min-h-7 py-1',
            )}
          />
          {expanded ? (
            <Button
              type="button"
              size="xs"
              loading={sending}
              disabled={instruction.trim() === ''}
              onClick={() => void sendInstruction()}
              className={compact ? 'self-end' : ''}
            >
              <PaperPlaneRight size={12} aria-hidden="true" />
              <span>Send</span>
            </Button>
          ) : null}
        </div>
        {expanded ? (
          <div className="flex items-center justify-between gap-2">
            <p className="m-0 text-ui-xs text-muted-foreground">
              Wakes the agent if idle.{' '}
              {compact ? (
                ''
              ) : (
                <>
                  <Kbd>{`${modKeyLabel()}↵`}</Kbd> to send.
                </>
              )}
            </p>
            {instruction.trim() === '' ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="h-6 px-1.5 text-ui-xs"
                onClick={() => setComposerExpanded(false)}
              >
                Close
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export const ParticipantCancelDialog = defineSurface('dialog.cancelParticipant', ParticipantCancelDialogView);

function ParticipantCancelDialogView({
  open,
  onOpenChange,
  label,
  cancelReason,
  setCancelReason,
  cancelCascade,
  setCancelCascade,
  descendants,
  cancelError,
  cancelling,
  confirmCancel,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly label: string;
  readonly cancelReason: string;
  readonly setCancelReason: (value: string) => void;
  readonly cancelCascade: boolean;
  readonly setCancelCascade: (value: boolean) => void;
  readonly descendants: number;
  readonly cancelError: string | null;
  readonly cancelling: boolean;
  readonly confirmCancel: () => Promise<void>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <>
          <DialogHeader>
            <DialogTitle>{`Cancel ${label}?`}</DialogTitle>
            <DialogDescription>Cancels the active agent and settles its pending questions.</DialogDescription>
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
              onClick={() => onOpenChange(false)}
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
  );
}
