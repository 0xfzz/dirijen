// biome-ignore-all lint/a11y/noNoninteractiveTabindex: horizontally scrollable tables and preformatted blocks must be keyboard reachable
import { toError } from '@dirijen/protocol';
import { CaretRight } from '@phosphor-icons/react';
import { Component, Fragment, type ReactNode, useMemo } from 'react';
import { getDefaultClientRuntime } from '../../client/plugins/legacy-runtime.ts';
import { useClientRuntime } from '../../client/plugins/runtime-react.ts';
import { languageFromPath } from '../../contracts/file-kind.ts';
import { isDisplayNodeRendererRegistry } from '../../display/registry.ts';
import type {
  DisplayAction,
  DisplayErrorEvent,
  DisplayErrorHandler,
  DisplayInput,
  DisplayNode,
  DisplayNodeRenderer,
  DisplayNodeRendererEntry,
  DisplayNodeRendererRegistration,
  DisplayNodeRenderersSource,
  DisplayRenderContext,
  DisplayRenderEnhancers,
  DisplayUnit,
} from '../../display/types.ts';
import { CopyButton } from '../components/copy-button.tsx';
import { FactList } from '../components/fact-list.tsx';
import { StatusBadge } from '../components/status-badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../components/ui/collapsible.tsx';
import { cn } from '../lib/utils.ts';
import { PluginErrorBoundary, PluginRecoveryCard, setPluginUiHandlers } from './plugin-error-boundary.tsx';

export type {
  DisplayErrorEvent,
  DisplayErrorHandler,
  DisplayNodeRenderer,
  DisplayNodeRendererProps,
  DisplayNodeRendererRegistration,
  DisplayNodeRendererRegistry,
  DisplayNodeRenderersSource,
  DisplayRenderEnhancers,
} from '../../display/types.ts';
export { PluginErrorBoundary, PluginRecoveryCard, setPluginUiHandlers };

export function setDisplayRenderEnhancers(enhancers: DisplayRenderEnhancers): void {
  getDefaultClientRuntime().display.setEnhancers(enhancers);
}

function unitPluginId(sourcePluginId: string | undefined): string | undefined {
  if (typeof sourcePluginId !== 'string' || sourcePluginId.length === 0) return undefined;
  if (sourcePluginId === 'builtin' || sourcePluginId.startsWith('builtin:')) return undefined;
  return sourcePluginId;
}

function reportDisplayError(
  reportError: DisplayErrorHandler,
  pluginId: string | undefined,
  error: unknown,
): void {
  const event: DisplayErrorEvent =
    pluginId === undefined ? { error: toError(error) } : { error: toError(error), pluginId };
  try {
    reportError(event);
  } catch {
    // Error reporting must never break rendering.
  }
}

