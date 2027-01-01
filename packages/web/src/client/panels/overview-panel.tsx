import type {
  AdapterInfo,
  AttentionRequest,
  Message,
  Model,
  Session,
  SessionGitContext,
  Workspace,
} from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  Button,
  defineSurface,
  type FactItem,
  FactList,
  InspectorSection,
  ScrollArea,
  Skeleton,
  useInspectorPresentation,
} from '@dirijen/web-sdk/ui';
import { folderName } from '@dirijen/web-sdk/ui/format';
import { CaretRight, Info, ShieldCheck } from '@phosphor-icons/react';
import { lazy, type ReactNode, Suspense } from 'react';
import { AttentionKindIcon, kindLabel } from '../attention/card-shell.tsx';
import { useApp } from '../hooks/app-context.tsx';
import {
  formatGitBranchLabel,
  formatGitStatusTokens,
  useSessionGitContext,
} from '../hooks/use-git-context.ts';
import { useModelCatalogue } from '../hooks/use-model-catalogue.ts';
import { HarnessBadge } from '../lib/harness-meta.tsx';
import { declaredDefaultMode, liveModeLabel, liveModelLabel, modelLabel } from '../lib/live-values.ts';
import { mergeQuotaWindows, sortedQuota } from '../lib/quota.ts';
import { sessionStateLabel } from '../sidebar/session-title.ts';
import { useAdapterInfo } from '../thread/controls/adapter-info.ts';
import { CommandsList } from '../thread/controls/commands-list.tsx';
import { McpServersList } from '../thread/controls/mcp-servers-list.tsx';
import { useQuotaSnapshot } from '../thread/controls/use-quota-snapshot.ts';
import { focusAttentionRequestInDom } from './attention-focus.ts';
import { ApprovalSection } from './chat-details-approval.tsx';
import type { CompactDetailsSection } from './chat-details-compact.tsx';
import { MemorySection } from './chat-details-memory.tsx';
import { ConnectedToolsSection } from './chat-details-tools.tsx';
import { CHAT_DETAILS_SECTION, InspectorDisclosure } from './inspector-disclosure.tsx';
import { InspectorNoSessionState } from './inspector-empty-state.tsx';
import { PanelStateCard } from './panel-state-card.tsx';

const LazyCompactChatDetails = lazy(() =>
  import('./chat-details-compact.tsx').then((m) => ({ default: m.CompactChatDetails })),
);

const LazySessionControls = lazy(() =>
  import('../thread/controls/session-controls.tsx').then((m) => ({ default: m.SessionControls })),
);

/** Repo root and subfolder rows, shown only when git reports a non-blank subfolder. */
function repoFacts(gitContext: SessionGitContext | null | undefined): FactItem[] {
  const repoRoot = gitContext?.repoRoot;
  const subdir = gitContext?.relativeSubdir;
  if (repoRoot === undefined || repoRoot.trim() === '') return [];
  if (subdir === undefined || subdir.trim() === '') return [];
  return [
    { label: 'Repo root', value: repoRoot, copyable: true },
    { label: 'Subfolder', value: subdir, copyable: true },
  ];
}

function branchFacts(branchLabel: string | null, gitDetail: string): FactItem[] {
  if (branchLabel === null) return [];
  return [
    {
      label: 'Branch',
      value: gitDetail === '' ? branchLabel : `${branchLabel} (${gitDetail})`,
      copyable: true,
      copyValue: branchLabel,
    },
  ];
}

/** Loading, error and empty bodies that replace the list, so a half-loaded chat never reads as real. */
function overviewBlockedState({
  session,
  waiting,
  messages,
  adapterKnown,
  adapterLoading,
  adapterRefusal,
  onRetryAdapter,
}: {
  readonly session: Session;
  readonly waiting: readonly AttentionRequest[];
  readonly messages: readonly Message[];
  readonly adapterKnown: boolean;
  readonly adapterLoading: boolean;
  readonly adapterRefusal: unknown;
  readonly onRetryAdapter: () => void;
}): ReactNode {
  if (!adapterKnown && adapterLoading) {
    return (
      <div className="p-3">
        <PanelStateCard kind="loading" title="Loading details" description="Reading the chat summary." />
      </div>
    );
  }
  if (!adapterKnown && adapterRefusal !== null) {
    return (
      <div className="p-3">
        <PanelStateCard
          kind="error"
          title="Could not load details"
          description="Retry to load the chat details."
          onRetry={onRetryAdapter}
        />
      </div>
    );
  }
  if (waiting.length === 0 && messages.length === 0 && session.nativeId === null) {
    return (
      <div className="p-3">
        <PanelStateCard
          kind="empty"
          icon={<Info size={20} aria-hidden="true" />}
          title="No details yet"
          description="Details appear after the first message in this chat."
        />
      </div>
    );
  }
  return null;
}

