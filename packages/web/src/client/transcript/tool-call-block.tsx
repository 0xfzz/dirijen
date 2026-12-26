import type { Block, ToolOperation } from '@dirijen/web-sdk';
import { getDefaultClientRuntime, type ToolRendererSpec } from '@dirijen/web-sdk/client';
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
import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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

type DiffBlock = Extract<Block, { type: 'diff' }>;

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
  readonly dataFileTool?: string | undefined;
  readonly live?: boolean | undefined;
  readonly autoOpenFailed?: boolean | undefined;
  readonly hasNonZeroExit?: boolean | undefined;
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
}: ToolCardTriggerProps) {
  return (
    <CollapsibleTrigger
      disabled={!hasBody}
      className={cn(
        'group/trig relative flex w-full items-center gap-2 overflow-hidden text-left transition-colors touch-or-compact:min-h-11 focus-visible:ring-inset',
        showAsCard
          ? 'px-3 py-2'
          : 'rounded-md px-1 py-1 group-data-[state=open]/root:px-3 group-data-[state=open]/root:py-2',
        hasBody ? (showAsCard ? 'hover:bg-accent/40' : 'hover:bg-muted/35') : 'cursor-default',
      )}
    >
      {isRunning ? (
        <span aria-hidden="true" className="ui-progress-sheen pointer-events-none absolute inset-0" />
      ) : null}
      <span
        key={block.status}
        className={cn('relative inline-flex shrink-0 items-center', statusChanged && 'ui-status-swap')}
      >
        <StatusGlyph
          tone={status.tone}
          pulse={isRunning}
          {...(block.status === 'ok' ? { icon: <Check size={13} aria-hidden="true" /> } : undefined)}
        />
      </span>
      {icon}
      <span
        className={cn(
          'text-ui-sm font-medium',
          showAsCard ? 'text-foreground' : 'text-foreground/85 group-hover/trig:text-foreground',
          target !== undefined ? 'shrink-0' : 'min-w-0 flex-1 truncate',
        )}
      >
        {action}
      </span>
      {target !== undefined ? (
        <span
          className="min-w-0 flex-1 truncate type-identifier text-muted-foreground"
          title={targetTitle ?? target}
        >
          {target}
        </span>
      ) : null}
      {metrics}
      {block.status !== 'ok' && !(isFailed && hasNonZeroExit) ? (
        <StatusBadge tone={status.tone} size="sm" pulse={isRunning} showGlyph={false} className="shrink-0">
          {status.label}
        </StatusBadge>
      ) : null}
      {hasBody ? (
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
      ) : null}
    </CollapsibleTrigger>
  );
}

/**
 * Shared header/body shell for canonical and legacy tool calls. The group/
 * container chrome stays neutral; failure styling is scoped to the card itself
 * and live/latest-turn failures auto-open their error body.
 */
function ToolCardShell({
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
  children,
}: ToolCardShellProps) {
  const status = toolStatus(block.status);
  const isRunning = block.status === 'in_progress';
  const isFailed = block.status === 'failed';
  const shouldAutoOpen = isFailed && autoOpenFailed;
  const [open, setOpen] = useState(shouldAutoOpen);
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
        defaultOpen={shouldAutoOpen}
      >
        <ToolCardTrigger
          block={block}
          status={status}
          action={action}
          target={target}
          targetTitle={targetTitle}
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
            <div className="border-t border-border p-2.5">{children}</div>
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
  const model = useMemo(() => resolveCanonicalToolModel(block, sessionId), [block, sessionId]);
  const { spec, adapterId, session } = useToolRenderer(block, model, sessionId);
  const Body = model.presenter.body;
  const hasNonZeroExit = model.exitCode !== undefined && model.exitCode !== '0';

  const defaultCard = (
    <ToolCardShell
      block={block}
      operation={model.operation}
      action={model.action}
      target={model.target}
      targetTitle={model.targetTitle}
      icon={<OperationIcon operation={model.operation} />}
      metrics={<CanonicalMetrics model={model} />}
      hasBody={model.hasBody}
      showAsCard={model.hasChanges || block.status === 'failed'}
      dataFileTool={model.hasChanges ? model.changes[0]?.change : undefined}
      live={live}
      autoOpenFailed={autoOpenFailed}
      hasNonZeroExit={hasNonZeroExit}
    >
      <Body {...model.bodyProps} />
    </ToolCardShell>
  );

  if (spec?.mode === 'card') {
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

  if (spec?.mode === 'body') {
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
        action={headerOverride?.action ?? model.action}
        target={headerOverride?.target ?? model.target}
        targetTitle={headerOverride?.targetTitle ?? model.targetTitle}
        icon={headerOverride?.icon ?? <OperationIcon operation={model.operation} />}
        metrics={headerOverride?.metrics ?? <CanonicalMetrics model={model} />}
        hasBody={headerOverride?.hasBody ?? true}
        showAsCard={headerOverride?.showAsCard ?? (model.hasChanges || block.status === 'failed')}
        dataFileTool={model.hasChanges ? model.changes[0]?.change : undefined}
        live={live}
        autoOpenFailed={autoOpenFailed}
        hasNonZeroExit={hasNonZeroExit}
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

  return defaultCard;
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