function normalizeNodeRendererEntry(value: unknown): DisplayNodeRendererRegistration | undefined {
  if (typeof value === 'function') {
    return { renderer: value as DisplayNodeRenderer };
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const entry = value as { readonly renderer?: unknown; readonly pluginId?: unknown };
  if (typeof entry.renderer !== 'function') return undefined;
  return typeof entry.pluginId === 'string'
    ? { renderer: entry.renderer as DisplayNodeRenderer, pluginId: entry.pluginId }
    : { renderer: entry.renderer as DisplayNodeRenderer };
}

function resolveNodeRendererEntry(
  source: DisplayNodeRenderersSource | undefined,
  type: string,
): DisplayNodeRendererRegistration | undefined {
  if (source === undefined) return undefined;
  if (isDisplayNodeRendererRegistry(source)) return source.resolve(type);
  if (source instanceof Map) {
    return normalizeNodeRendererEntry((source as ReadonlyMap<string, DisplayNodeRendererEntry>).get(type));
  }
  const record = source as Readonly<Record<string, DisplayNodeRendererEntry>>;
  if (Object.hasOwn(record, type)) {
    return normalizeNodeRendererEntry(record[type]);
  }
  return undefined;
}

function actionVariant(action: DisplayAction): 'default' | 'secondary' | 'destructive' {
  if (action.kind === 'danger' || action.tone === 'danger') return 'destructive';
  if (action.kind === 'secondary') return 'secondary';
  return 'default';
}

function TextNode({ node }: { readonly node: Extract<DisplayNode, { type: 'text' }> }) {
  return (
    <p
      data-node="text"
      className={cn(
        'whitespace-pre-wrap text-foreground wrap-anywhere',
        node.mono === true ? 'type-identifier' : 'type-body-secondary',
      )}
    >
      {node.text}
    </p>
  );
}

function CodeNode({
  node,
  compact,
  enhancers,
}: {
  readonly node: Extract<DisplayNode, { type: 'code' }>;
  readonly compact: boolean;
  readonly enhancers: DisplayRenderEnhancers;
}) {
  const language = node.language ?? '';
  const lines = node.code.replace(/\r\n/g, '\n').split('\n');
  const lineRenderer = enhancers.renderCodeLine;
  const lineNodes: ReactNode[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    lineNodes.push(
      <Fragment key={`line-${i + 1}`}>
        {i > 0 ? '\n' : null}
        {language !== '' && lineRenderer !== undefined ? lineRenderer(line, language) : line}
      </Fragment>,
    );
  }

  return (
    <div data-node="code" className="overflow-hidden rounded-lg border border-border bg-code">
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-2.5 py-1">
        <span className="truncate text-muted-foreground type-identifier">
          {node.filename ?? (language !== '' ? language : 'code')}
        </span>
        <CopyButton text={node.code} label="Copy code" className="shrink-0" />
      </div>
      <pre
        className={cn('overflow-auto p-3 text-foreground', 'type-code', compact ? 'max-h-48' : 'max-h-96')}
      >
        <code>{lineNodes}</code>
      </pre>
    </div>
  );
}

function DiffNode({
  node,
  compact,
  enhancers,
}: {
  readonly node: Extract<DisplayNode, { type: 'diff' }>;
  readonly compact: boolean;
  readonly enhancers: DisplayRenderEnhancers;
}) {
  if (enhancers.renderDiff !== undefined) {
    return (
      <div data-node="diff" className="space-y-1.5">
        {node.path !== undefined ? (
          <div className="truncate text-muted-foreground type-identifier" title={node.path}>
            {node.path}
          </div>
        ) : null}
        {enhancers.renderDiff({
          patch: node.patch,
          oldText: node.oldText,
          newText: node.newText,
          path: node.path,
          compact,
        })}
      </div>
    );
  }
  const text = node.patch ?? node.newText ?? node.oldText ?? '';
  return (
    <div data-node="diff" className="space-y-1.5">
      {node.path !== undefined ? (
        <div className="truncate text-muted-foreground type-identifier" title={node.path}>
          {node.path}
        </div>
      ) : null}
      <pre
        className={cn(
          'overflow-auto rounded-md border border-border bg-code p-3',
          'type-code',
          compact ? 'max-h-48' : 'max-h-96',
        )}
      >
        <code>{text}</code>
      </pre>
    </div>
  );
}

function TableNode({ node }: { readonly node: Extract<DisplayNode, { type: 'table' }> }) {
  const rows: ReactNode[] = [];
  for (let r = 0; r < node.rows.length; r += 1) {
    const row = node.rows[r] ?? [];
    const cells: ReactNode[] = [];
    for (let c = 0; c < node.columns.length; c += 1) {
      const column = node.columns[c] ?? '';
      cells.push(
        <td key={`${column}-${c + 1}`} className="px-3 py-1.5 text-foreground">
          {row[c] ?? ''}
        </td>,
      );
    }
    rows.push(
      <tr key={`row-${r + 1}`} className="hover:bg-muted/20">
        {cells}
      </tr>,
    );
  }

  return (
    <section
      data-node="table"
      data-no-swipe="true"
      aria-label="Table"
      tabIndex={0}
      className="overflow-x-auto overscroll-x-contain rounded-lg border border-border outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/30"
    >
      <table className="w-full min-w-max border-collapse text-left type-body-secondary">
        <thead>
          <tr className="border-b border-border bg-muted/40">
            {node.columns.map((column) => (
              <th key={column} scope="col" className="px-3 py-1.5 text-foreground type-overline">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">{rows}</tbody>
      </table>
    </section>
  );
}

function CardNode({
  node,
  renderChildren,
}: {
  readonly node: Extract<DisplayNode, { type: 'card' }>;
  readonly renderChildren: (nodes: readonly DisplayNode[]) => ReactNode;
}) {
  const hasHeader = node.title !== undefined || node.description !== undefined;
  return (
    // Outlined, not the default fill: a nested card on a bg-background surface would otherwise vanish.
    <Card data-node="card" variant="outlined">
      {hasHeader ? (
        <CardHeader className="gap-1 pb-3">
          {node.title !== undefined ? <CardTitle>{node.title}</CardTitle> : null}
          {node.description !== undefined ? <CardDescription>{node.description}</CardDescription> : null}
        </CardHeader>
      ) : null}
      <CardContent className={cn('space-y-2', hasHeader ? '' : 'pt-4')}>
        {renderChildren(node.children)}
      </CardContent>
    </Card>
  );
}

function GroupNode({
  node,
  renderChildren,
}: {
  readonly node: Extract<DisplayNode, { type: 'group' }>;
  readonly renderChildren: (nodes: readonly DisplayNode[]) => ReactNode;
}) {
  return (
    <div
      data-node="group"
      className={cn(
        'flex min-w-0',
        node.direction === 'row' ? 'flex-row flex-wrap items-start' : 'flex-col',
        node.gap === 'sm' ? 'gap-1.5' : 'gap-3',
      )}
    >
      {renderChildren(node.children)}
    </div>
  );
}

function MediaNode({ node }: { readonly node: Extract<DisplayNode, { type: 'media' }> }) {
  if (node.kind === 'image') {
    return (
      <img
        data-node="media"
        data-media="image"
        src={node.url}
        alt={node.name}
        className="max-h-96 w-auto max-w-full rounded-lg border border-border object-contain"
      />
    );
  }
  if (node.kind === 'audio') {
    return (
      <audio
        data-node="media"
        data-media="audio"
        controls
        src={node.url}
        aria-label={node.name}
        className="w-full"
      >
        <track kind="captions" />
      </audio>
    );
  }
  if (node.kind === 'video') {
    return (
      <video
        data-node="media"
        data-media="video"
        controls
        src={node.url}
        aria-label={node.name}
        className="max-h-96 w-full rounded-lg border border-border"
      >
        <track kind="captions" />
      </video>
    );
  }
  return (
    <div data-node="media" data-media="pdf" className="space-y-2">
      <iframe
        src={node.url}
        title={node.name}
        className="h-96 max-h-[70dvh] w-full rounded-lg border border-border bg-background"
      />
      <Button asChild variant="outline" size="xs" className="touch-or-compact:min-h-11">
        <a href={node.url} download={node.name}>
          Download PDF
        </a>
      </Button>
    </div>
  );
}

function UnitHeader({ unit }: { readonly unit: DisplayUnit }) {
  if (unit.title === undefined && unit.subtitle === undefined && unit.badge === undefined) return null;
  return (
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1">
        {unit.title !== undefined ? (
          <h3 className="truncate text-foreground type-section-title-compact">{unit.title}</h3>
        ) : null}
        {unit.subtitle !== undefined ? (
          <p className="text-muted-foreground type-caption">{unit.subtitle}</p>
        ) : null}
      </div>
      {unit.badge !== undefined ? (
        <StatusBadge tone={unit.badge.tone ?? 'neutral'} className="shrink-0">
          {unit.badge.label}
        </StatusBadge>
      ) : null}
    </div>
  );
}

interface DisplayNodeErrorBoundaryProps {
  readonly reportError: DisplayErrorHandler;
  readonly pluginId?: string;
  readonly children?: ReactNode;
}

interface DisplayNodeErrorBoundaryState {
  readonly failed: boolean;
}

class DisplayNodeErrorBoundary extends Component<
  DisplayNodeErrorBoundaryProps,
  DisplayNodeErrorBoundaryState
> {
  constructor(props: DisplayNodeErrorBoundaryProps) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError(): Partial<DisplayNodeErrorBoundaryState> {
    return { failed: true };
  }

  override componentDidCatch(error: Error): void {
    reportDisplayError(this.props.reportError, this.props.pluginId, error);
  }

  override render() {
    if (this.state.failed) return null;
    return this.props.children;
  }
}

const renderTextNode: DisplayNodeRenderer = ({ node }) => (
  <TextNode node={node as Extract<DisplayNode, { type: 'text' }>} />
);

const renderMarkdownNode: DisplayNodeRenderer = ({ node, enhancers }) => {
  const markdown = node as Extract<DisplayNode, { type: 'markdown' }>;
  return enhancers.renderMarkdown !== undefined ? (
    enhancers.renderMarkdown(markdown.content)
  ) : (
    <p data-node="markdown" className="whitespace-pre-wrap text-foreground wrap-anywhere type-body-secondary">
      {markdown.content}
    </p>
  );
};

const renderCodeNode: DisplayNodeRenderer = ({ node, ctx, enhancers }) => (
  <CodeNode
    node={node as Extract<DisplayNode, { type: 'code' }>}
    compact={ctx.compact}
    enhancers={enhancers}
  />
);

const renderDiffNode: DisplayNodeRenderer = ({ node, ctx, enhancers }) => (
  <DiffNode
    node={node as Extract<DisplayNode, { type: 'diff' }>}
    compact={ctx.compact}
    enhancers={enhancers}
  />
);

const renderFactsNode: DisplayNodeRenderer = ({ node, ctx }) => {
  const facts = node as Extract<DisplayNode, { type: 'facts' }>;
  return <FactList items={facts.items} density={ctx.compact ? 'compact' : 'default'} />;
};

const renderTableNode: DisplayNodeRenderer = ({ node }) => (
  <TableNode node={node as Extract<DisplayNode, { type: 'table' }>} />
);

const renderStatusNode: DisplayNodeRenderer = ({ node }) => {
  const status = node as Extract<DisplayNode, { type: 'status' }>;
  return (
    <StatusBadge tone={status.tone} {...(status.pulse !== undefined ? { pulse: status.pulse } : {})}>
      {status.label}
    </StatusBadge>
  );
};

const renderCardNode: DisplayNodeRenderer = ({ node, renderNodes }) => (
  <CardNode node={node as Extract<DisplayNode, { type: 'card' }>} renderChildren={renderNodes} />
);

const renderGroupNode: DisplayNodeRenderer = ({ node, renderNodes }) => (
  <GroupNode node={node as Extract<DisplayNode, { type: 'group' }>} renderChildren={renderNodes} />
);

const renderMediaNode: DisplayNodeRenderer = ({ node }) => (
  <MediaNode node={node as Extract<DisplayNode, { type: 'media' }>} />
);

const renderCustomNode: DisplayNodeRenderer = ({ node, ctx }) => {
  const custom = node as Extract<DisplayNode, { type: 'custom' }>;
  return <>{custom.render(ctx)}</>;
};

/** Built-in renderers keyed by `DisplayNode.type`; each renderer is stateless. */
export function createBuiltinDisplayNodeRenderers(): Readonly<Record<string, DisplayNodeRenderer>> {
  return {
    text: renderTextNode,
    markdown: renderMarkdownNode,
    code: renderCodeNode,
    diff: renderDiffNode,
    facts: renderFactsNode,
    table: renderTableNode,
    status: renderStatusNode,
    card: renderCardNode,
    group: renderGroupNode,
    media: renderMediaNode,
    custom: renderCustomNode,
  };
}

export interface DisplayNodeViewProps {
  readonly node: DisplayNode;
  readonly ctx: DisplayRenderContext;
  readonly renderNodes: (nodes: readonly DisplayNode[]) => ReactNode;
  readonly enhancers?: DisplayRenderEnhancers;
  readonly nodeRenderers?: DisplayNodeRenderersSource;
  readonly onError?: DisplayErrorHandler;
  readonly reportError?: DisplayErrorHandler;
  readonly builtinNodeRenderers?: Readonly<Record<string, DisplayNodeRenderer>>;
}

export function DisplayNodeView({
  node,
  ctx,
  renderNodes,
  enhancers,
  nodeRenderers,
  onError,
  reportError,
  builtinNodeRenderers,
}: DisplayNodeViewProps) {
  const runtime = useClientRuntime();
  const display = runtime.display;
  const runtimeEnhancers = display.getEnhancers();
  const activeEnhancers = enhancers === undefined ? runtimeEnhancers : { ...runtimeEnhancers, ...enhancers };
  const runtimeNodeRenderers =
    typeof display.getNodeRenderers === 'function' ? display.getNodeRenderers() : display.nodeRenderers;
  const report =
    onError ??
    reportError ??
    ((event: DisplayErrorEvent) => {
      display.reportError(event);
    });
  const fallbackBuiltins = useMemo(() => createBuiltinDisplayNodeRenderers(), []);
  const builtins = builtinNodeRenderers ?? fallbackBuiltins;

  const nodeType = (node as { readonly type?: unknown }).type;
  const type = typeof nodeType === 'string' ? nodeType : '';
  const resolved =
    resolveNodeRendererEntry(nodeRenderers, type) ?? resolveNodeRendererEntry(runtimeNodeRenderers, type);
  const builtin = type === '' ? undefined : builtins[type];
  const registration = resolved ?? (builtin === undefined ? undefined : { renderer: builtin });

  if (registration === undefined) {
    reportDisplayError(
      report,
      unitPluginId(ctx.unit.sourcePluginId),
      new Error(`No display node renderer registered for type "${type}"`),
    );
    return null;
  }

  const pluginId = registration.pluginId ?? unitPluginId(ctx.unit.sourcePluginId);
  try {
    const rendered = registration.renderer({
      node,
      ctx,
      enhancers: activeEnhancers,
      renderNodes,
    });
    return (
      <DisplayNodeErrorBoundary reportError={report} {...(pluginId !== undefined ? { pluginId } : {})}>
        {rendered}
      </DisplayNodeErrorBoundary>
    );
  } catch (error) {
    reportDisplayError(report, pluginId, error);
    return null;
  }
}

export interface DisplayRendererProps {
  readonly unit: DisplayUnit;
  readonly compact?: boolean;
  readonly input?: DisplayInput;
  readonly className?: string;
  readonly enhancers?: DisplayRenderEnhancers;
  readonly nodeRenderers?: DisplayNodeRenderersSource;
  readonly onError?: DisplayErrorHandler;
  readonly reportError?: DisplayErrorHandler;
}

export function DisplayRenderer({
  unit,
  compact = false,
  input,
  className,
  enhancers,
  nodeRenderers,
  onError,
  reportError,
}: DisplayRendererProps) {
  const runtime = useClientRuntime();
  const display = runtime.display;
  const runtimeEnhancers = display.getEnhancers();
  const activeEnhancers = enhancers === undefined ? runtimeEnhancers : { ...runtimeEnhancers, ...enhancers };
  const report =
    onError ??
    reportError ??
    ((event: DisplayErrorEvent) => {
      display.reportError(event);
    });
  const builtinNodeRenderers = useMemo(() => createBuiltinDisplayNodeRenderers(), []);
  const unitOwner = unitPluginId(unit.sourcePluginId);

  const ctx: DisplayRenderContext = {
    input: input ?? {
      id: unit.id,
      domain: 'plugin.display',
      kind: 'unit',
      surface: 'transcript',
      payload: undefined,
      context: { compact },
    },
    unit,
    compact,
  };

  const body = Array.isArray(unit.body) ? unit.body : [unit.body];
  const renderNodes = (nodes: readonly DisplayNode[]): ReactNode => {
    const rendered: ReactNode[] = [];
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (node !== undefined) {
        rendered.push(
          <DisplayNodeView
            key={`${node.type}-${i + 1}`}
            node={node}
            ctx={ctx}
            renderNodes={renderNodes}
            enhancers={activeEnhancers}
            {...(nodeRenderers !== undefined ? { nodeRenderers } : {})}
            onError={report}
            builtinNodeRenderers={builtinNodeRenderers}
          />,
        );
      }
    }
    return rendered;
  };

  const content = (
    <>
      {renderNodes(body)}
      {unit.actions !== undefined && unit.actions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {unit.actions.map((action) => (
            <Button
              key={action.id}
              type="button"
              size="xs"
              variant={actionVariant(action)}
              onClick={
                action.onSelect === undefined
                  ? undefined
                  : () => {
                      try {
                        action.onSelect?.(ctx);
                      } catch (error) {
                        reportDisplayError(report, unitOwner, error);
                      }
                    }
              }
            >
              {action.label}
            </Button>
          ))}
        </div>
      ) : null}
    </>
  );

  const isHostPlugin = unit.sourcePluginId === 'builtin' || unit.sourcePluginId.startsWith('builtin:');

  // A flex column with min-h-0 lets full-height units (file/git viewers) fill
  // their panel and keep an inner scroller. A plain block wrapper would size to
  // content and starve that scroller of a height constraint.
  return (
    <div
      data-display-unit={unit.id}
      data-source-plugin={unit.sourcePluginId}
      className={cn('flex min-h-0 min-w-0 flex-col space-y-2', className)}
    >
      <UnitHeader unit={unit} />
      <PluginErrorBoundary pluginId={isHostPlugin ? undefined : unit.sourcePluginId} resetKey={unit.id}>
        {unit.collapsible === undefined ? (
          content
        ) : (
          <Collapsible defaultOpen={unit.collapsible.defaultOpen ?? true} className="space-y-2">
            <CollapsibleTrigger variant="subtle" className="group/display inline-flex items-center gap-1">
              <CaretRight
                size={11}
                className="shrink-0 transition-transform group-data-[state=open]/display:rotate-90"
                aria-hidden="true"
              />
              <span>{unit.collapsible.summary ?? 'Details'}</span>
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-2">{content}</CollapsibleContent>
          </Collapsible>
        )}
      </PluginErrorBoundary>
    </div>
  );
}

export { languageFromPath };