interface OverviewPanelProps {
  session: Session | undefined;
  workspace: Workspace | undefined;
  messages?: readonly Message[] | undefined;
  waiting: readonly AttentionRequest[];
  onOpenPolicy?: (() => void) | undefined;
  /** Hides the mobile inspector drawer after a jump switches the transcript. */
  onClose?: (() => void) | undefined;
  /** Optional injected ports make the panel deterministic in gallery, plugins and tests. */
  client?: Pick<SessionApi, 'mcpServers' | 'exportSession' | 'compact'> | undefined;
  adapter?: AdapterInfo | undefined;
  gitContext?: SessionGitContext | null | undefined;
  /** Injectable attention-focus port; defaults to the transcript DOM adapter. */
  focusAttention?: ((requestId: string) => void) | undefined;
}

function buildOverviewFacts(
  session: Session,
  workspace: Workspace | undefined,
  gitContext: SessionGitContext | undefined,
  models: readonly Model[] | undefined,
): FactItem[] {
  const branchLabel = formatGitBranchLabel(gitContext);
  const gitDetail = formatGitStatusTokens(gitContext).join(' · ');
  return [
    { label: 'State', value: sessionStateLabel(session.state), mono: false },
    { label: 'Model', value: modelLabel(models, liveModelLabel(session)) },
    { label: 'Mode', value: liveModeLabel(session, declaredDefaultMode(session.availableModes)) },
    { label: 'Workspace', value: workspace?.name ?? session.workspaceId, mono: false },
    {
      label: 'Folder',
      value: folderName(session.cwd),
      hint: session.cwd,
      copyable: true,
      copyValue: session.cwd,
    },
    ...repoFacts(gitContext),
    ...branchFacts(branchLabel, gitDetail),
    { label: 'Native id', value: session.nativeId ?? 'none yet', copyable: session.nativeId !== null },
  ];
}

function WaitingOnYouSection({
  waiting,
  focusAttention,
  onClose,
}: {
  readonly waiting: readonly AttentionRequest[];
  readonly focusAttention: (requestId: string) => void;
  readonly onClose: (() => void) | undefined;
}) {
  if (waiting.length === 0) return null;
  return (
    <section className={CHAT_DETAILS_SECTION} data-ui="chat-details-waiting">
      <InspectorSection title="Waiting on you">
        <ul className="space-y-2">
          {waiting.map((request) => (
            <li key={request.id}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  focusAttention(request.id);
                  onClose?.();
                }}
                className="h-auto w-full flex-col items-start gap-0.5 rounded-lg border border-warning-border bg-warning-soft px-3 py-2 text-left whitespace-normal hover:bg-warning-soft touch-or-compact:min-h-10"
                aria-label={`Jump to ${kindLabel(request.kind)} request: ${request.title}`}
              >
                <span className="w-full truncate text-ui-sm font-medium text-foreground">
                  {request.title}
                </span>
                <span className="flex items-center gap-1.5 text-ui-xs text-muted-foreground">
                  <AttentionKindIcon kind={request.kind} size={14} />
                  {kindLabel(request.kind)}
                </span>
              </Button>
            </li>
          ))}
        </ul>
      </InspectorSection>
    </section>
  );
}

