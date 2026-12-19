// biome-ignore-all lint/a11y/noNoninteractiveTabindex: horizontally scrollable tables and preformatted blocks must be keyboard reachable
import { CaretRight } from '@phosphor-icons/react';
import { Fragment, type ReactNode } from 'react';
import { languageFromPath } from '../../contracts/file-kind.ts';
import type {
  DisplayAction,
  DisplayInput,
  DisplayNode,
  DisplayRenderContext,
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

export { PluginErrorBoundary, PluginRecoveryCard, setPluginUiHandlers };

export interface DisplayRenderEnhancers {
  readonly renderMarkdown?: (content: string) => ReactNode;
  readonly renderCodeLine?: (line: string, language: string) => ReactNode;
  readonly renderDiff?: (props: {
    readonly patch?: string | undefined;
    readonly oldText?: string | undefined;
    readonly newText?: string | undefined;
    readonly path?: string | undefined;
    readonly compact: boolean;
  }) => ReactNode;
}

let activeEnhancers: DisplayRenderEnhancers = {};

export function setDisplayRenderEnhancers(enhancers: DisplayRenderEnhancers): void {
  activeEnhancers = { ...activeEnhancers, ...enhancers };
}

function assertNeverNode(value: never): never {
  throw new Error(`Unhandled DisplayNode: ${JSON.stringify(value)}`);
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
        'text-ui-sm whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]',
        node.mono === true ? 'font-mono text-ui-xs' : '',
      )}
    >
      {node.text}
    </p>
  );
}

function CodeNode({
  node,
  compact,
}: {
  readonly node: Extract<DisplayNode, { type: 'code' }>;
  readonly compact: boolean;
}) {
  const language = node.language ?? '';
  const lines = node.code.replace(/\r\n/g, '\n').split('\n');
  const lineRenderer = activeEnhancers.renderCodeLine;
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
      <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/40 px-2.5 py-1">
        <span className="truncate font-mono text-ui-2xs font-medium text-muted-foreground">
          {node.filename ?? (language !== '' ? language : 'code')}
        </span>
        <CopyButton text={node.code} label="Copy code" className="shrink-0" />
      </div>
      <pre
        className={cn(
          'overflow-auto p-3 font-mono text-ui-xs leading-relaxed text-foreground',
          compact ? 'max-h-48' : 'max-h-96',
        )}
      >
        <code>{lineNodes}</code>
      </pre>
    </div>
  );
}

function DiffNode({
  node,
  compact,
}: {
  readonly node: Extract<DisplayNode, { type: 'diff' }>;
  readonly compact: boolean;
}) {
  if (activeEnhancers.renderDiff !== undefined) {
    return (
      <div data-node="diff" className="space-y-1.5">
        {node.path !== undefined ? (
          <div className="truncate font-mono text-ui-2xs text-muted-foreground" title={node.path}>
            {node.path}
          </div>
        ) : null}
        {activeEnhancers.renderDiff({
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
        <div className="truncate font-mono text-ui-2xs text-muted-foreground" title={node.path}>
          {node.path}
        </div>
      ) : null}
      <pre
        className={cn(
          'overflow-auto rounded-md border border-border/70 bg-code p-3 font-mono text-ui-xs leading-relaxed',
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
      <table className="w-full min-w-max border-collapse text-left text-ui-sm">
        <thead>
          <tr className="border-b border-border bg-muted/40">
            {node.columns.map((column) => (
              <th key={column} scope="col" className="px-3 py-1.5 font-semibold text-foreground">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border/60">{rows}</tbody>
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
    <Card data-node="card">
      {hasHeader ? (
        <CardHeader className="gap-1 pb-3">
          {node.title !== undefined ? <CardTitle className="text-ui-md">{node.title}</CardTitle> : null}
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
          <h3 className="truncate text-ui-md font-semibold text-foreground">{unit.title}</h3>
        ) : null}
        {unit.subtitle !== undefined ? (
          <p className="text-ui-xs text-muted-foreground">{unit.subtitle}</p>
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

export function DisplayNodeView({
  node,
  ctx,
  renderNodes,
}: {
  readonly node: DisplayNode;
  readonly ctx: DisplayRenderContext;
  readonly renderNodes: (nodes: readonly DisplayNode[]) => ReactNode;
}) {
  switch (node.type) {
    case 'text':
      return <TextNode node={node} />;
    case 'markdown':
      return activeEnhancers.renderMarkdown !== undefined ? (
        activeEnhancers.renderMarkdown(node.content)
      ) : (
        <p
          data-node="markdown"
          className="text-ui-sm whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]"
        >
          {node.content}
        </p>
      );
    case 'code':
      return <CodeNode node={node} compact={ctx.compact} />;
    case 'diff':
      return <DiffNode node={node} compact={ctx.compact} />;
    case 'facts':
      return <FactList items={node.items} density={ctx.compact ? 'compact' : 'default'} />;
    case 'table':
      return <TableNode node={node} />;
    case 'status':
      return (
        <StatusBadge tone={node.tone} {...(node.pulse !== undefined ? { pulse: node.pulse } : {})}>
          {node.label}
        </StatusBadge>
      );
    case 'card':
      return <CardNode node={node} renderChildren={renderNodes} />;
    case 'group':
      return <GroupNode node={node} renderChildren={renderNodes} />;
    case 'media':
      return <MediaNode node={node} />;
    case 'custom':
      return <>{node.render(ctx)}</>;
    default:
      return assertNeverNode(node);
  }
}

export function DisplayRenderer({
  unit,
  compact = false,
  input,
  className,
}: {
  readonly unit: DisplayUnit;
  readonly compact?: boolean;
  readonly input?: DisplayInput;
  readonly className?: string;
}) {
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
          <DisplayNodeView key={`${node.type}-${i + 1}`} node={node} ctx={ctx} renderNodes={renderNodes} />,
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
              onClick={action.onSelect === undefined ? undefined : () => action.onSelect?.(ctx)}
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
