import type { Block, ToolOperation } from '@dirijen/web-sdk';
import { getDefaultClientRuntime, type ToolRendererSpec } from '@dirijen/web-sdk/client';
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { useOptionalClientRuntime } from '@dirijen/web-sdk/client/plugins/react';
import {
  AnimatedCollapsibleContent,
  Badge,
  CollapsibleTrigger,
  LiveAppear,
  PluginErrorBoundary,
  StatusBadge,
  StatusGlyph,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight, Check, Image as ImageIcon } from '@phosphor-icons/react';
import {
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { DisplayTarget, useDisplaySession } from '../display/target.tsx';
import { DiffStats } from './code-highlight.tsx';
import { toolStatus } from './status.ts';
import { exitCodeBadgeVariant } from './tool-descriptors.ts';
import {
  type CanonicalToolModel,
  resolveCanonicalToolModel,
  TOOL_OPERATION_PRESENTERS,
  type ToolCallBlock,
} from './tool-presenter.ts';
import { TranscriptBlockCollapsible } from './transcript-block-card.tsx';
import { useChangeExtractorVersion } from './use-change-extractors.ts';

type DiffBlock = Extract<Block, { type: 'diff' }>;

/** Phone step rows load on demand, so desktop never pays for their code. */
const ToolStepView = lazy(() => import('./tool-step-view.tsx'));

/** Settled card headers read as what happened: "Edited login-page.tsx", "Ran command". */
const CARD_ACTION_BY_OPERATION: Partial<Record<ToolOperation, string>> = {
  edit: 'Edited',
  write: 'Wrote',
  delete: 'Deleted',
  move: 'Moved',
  shell: 'Ran command',
};

/** Active card headers read in present tense while running: "Editing login-page.tsx", "Running command". */
const RUNNING_CARD_ACTION_BY_OPERATION: Partial<Record<ToolOperation, string>> = {
  edit: 'Editing',
  write: 'Writing',
  delete: 'Deleting',
  move: 'Moving',
  shell: 'Running command',
  read: 'Reading',
  search: 'Searching',
  fetch: 'Fetching',
  agent: 'Running agent',
};

function lastPathSegment(path: string): string {
  return path.split('/').pop() ?? path;
}

/** Success is the glyph alone; an exit code already says how a command failed. */
function showStatusBadge(status: ToolCallBlock['status'], failedWithExit: boolean): boolean {
  return status !== 'ok' && !failedWithExit;
}

function OperationIcon({ operation }: { operation: ToolOperation }) {
  const Icon = TOOL_OPERATION_PRESENTERS[operation]?.icon ?? TOOL_OPERATION_PRESENTERS.other.icon;
  return <Icon size={14} className="shrink-0 text-muted-foreground" aria-hidden />;
}

interface ToolCardShellProps {
  readonly block: ToolCallBlock;
  readonly operation: ToolOperation;
  readonly action: string;
  readonly target?: string | undefined;
  readonly targetTitle?: string | undefined;
  readonly icon: ReactNode;
  readonly metrics?: ReactNode;
  readonly hasBody: boolean;
  readonly showAsCard: boolean;
  /** Whether the body is expanded at first; defaults to `showAsCard`. */
  readonly startsOpen?: boolean | undefined;
  readonly dataFileTool?: string | undefined;
  readonly live?: boolean | undefined;
  readonly autoOpenFailed?: boolean | undefined;
  readonly hasNonZeroExit?: boolean | undefined;
  /** Set when a shell row's target is a summary rather than the command itself. */
  readonly targetIsText?: boolean | undefined;
  readonly children?: ReactNode;
}

interface ToolCardTriggerProps {
  readonly block: ToolCallBlock;
  readonly status: ReturnType<typeof toolStatus>;
  readonly action: string;
  readonly target?: string | undefined;
  readonly targetTitle?: string | undefined;
  readonly icon: ReactNode;
  readonly metrics?: ReactNode;
  readonly hasBody: boolean;
  readonly showAsCard: boolean;
  readonly isRunning: boolean;
  readonly isFailed: boolean;
  readonly hasNonZeroExit: boolean;
  readonly statusChanged: boolean;
  readonly targetIsCommand: boolean;
}

function ToolCardTrigger({
  block,
  status,
  action,
  target,
  targetTitle,
  icon,
  metrics,
  hasBody,
  showAsCard,
  isRunning,
  isFailed,
  hasNonZeroExit,
  statusChanged,
  targetIsCommand,
}: ToolCardTriggerProps) {
  return (
    <CollapsibleTrigger
      disabled={!hasBody}
      className={cn(
        'group/trig relative flex w-full items-center gap-2 overflow-hidden text-left transition-colors touch-or-compact:min-h-11 focus-visible:ring-inset',
        showAsCard
          ? // Collapsed cards pad evenly; an open card leaves the bottom edge to its body.
            'min-h-8 px-3 py-1.5 data-[state=open]:pt-2 data-[state=open]:pb-0'
          : '-ml-1 min-h-7.5 rounded-md px-1 py-1 touch-or-compact:ml-0 touch-or-compact:px-0 touch-or-compact:rounded-none touch-or-compact:border-b touch-or-compact:border-border-subtle [&>svg:first-of-type]:size-4 group-data-[state=open]/root:px-3 group-data-[state=open]/root:py-2',
        hasBody ? (showAsCard ? 'hover:bg-accent/40' : 'hover:bg-muted/35') : 'cursor-default',
      )}
    >
      <span
        key={block.status}
        className={cn(
          'relative inline-flex shrink-0 items-center',
          statusChanged && 'ui-status-swap',
          // A settled phone step row leads with its operation icon, as the design's "Edited file" row does.
          !showAsCard && block.status === 'ok' && 'touch-or-compact:hidden',
        )}
      >
        <StatusGlyph
          tone={status.tone}
          pulse={isRunning}
          {...(block.status === 'ok' ? { icon: <Check size={13} aria-hidden="true" /> } : undefined)}
        />
      </span>
      {icon}
      <ToolCardActionLabel
        action={action}
        showAsCard={showAsCard}
        hasTarget={target !== undefined}
        isRunning={isRunning}
        statusChanged={statusChanged}
      />
      {target === undefined ? null : (
        <ToolCardTargetLabel
          target={target}
          targetTitle={targetTitle}
          showAsCard={showAsCard}
          isCommand={targetIsCommand}
        />
      )}
      {metrics}
      {showStatusBadge(block.status, isFailed && hasNonZeroExit) ? (
        <StatusBadge tone={status.tone} size="sm" showGlyph={false} className="shrink-0 border-transparent">
          {status.label}
        </StatusBadge>
      ) : null}
      {hasBody ? <ToolCardCaret showAsCard={showAsCard} /> : null}
    </CollapsibleTrigger>
  );
}

function ToolCardActionLabel({
  action,
  showAsCard,
  hasTarget,
  isRunning,
  statusChanged,
}: {
  readonly action: string;
  readonly showAsCard: boolean;
  readonly hasTarget: boolean;
  readonly isRunning: boolean;
  readonly statusChanged: boolean;
}) {
  return (
    <span
      className={cn(
        showAsCard
          ? 'type-caption text-foreground'
          : 'type-control-compact text-foreground group-hover/trig:text-foreground',
        hasTarget ? 'shrink-0' : 'min-w-0 flex-1 truncate',
        isRunning ? 'ui-text-shimmer' : statusChanged ? 'ui-status-swap' : undefined,
      )}
    >
      {action}
    </span>
  );
}

function ToolCardTargetLabel({
  target,
  targetTitle,
  showAsCard,
  isCommand,
}: {
  readonly target: string;
  readonly targetTitle: string | undefined;
  readonly showAsCard: boolean;
  readonly isCommand: boolean;
}) {
  return (
    <span
      className={cn(
        // Only a shell command is monospace; paths and queries read as text.
        'min-w-0 flex-1 truncate text-muted-foreground',
        isCommand ? 'type-code' : 'type-identifier',
        showAsCard ? '' : 'touch-or-compact:text-right',
      )}
      title={targetTitle ?? target}
    >
      {target}
    </span>
  );
}

function ToolCardCaret({ showAsCard }: { readonly showAsCard: boolean }) {
  return (
    <CaretRight
      size={12}
      className={cn(
        'shrink-0 text-muted-foreground transition-[transform,opacity] group-data-[state=open]/trig:rotate-90',
        showAsCard
          ? 'touch-or-compact:opacity-60'
          : 'opacity-0 touch-or-compact:opacity-60 group-hover/trig:opacity-80 group-focus-visible/trig:opacity-80 group-data-[state=open]/trig:opacity-100',
      )}
      aria-hidden="true"
    />
  );
}

/**
 * Shared header/body shell for canonical and legacy tool calls. The group/
 * container chrome stays neutral; failure styling is scoped to the card itself
 * and live/latest-turn failures auto-open their error body.
 */
export function ToolCardShell({
  block,
  operation,
  action,
  target,
  targetTitle,
  icon,
  metrics,
  hasBody,
  showAsCard,
  dataFileTool,
  live = true,
  autoOpenFailed = true,
  hasNonZeroExit = false,
  startsOpen = showAsCard,
  children,
  targetIsText = false,
}: ToolCardShellProps) {
  const status = toolStatus(block.status);
  const isRunning = block.status === 'in_progress';
  const isFailed = block.status === 'failed';
  const shouldAutoOpen = isFailed && autoOpenFailed;
  // Changes and commands show their body (diff, output) at once; other rows wait to be opened.
  const [open, setOpen] = useState(shouldAutoOpen || startsOpen);
  const prevStatusRef = useRef(block.status);
  const statusChanged = prevStatusRef.current !== block.status;

  useEffect(() => {
    prevStatusRef.current = block.status;
  }, [block.status]);

  useEffect(() => {
    if (shouldAutoOpen) setOpen(true);
  }, [shouldAutoOpen]);

  return (
    <LiveAppear live={live} appearKey={block.id} className="min-w-0">
      <TranscriptBlockCollapsible
        open={hasBody ? open : false}
        onOpenChange={(next) => {
          if (hasBody) setOpen(next);
        }}
        card={showAsCard}
        failed={isFailed}
        data-block="tool_call"
        data-status={block.status}
        data-operation={operation}
        data-file-tool={dataFileTool}
        data-tool-card={showAsCard ? 'true' : 'false'}
        defaultOpen={shouldAutoOpen || startsOpen}
      >
        <ToolCardTrigger
          block={block}
          status={status}
          action={action}
          target={target}
          targetTitle={targetTitle}
          targetIsCommand={operation === 'shell' && !targetIsText}
          icon={icon}
          metrics={metrics}
          hasBody={hasBody}
          showAsCard={showAsCard}
          isRunning={isRunning}
          isFailed={isFailed}
          hasNonZeroExit={hasNonZeroExit}
          statusChanged={statusChanged}
        />
        {hasBody ? (
          <AnimatedCollapsibleContent>
            <div className={cn(showAsCard ? 'px-2 pt-1.5 pb-2' : 'border-t border-border p-2')}>
              {children}
            </div>
          </AnimatedCollapsibleContent>
        ) : null}
      </TranscriptBlockCollapsible>
    </LiveAppear>
  );
}

function CanonicalMetrics({ model }: { model: CanonicalToolModel }) {
  const hasStats = model.stats.added > 0 || model.stats.removed > 0;
  return (
    <>
      {hasStats ? <DiffStats added={model.stats.added} removed={model.stats.removed} /> : null}
      {model.imageCount > 0 ? (
        <Badge
          variant="outline"
          size="sm"
          className="shrink-0 gap-1"
          aria-label={`${model.imageCount} images`}
        >
          <ImageIcon size={11} aria-hidden="true" />
          <span>{model.imageCount}</span>
        </Badge>
      ) : null}
      {model.exitCode !== undefined ? (
        <Badge variant={exitCodeBadgeVariant(model.exitCode)} size="sm" mono className="shrink-0">
          {`exit ${model.exitCode}`}
        </Badge>
      ) : null}
    </>
  );
}

function useToolRenderer(
  block: ToolCallBlock,
  model: CanonicalToolModel,
  sessionId: string | undefined,
): {
  readonly spec: ToolRendererSpec | undefined;
  readonly adapterId: string | undefined;
  readonly session: ReturnType<typeof useDisplaySession>;
} {
  const session = useDisplaySession();
  const runtime = useOptionalClientRuntime() ?? getDefaultClientRuntime();
  const toolRenderers = runtime.toolRenderers;
  const version = useSyncExternalStore(
    toolRenderers.subscribe,
    toolRenderers.getSnapshot,
    toolRenderers.getSnapshot,
  );
  const adapterId = session?.adapterId;
  const spec = useMemo(() => {
    void version;
    return toolRenderers.resolve({
      adapterId,
      block,
      activity: model.activity,
      session,
      sessionId,
    });
  }, [toolRenderers, version, adapterId, block, model.activity, session, sessionId]);
  return { spec, adapterId, session };
}

type CanonicalCardSpec = Extract<ToolRendererSpec, { readonly mode: 'card' }>;
type CanonicalBodySpec = Extract<ToolRendererSpec, { readonly mode: 'body' }>;

/** Header facts the default card and any body-override shell both derive from the model. */
interface CanonicalCardHeader {
  readonly startsOpen: boolean;
  readonly hasNonZeroExit: boolean;
  readonly cardAction: string;
  readonly cardTarget: CanonicalToolModel['target'];
  readonly firstChangePath: string | undefined;
}

interface CanonicalToolFrame {
  readonly block: ToolCallBlock;
  readonly model: CanonicalToolModel;
  readonly sessionId: string | undefined;
  readonly live: boolean | undefined;
  readonly autoOpenFailed: boolean | undefined;
  readonly adapterId: string | undefined;
  readonly session: ReturnType<typeof useDisplaySession>;
}

function deriveCardHeader(model: CanonicalToolModel, block: ToolCallBlock): CanonicalCardHeader {
  const firstChangePath = model.changes[0]?.path;
  const isRunning = block.status === 'in_progress';
  return {
    startsOpen: model.hasChanges || block.status === 'failed' || model.operation === 'shell',
    hasNonZeroExit: model.exitCode !== undefined && model.exitCode !== '0',
    cardAction: isRunning
      ? (RUNNING_CARD_ACTION_BY_OPERATION[model.operation] ?? model.action)
      : (CARD_ACTION_BY_OPERATION[model.operation] ?? model.action),
    cardTarget:
      model.hasChanges && model.changes.length === 1 && firstChangePath !== undefined
        ? lastPathSegment(firstChangePath)
        : model.target,
    firstChangePath,
  };
}

function CanonicalToolCallView({
  block,
  sessionId,
  live,
  autoOpenFailed,
}: {
  block: ToolCallBlock;
  sessionId?: string | undefined;
  live?: boolean | undefined;
  autoOpenFailed?: boolean | undefined;
}) {
  const extractors = useChangeExtractorVersion();
  const model = useMemo(() => {
    void extractors;
    return resolveCanonicalToolModel(block, sessionId);
  }, [block, sessionId, extractors]);
  const { spec, adapterId, session } = useToolRenderer(block, model, sessionId);
  const frame: CanonicalToolFrame = { block, model, sessionId, live, autoOpenFailed, adapterId, session };
  // Touch shows a settled call as a full-width step row; a plugin renderer keeps its own card.
  const touchOrCompact = useTouchOrCompact();
  if (touchOrCompact && block.status === 'ok' && spec === undefined) {
    return (
      <Suspense fallback={null}>
        <ToolStepView
          block={block}
          model={model}
          icon={<OperationIcon operation={model.operation} />}
          Shell={ToolCardShell}
          live={live}
          autoOpenFailed={autoOpenFailed}
        />
      </Suspense>
    );
  }
  const header = deriveCardHeader(model, block);
  const defaultCard = <DefaultCanonicalCard frame={frame} header={header} />;

  if (spec?.mode === 'card')
    return <PluginCardOverride spec={spec} frame={frame} defaultCard={defaultCard} />;
  if (spec?.mode === 'body') return <PluginBodyOverride spec={spec} frame={frame} header={header} />;
  return defaultCard;
}

function DefaultCanonicalCard({ frame, header }: { frame: CanonicalToolFrame; header: CanonicalCardHeader }) {
  const { block, model, live, autoOpenFailed } = frame;
  const Body = model.presenter.body;
  return (
    <ToolCardShell
      block={block}
      operation={model.operation}
      action={header.cardAction}
      target={header.cardTarget}
      targetTitle={model.hasChanges ? header.firstChangePath : model.targetTitle}
      icon={<OperationIcon operation={model.operation} />}
      metrics={<CanonicalMetrics model={model} />}
      hasBody={model.hasBody}
      showAsCard
      startsOpen={header.startsOpen}
      dataFileTool={model.hasChanges ? model.changes[0]?.change : undefined}
      live={live}
      autoOpenFailed={autoOpenFailed}
      hasNonZeroExit={header.hasNonZeroExit}
    >
      <Body {...model.bodyProps} />
    </ToolCardShell>
  );
}

function PluginCardOverride({
  spec,
  frame,
  defaultCard,
}: {
  spec: CanonicalCardSpec;
  frame: CanonicalToolFrame;
  defaultCard: ReactNode;
}) {
  const { block, model, sessionId, live, autoOpenFailed, adapterId, session } = frame;
  const CustomCard = spec.renderCard;
  return (
    <PluginErrorBoundary pluginId={spec.id} fallback={defaultCard}>
      <CustomCard
        adapterId={adapterId}
        block={block}
        activity={model.activity}
        session={session}
        sessionId={sessionId}
        live={live ?? true}
        autoOpenFailed={autoOpenFailed ?? true}
        DefaultCard={() => defaultCard}
      />
    </PluginErrorBoundary>
  );
}

function PluginBodyOverride({
  spec,
  frame,
  header,
}: {
  spec: CanonicalBodySpec;
  frame: CanonicalToolFrame;
  header: CanonicalCardHeader;
}) {
  const { block, model, sessionId, live, autoOpenFailed, adapterId, session } = frame;
  const Body = model.presenter.body;
  const CustomBody = spec.renderBody;
  const headerOverride = spec.describeHeader?.({
    adapterId,
    block,
    activity: model.activity,
    session,
    sessionId,
  });
  const defaultBody = <Body {...model.bodyProps} />;
  return (
    <ToolCardShell
      block={block}
      operation={model.operation}
      action={headerOverride?.action ?? header.cardAction}
      target={headerOverride?.target ?? header.cardTarget}
      targetTitle={headerOverride?.targetTitle ?? model.targetTitle}
      icon={headerOverride?.icon ?? <OperationIcon operation={model.operation} />}
      metrics={headerOverride?.metrics ?? <CanonicalMetrics model={model} />}
      hasBody={headerOverride?.hasBody ?? true}
      showAsCard={headerOverride?.showAsCard ?? true}
      startsOpen={headerOverride?.showAsCard ?? header.startsOpen}
      dataFileTool={model.hasChanges ? model.changes[0]?.change : undefined}
      live={live}
      autoOpenFailed={autoOpenFailed}
      hasNonZeroExit={header.hasNonZeroExit}
    >
      <PluginErrorBoundary pluginId={spec.id} fallback={defaultBody}>
        <CustomBody
          adapterId={adapterId}
          block={block}
          activity={model.activity}
          session={session}
          sessionId={sessionId}
          live={live ?? true}
          DefaultBody={() => defaultBody}
        />
      </PluginErrorBoundary>
    </ToolCardShell>
  );
}

/**
 * ONE card for one tool call. Every tool call renders through the unified
 * canonical presenter (which runs `finalizeToolBlockActivity` defensively),
 * while plugins can still wrap/replace it via `<DisplayTarget>` or
 * `sdk.transcript.registerToolRenderer`.
 */
export function ToolCallBlockView({
  block,
  sessionId,
  live = true,
  autoOpenFailed = true,
}: {
  block: ToolCallBlock;
  linkedDiffs?: readonly DiffBlock[] | undefined;
  sessionId?: string | undefined;
  live?: boolean | undefined;
  autoOpenFailed?: boolean | undefined;
}) {
  return (
    <DisplayTarget
      input={{
        id: `tool:${block.id}`,
        domain: 'tool.change',
        kind: block.activity?.operation ?? block.name,
        surface: 'transcript',
        payload: block,
        context: { compact: false, ...(sessionId !== undefined ? { sessionId } : {}) },
      }}
      fallback={
        <CanonicalToolCallView
          block={block}
          sessionId={sessionId}
          live={live}
          autoOpenFailed={autoOpenFailed}
        />
      }
    />
  );
}