/** The phone list's further rows: the same facts and controls the desktop folds under "More". */
function compactSections({
  session,
  adapter,
  messages,
  facts,
  onOpenPolicy,
  onClose,
  controlsClient,
}: {
  readonly session: Session;
  readonly adapter: AdapterInfo | undefined;
  readonly messages: readonly Message[];
  readonly facts: readonly FactItem[];
  readonly onOpenPolicy: (() => void) | undefined;
  readonly onClose: (() => void) | undefined;
  /** Absent with an injected client (gallery, tests), which cannot drive the controls. */
  readonly controlsClient: ReturnType<typeof useApp>['client'] | undefined;
}): CompactDetailsSection[] {
  const sections: CompactDetailsSection[] = [
    {
      id: 'session',
      title: 'Session',
      content: <SessionFacts session={session} facts={facts} onOpenPolicy={onOpenPolicy} onClose={onClose} />,
    },
  ];
  if (controlsClient !== undefined) {
    sections.push({
      id: 'controls',
      title: 'Controls',
      content: (
        <Suspense fallback={<Skeleton className="h-8 w-full rounded-lg" />}>
          <LazySessionControls
            key={session.id}
            client={controlsClient}
            session={session}
            messages={messages}
          />
        </Suspense>
      ),
    });
  }
  sections.push({
    id: 'commands',
    title: 'Commands',
    value: String(session.commands.length),
    content: <CommandsList session={session} adapter={adapter} bare />,
  });
  return sections;
}

function SessionFacts({
  session,
  facts,
  onOpenPolicy,
  onClose,
}: {
  readonly session: Session;
  readonly facts: readonly FactItem[];
  readonly onOpenPolicy: (() => void) | undefined;
  readonly onClose: (() => void) | undefined;
}) {
  return (
    <>
      <div className="flex items-center gap-2.5 px-1">
        <HarnessBadge adapterId={session.adapterId} size="md" showId />
      </div>
      <FactList items={facts} density="compact" variant="bare" />
      {onOpenPolicy === undefined ? null : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-ui="overview-open-policy"
          onClick={() => {
            onOpenPolicy();
            onClose?.();
          }}
          className="h-auto min-h-8 w-full justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left font-normal text-muted-foreground hover:text-foreground touch-or-compact:min-h-11"
        >
          <span className="flex items-center gap-2 text-ui-xs font-medium">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>Policy &amp; Rules</span>
          </span>
          <CaretRight size={12} aria-hidden="true" />
        </Button>
      )}
    </>
  );
}

function OverviewMoreBody({
  client,
  liveClient,
  injectedClient,
  session,
  adapter,
  messages,
  facts,
  onOpenPolicy,
  onClose,
}: {
  readonly client: Pick<SessionApi, 'mcpServers' | 'exportSession' | 'compact'>;
  readonly liveClient: ReturnType<typeof useApp>['client'];
  readonly injectedClient: OverviewPanelProps['client'];
  readonly session: Session;
  readonly adapter: AdapterInfo | undefined;
  readonly messages: readonly Message[];
  readonly facts: readonly FactItem[];
  readonly onOpenPolicy: (() => void) | undefined;
  readonly onClose: (() => void) | undefined;
}) {
  return (
    <>
      <InspectorDisclosure title="Session" dataUi="chat-details-session">
        <SessionFacts session={session} facts={facts} onOpenPolicy={onOpenPolicy} onClose={onClose} />
      </InspectorDisclosure>

      {injectedClient === undefined ? (
        <InspectorDisclosure title="Controls" dataUi="chat-details-controls">
          <Suspense
            fallback={
              <div className="space-y-2">
                <Skeleton className="h-8 w-full rounded-lg" />
                <Skeleton className="h-8 w-full rounded-lg" />
              </div>
            }
          >
            <LazySessionControls key={session.id} client={liveClient} session={session} messages={messages} />
          </Suspense>
        </InspectorDisclosure>
      ) : null}

      <CommandsList session={session} adapter={adapter} />

      <McpServersList client={client} session={session} adapter={adapter} variant="panel" />
    </>
  );
}

function useOverviewSources({
  liveClient,
  session,
  injectedAdapter,
  injectedGitContext,
}: {
  readonly liveClient: ReturnType<typeof useApp>['client'];
  readonly session: Session | undefined;
  readonly injectedAdapter: AdapterInfo | undefined;
  readonly injectedGitContext: SessionGitContext | null | undefined;
}) {
  const models = useModelCatalogue(session?.adapterId);
  const liveAdapterState = useAdapterInfo(
    liveClient,
    injectedAdapter === undefined ? session?.adapterId : undefined,
  );
  const adapter = injectedAdapter ?? liveAdapterState.adapter;
  const adapterRefusal = injectedAdapter === undefined ? liveAdapterState.refusal : null;
  const { gitContext: liveGitContext } = useSessionGitContext(
    injectedGitContext === undefined ? session : undefined,
  );
  const gitContext = injectedGitContext === undefined ? liveGitContext : (injectedGitContext ?? undefined);
  const quotaSnapshot = useQuotaSnapshot(
    injectedAdapter === undefined ? liveClient : undefined,
    injectedAdapter === undefined ? session?.adapterId : undefined,
    session !== undefined && adapter?.quota?.reportable === true,
  );
  return { models, liveAdapterState, adapter, adapterRefusal, gitContext, quotaSnapshot };
}

