/**
 * Built-in prompt-reference presentations and the generic renderer helpers
 * shared by the composer tray, inline prose, and transcript chips. Plugins
 * contribute their own presentations to the same extension point.
 */
import {
  formatIdentifierLabel,
  type MessagePromptReference,
  type PromptReference,
  relativeReferencePath,
} from '@dirijen/web-sdk';
import {
  type PromptReferencePresentationSpec,
  type PromptReferenceRenderContext,
  promptReferenceExtensionPoint,
  type RegisteredContribution,
} from '@dirijen/web-sdk/client';
import { renderWithPluginSdk, useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import { Badge, PluginErrorBoundary, renderFileGlyph } from '@dirijen/web-sdk/ui';
import { folderName } from '@dirijen/web-sdk/ui/format';
import {
  ChatCircle,
  ChatText,
  Code,
  CookingPot,
  FolderSimple,
  GitDiff,
  PuzzlePiece,
} from '@phosphor-icons/react';
import { PluginMentionConfigFields, RecipeMentionConfigFields } from './mentions/mention-config-fields.tsx';

export {
  PluginMentionConfigFields,
  RecipeMentionConfigFields,
} from './mentions/mention-config-fields.tsx';

import type { ReactNode } from 'react';
import { lazy, Suspense } from 'react';
import { AgentIcon } from '../coordination/agent-icon.tsx';
import { ReviewReferencePreview } from '../git/review/review-reference-preview.tsx';
import { splitRawLines } from '../lib/text-lines.ts';

const LazyTargetConfigFields = lazy(() =>
  import('../coordination/target-config-popover.tsx').then((m) => ({ default: m.TargetConfigFields })),
);

export type PromptReferencePresentationContribution = RegisteredContribution<PromptReferencePresentationSpec>;

export interface ResolvedPromptReferencePresentation {
  readonly contribution: PromptReferencePresentationContribution;
  readonly spec: PromptReferencePresentationSpec;
  readonly isPlugin: boolean;
}

const BUILTIN_PRESENTATIONS: readonly PromptReferencePresentationSpec[] = [
  {
    kind: 'file',
    label: 'File',
    order: 10,
    tone: 'neutral',
    draggable: true,
    placeable: true,
    previewHint: 'Referenced file path is attached as structured context on send.',
    renderIcon: ({ reference, layout }) =>
      renderFileGlyph(
        { name: referenceFileLeaf(reference.path || reference.name) },
        layout === 'inline' ? 12 : 13,
        'shrink-0 text-muted-foreground',
      ),
  },
  {
    kind: 'directory',
    label: 'Directory',
    order: 11,
    tone: 'neutral',
    draggable: true,
    placeable: true,
    previewHint: 'Referenced folder path is attached as structured context on send.',
    chipLabel: (reference) => (reference.name.endsWith('/') ? reference.name : `${reference.name}/`),
    displayText: (reference, cwd) => {
      const base = defaultReferenceDisplayText(reference, cwd);
      const pathOnly = reference.range ? base.slice(0, -rangeSuffixLength(reference)) : base;
      const withSlash = pathOnly.endsWith('/') ? pathOnly : `${pathOnly}/`;
      return reference.range ? `${withSlash}${rangeSuffixText(reference)}` : withSlash;
    },
    renderIcon: ({ layout }) => (
      <FolderSimple
        size={layout === 'inline' ? 12 : 13}
        className="shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
    ),
  },
  {
    kind: 'selection',
    label: 'Code selection',
    order: 12,
    tone: 'neutral',
    draggable: true,
    placeable: true,
    previewHint: 'Referenced code selection is attached as structured context on send.',
    renderIcon: ({ layout }) => (
      <Code
        size={layout === 'inline' ? 12 : 13}
        className="shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
    ),
  },
  {
    kind: 'git-diff',
    label: 'Git diff',
    order: 13,
    tone: 'neutral',
    draggable: true,
    placeable: true,
    previewHint: 'Referenced git diff is attached as structured context on send.',
    renderIcon: ({ layout }) => (
      <GitDiff
        size={layout === 'inline' ? 12 : 13}
        className="shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
    ),
  },
  {
    kind: 'review',
    label: 'Review comments',
    order: 14,
    tone: 'info',
    sans: true,
    draggable: true,
    placeable: true,
    displayText: (reference) => reference.detail,
    renderIcon: ({ layout }) => (
      <ChatText
        size={layout === 'inline' ? 12 : 13}
        className="shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
    ),
    renderPreview: ({ reference }) => <ReviewReferencePreview reference={reference} />,
  },
  {
    kind: 'session',
    label: 'Session',
    order: 20,
    tone: 'neutral',
    sans: true,
    draggable: true,
    placeable: true,
    displayText: (reference) => reference.detail,
    previewHint: 'Session context is attached cleanly on send without cluttering your message bubble.',
    renderIcon: ({ reference, layout }) =>
      reference.adapterId === undefined ? (
        <ChatCircle
          size={layout === 'inline' ? 13 : 14}
          className="shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
      ) : (
        <AgentIcon adapterId={reference.adapterId} size={layout === 'inline' ? 13 : 14} />
      ),
  },
  {
    kind: 'agent-session',
    label: 'Delegate',
    order: 30,
    tone: 'agent',
    sans: true,
    draggable: true,
    placeable: true,
    inlineBadge: 'Delegate',
    displayText: (reference) => reference.detail,
    previewHint: 'Sending hands the task to this chat. This chat’s agent is not involved.',
    renderIcon: ({ reference, layout }) => (
      <AgentIcon adapterId={reference.adapterId} size={layout === 'inline' ? 13 : 14} />
    ),
  },
  {
    kind: 'agent-profile',
    label: 'Spawn agent',
    order: 31,
    tone: 'agent',
    sans: true,
    draggable: true,
    placeable: true,
    inlineBadge: 'Spawn',
    displayText: (reference) => reference.detail,
    renderIcon: ({ reference, layout }) => (
      <AgentIcon adapterId={reference.adapterId} size={layout === 'inline' ? 13 : 14} />
    ),
    renderPreview: ({ reference, onRemove, onUpdate }) => (
      <Suspense fallback={null}>
        <LazyTargetConfigFields
          reference={reference}
          onChange={(next) => onUpdate?.(next)}
          onRemove={onRemove}
        />
      </Suspense>
    ),
  },
  {
    kind: 'plugin',
    label: 'Plugin',
    order: 40,
    tone: 'info',
    sans: true,
    draggable: true,
    placeable: true,
    inlineBadge: 'Plugin',
    displayText: (reference) => reference.detail,
    previewHint: 'Explicitly grants the selected plugin tools for this turn or session.',
    renderIcon: ({ layout }) => (
      <PuzzlePiece
        size={layout === 'inline' ? 12 : 13}
        className="shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
    ),
    renderPreview: ({ reference, onRemove, onUpdate }) => (
      <PluginMentionConfigFields
        reference={reference}
        onChange={(next) => onUpdate?.(next)}
        onRemove={onRemove}
      />
    ),
  },
  {
    kind: 'recipe',
    label: 'Recipe',
    order: 41,
    tone: 'info',
    sans: true,
    draggable: true,
    placeable: true,
    inlineBadge: 'Recipe',
    displayText: (reference) => reference.detail,
    previewHint: 'Binds this session to the selected coordination recipe run.',
    renderIcon: ({ layout }) => (
      <CookingPot
        size={layout === 'inline' ? 12 : 13}
        className="shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
    ),
    renderPreview: ({ reference, onRemove }) => (
      <RecipeMentionConfigFields reference={reference} onRemove={onRemove} />
    ),
  },
];

for (const spec of BUILTIN_PRESENTATIONS) {
  promptReferenceExtensionPoint.contribute({
    id: `kind:${spec.kind}`,
    pluginId: 'dirijen',
    layer: 'builtin',
    priority: 0,
    order: spec.order ?? 100,
    spec,
  });
}

export function referenceFileLeaf(path: string): string {
  return folderName(path);
}

function rangeSuffixText(reference: Pick<PromptReference, 'range'>): string {
  if (reference.range === undefined) return '';
  return reference.range.start === reference.range.end
    ? `:${reference.range.start}`
    : `:${reference.range.start}-${reference.range.end}`;
}

function rangeSuffixLength(reference: Pick<PromptReference, 'range'>): number {
  return rangeSuffixText(reference).length;
}

export function defaultReferenceDisplayText(
  reference: Pick<PromptReference, 'path' | 'name' | 'range'>,
  cwd?: string,
): string {
  const relative = relativeReferencePath(reference.path, cwd) || reference.name;
  return `${relative}${rangeSuffixText(reference)}`;
}

export function referenceDisplayText(
  spec: PromptReferencePresentationSpec | undefined,
  reference: PromptReference,
  cwd?: string,
): string {
  return spec?.displayText?.(reference, cwd) ?? defaultReferenceDisplayText(reference, cwd);
}

export function referenceChipLabel(
  spec: PromptReferencePresentationSpec | undefined,
  reference: PromptReference,
): string {
  return spec?.chipLabel?.(reference) ?? reference.name;
}

export function referenceKindLabel(spec: PromptReferencePresentationSpec | undefined, kind: string): string {
  return spec?.label ?? formatIdentifierLabel(kind);
}

export function resolvePromptReferencePresentation(
  contributions: readonly PromptReferencePresentationContribution[],
): ReadonlyMap<string, ResolvedPromptReferencePresentation> {
  const map = new Map<string, ResolvedPromptReferencePresentation>();
  for (const contribution of contributions) {
    map.set(contribution.spec.kind, {
      contribution,
      spec: contribution.spec,
      isPlugin: contribution.layer !== 'builtin' && contribution.layer !== 'kernel',
    });
  }
  return map;
}

export function usePromptReferencePresentations(): ReadonlyMap<string, ResolvedPromptReferencePresentation> {
  const contributions = useExtensionContributions(promptReferenceExtensionPoint);
  return resolvePromptReferencePresentation(contributions);
}

export function renderPromptReferenceNode(
  presentation: ResolvedPromptReferencePresentation | undefined,
  node: ReactNode,
): ReactNode {
  if (presentation === undefined) return node;
  const rendered = renderWithPluginSdk(presentation.contribution.sdk, node);
  if (!presentation.isPlugin) return rendered;
  return (
    <PluginErrorBoundary
      pluginId={presentation.contribution.pluginId}
      resetKey={`${presentation.contribution.pluginId}:${presentation.spec.kind}`}
    >
      {rendered}
    </PluginErrorBoundary>
  );
}

export function renderReferenceIcon(
  presentation: ResolvedPromptReferencePresentation | undefined,
  ctx: PromptReferenceRenderContext,
): ReactNode {
  if (presentation?.spec.renderIcon !== undefined) {
    return renderPromptReferenceNode(presentation, presentation.spec.renderIcon(ctx));
  }
  return renderFileGlyph(
    { name: referenceFileLeaf(ctx.reference.path || ctx.reference.name) },
    ctx.layout === 'inline' ? 12 : 13,
    'shrink-0 text-muted-foreground',
  );
}

export function GenericPromptReferencePreview({
  reference,
  presentation,
  cwd,
}: {
  readonly reference: PromptReference;
  readonly presentation?: ResolvedPromptReferencePresentation | undefined;
  readonly cwd?: string | undefined;
}): ReactNode {
  const spec = presentation?.spec;
  const displayText = referenceDisplayText(spec, reference, cwd);
  const lineCount =
    reference.range !== undefined
      ? reference.range.end - reference.range.start + 1
      : reference.snippet !== undefined
        ? splitRawLines(reference.snippet).length
        : 0;
  return (
    <div className="space-y-2.5">
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="secondary" size="sm" className="shrink-0 text-ui-xs">
            {referenceKindLabel(spec, reference.kind)}
          </Badge>
          {lineCount > 1 ? <span className="type-identifier text-muted-foreground">{lineCount}L</span> : null}
          {reference.context !== undefined && reference.context !== '' ? (
            <span className="truncate type-identifier text-muted-foreground">{reference.context}</span>
          ) : null}
        </div>
        <div className="truncate type-identifier text-foreground" title={reference.detail}>
          {displayText}
        </div>
      </div>
      {reference.snippet !== undefined && reference.snippet !== '' ? (
        <pre className="max-h-56 overflow-auto rounded-md border border-border bg-code p-2.5 type-code text-foreground">
          {reference.snippet}
        </pre>
      ) : spec?.previewHint !== undefined ? (
        <div className="text-ui-xs text-muted-foreground">{spec.previewHint}</div>
      ) : null}
    </div>
  );
}

/** Adapt a persisted message reference back into the shared presentation model. */
export function promptReferenceFromMessageReference(ref: MessagePromptReference): PromptReference {
  return {
    id: ref.id,
    kind: ref.kind,
    name: ref.name,
    detail: ref.detail,
    token: ref.token ?? (ref.name.trim() === '' ? '' : `@${ref.name.trim()}`),
    path: ref.relPath ?? ref.path,
    serialized: ref.detail,
    ...(ref.range !== undefined ? { range: ref.range } : {}),
    ...(ref.context !== undefined ? { context: ref.context } : {}),
    ...(ref.snippet !== undefined ? { snippet: ref.snippet } : {}),
    ...(ref.data !== undefined ? { data: ref.data } : {}),
  };
}
