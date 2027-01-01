import type { Block } from '@dirijen/web-sdk';
import { languageFromPath } from '@dirijen/web-sdk';
import {
  AnimatedCollapsibleContent,
  Badge,
  CollapsibleTrigger,
  CopyButton,
  LiveAppear,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight } from '@phosphor-icons/react';
import { useMemo } from 'react';
import { parseUnifiedDiff, summarizeDiffLines } from './change-extractors/diff-lines.ts';
import { DiffLinesView, DiffStats } from './code-highlight.tsx';
import { resolveFileChangeDescriptor } from './file-change-descriptors.ts';
import { TranscriptBlockCollapsible } from './transcript-block-card.tsx';

type DiffBlock = Extract<Block, { type: 'diff' }>;

/** A file change rendered with syntax-colored unified diff lines and change stats. */
export function DiffBlockView({
  block,
  sessionId,
  live = false,
  appearKey,
}: {
  block: DiffBlock;
  sessionId?: string | undefined;
  live?: boolean | undefined;
  appearKey?: string | undefined;
}) {
  const changeSpec = resolveFileChangeDescriptor(block.change);
  const ChangeIcon = changeSpec.icon;
  const unified = block.unified ?? '';
  const hasBody = unified !== '';
  const language = useMemo(() => languageFromPath(block.path), [block.path]);
  const parsedLines = useMemo(() => (hasBody ? parseUnifiedDiff(unified) : []), [hasBody, unified]);
  const stats = useMemo(() => {
    const summary = summarizeDiffLines(parsedLines);
    return { added: summary.addedLines, removed: summary.removedLines };
  }, [parsedLines]);
  const resolvedAppearKey = appearKey ?? `${sessionId ?? ''}:diff:${block.toolId ?? ''}:${block.path}`;

  return (
    <LiveAppear live={live} appearKey={resolvedAppearKey} className="min-w-0">
      <TranscriptBlockCollapsible data-block="diff">
        <CollapsibleTrigger
          disabled={!hasBody}
          className="group/trig flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent/50 touch-or-compact:min-h-11 focus-visible:ring-inset"
        >
          <ChangeIcon size={14} className={cn('shrink-0', changeSpec.iconClass)} aria-hidden />
          <span className="min-w-0 flex-1 truncate type-identifier text-ui-sm" title={block.path}>
            {block.path}
          </span>
          <DiffStats added={stats.added} removed={stats.removed} />
          <Badge variant={changeSpec.badgeVariant} size="sm" className="shrink-0">
            {changeSpec.label}
          </Badge>
          {hasBody ? (
            <CaretRight
              size={13}
              className="shrink-0 text-muted-foreground opacity-60 transition-transform group-data-[state=open]/trig:rotate-90 touch-or-compact:opacity-60"
              aria-hidden="true"
            />
          ) : null}
        </CollapsibleTrigger>
        {hasBody ? (
          <AnimatedCollapsibleContent>
            <div className="border-t border-border">
              <div className="flex items-center justify-between gap-2 border-b border-border-subtle bg-muted/25 px-2.5 py-1">
                <span className="type-identifier text-muted-foreground">{language}</span>
                <CopyButton text={unified} label="Copy diff" />
              </div>
              <div className="p-2.5">
                <DiffLinesView lines={parsedLines} language={language} />
              </div>
            </div>
          </AnimatedCollapsibleContent>
        ) : null}
      </TranscriptBlockCollapsible>
    </LiveAppear>
  );
}