function useOverviewCompact(): boolean {
  const compactViewport = useCompactViewport();
  const { overlay } = useInspectorPresentation();
  return overlay || compactViewport;
}

export const OverviewPanel = defineSurface('inspector.overview', OverviewPanelView);

/**
 * Inspector "Chat details" panel, as flat sections divided by hairlines: the
 * waiting requests first when there are any, then "Safety" (approval mode),
 * "Memory & usage", "Connected tools", and a quiet "More options" disclosure
 * that keeps session facts, controls, commands and the full MCP list. Empty,
 * loading and error bodies replace the list so a half-loaded chat never reads
 * as a real one.
 */
function OverviewPanelView({
  session,
  workspace,
  messages = [],
  waiting,
  onOpenPolicy,
  onClose,
  client: injectedClient,
  adapter: injectedAdapter,
  gitContext: injectedGitContext,
  focusAttention = focusAttentionRequestInDom,
}: OverviewPanelProps) {
  const { client: liveClient } = useApp();
  const compact = useOverviewCompact();
  const client = injectedClient ?? liveClient;
  const { models, liveAdapterState, adapter, adapterRefusal, gitContext, quotaSnapshot } = useOverviewSources(
    { liveClient, session, injectedAdapter, injectedGitContext },
  );

  if (session === undefined) {
    return (
      <InspectorNoSessionState
        panelId="overview"
        hint="Select a chat or start a new one to see its facts, controls, commands, and MCP servers."
      />
    );
  }

  const blocked = overviewBlockedState({
    session,
    waiting,
    messages,
    adapterKnown: adapter !== undefined,
    adapterLoading: liveAdapterState.loading,
    adapterRefusal,
    onRetryAdapter: liveAdapterState.reload,
  });
  if (blocked !== null) return blocked;

  const quota = sortedQuota(mergeQuotaWindows([...(session.quota ?? []), ...(quotaSnapshot.quota ?? [])]));
  const facts = buildOverviewFacts(session, workspace, gitContext, models);
  const waitingSection = (
    <WaitingOnYouSection waiting={waiting} focusAttention={focusAttention} onClose={onClose} />
  );
  const approvalSection =
    injectedClient === undefined ? (
      <ApprovalSection client={liveClient} session={session} adapter={adapter} />
    ) : null;
  const moreBody = (
    <OverviewMoreBody
      client={client}
      liveClient={liveClient}
      injectedClient={injectedClient}
      session={session}
      adapter={adapter}
      messages={messages}
      facts={facts}
      onOpenPolicy={onOpenPolicy}
      onClose={onClose}
    />
  );

  if (compact) {
    return (
      <div className="max-h-full overflow-y-auto overscroll-contain">
        <Suspense fallback={<Skeleton className="m-3 h-52 rounded-xl" />}>
          <LazyCompactChatDetails
            client={client}
            modeClient={injectedClient === undefined ? liveClient : undefined}
            session={session}
            adapter={adapter}
            messages={messages}
            quota={quota}
            waitingBody={waitingSection}
            sections={compactSections({
              session,
              adapter,
              messages,
              facts,
              onOpenPolicy,
              onClose,
              controlsClient: injectedClient === undefined ? liveClient : undefined,
            })}
          />
        </Suspense>
      </div>
    );
  }

  return (
    <ScrollArea className="h-full">
      <div className="flex flex-col px-3 pb-1">
        {waitingSection}
        {approvalSection}

        <MemorySection
          client={client}
          session={session}
          adapter={adapter}
          messages={messages}
          quota={quota}
        />

        <ConnectedToolsSection client={client} session={session} />

        <section className={CHAT_DETAILS_SECTION} data-ui="chat-details-more">
          <InspectorDisclosure tone="muted" title="More options (rewind, command…)" defaultOpen={false}>
            {moreBody}
          </InspectorDisclosure>
        </section>
      </div>
    </ScrollArea>
  );
}
