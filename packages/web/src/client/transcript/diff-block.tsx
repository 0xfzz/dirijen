import type { Block } from '@dirijen/web-sdk';
import { languageFromPath } from '@dirijen/web-sdk';
import { Badge, Collapsible, CollapsibleContent, CollapsibleTrigger, CopyButton } from '@dirijen/web-sdk/ui';
import { CaretRight, FileMinus, FilePlus, FileText, PencilSimple } from '@phosphor-icons/react';
import { useMemo } from 'react';
import { DiffLinesView, DiffStats } from './code-highlight.tsx';
import { parseUnifiedDiff } from './file-change-parser.ts';

type DiffBlock = Extract<Block, { type: 'diff' }>;

const CHANGE_LABEL: Record<NonNullable<DiffBlock['change']>, string> = {
  create: 'added',
  edit: 'edited',
  delete: 'deleted',
  move: 'moved',
};

const CHANGE_BADGE_VARIANT: Record<
  NonNullable<DiffBlock['change']>,
  'success-subtle' | 'destructive-subtle' | 'info-subtle' | 'outline'
> = {
  create: 'success-subtle',
  edit: 'info-subtle',
  delete: 'destructive-subtle',
  move: 'outline',
};

function ChangeIcon({ change }: { change: DiffBlock['change'] }) {
  switch (change) {
    case 'create':
      return <FilePlus size={14} className="shrink-0 text-positive" aria-hidden="true" />;
    case 'delete':
      return <FileMinus size={14} className="shrink-0 text-destructive" aria-hidden="true" />;
    case 'edit':
    case 'move':
      return <PencilSimple size={14} className="shrink-0 text-info" aria-hidden="true" />;
    default:
      return <FileText size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />;
  }
}

/** A file change rendered with syntax-colored unified diff lines and change stats. */
export function DiffBlockView({ block }: { block: DiffBlock }) {
  const change = block.change;
  const unified = block.unified ?? '';
  const hasBody = unified !== '';
  const language = useMemo(() => languageFromPath(block.path), [block.path]);
  const parsedLines = useMemo(() => (hasBody ? parseUnifiedDiff(unified) : []), [hasBody, unified]);
  const stats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const line of parsedLines) {
      if (line.kind === 'add') added += 1;
      else if (line.kind === 'remove') removed += 1;
    }
    return { added, removed };
  }, [parsedLines]);

  return (
    <Collapsible data-block="diff" className="overflow-hidden rounded-xl border border-border bg-card">
      <CollapsibleTrigger
        disabled={!hasBody}
        className="group/trig flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent/50 touch-or-compact:min-h-11 focus-visible:ring-inset"
      >
        <ChangeIcon change={change} />
        <span className="min-w-0 flex-1 truncate font-mono text-ui-sm" title={block.path}>
          {block.path}
        </span>
        <DiffStats added={stats.added} removed={stats.removed} />
        <Badge
          variant={change === undefined ? 'outline' : CHANGE_BADGE_VARIANT[change]}
          size="sm"
          className="shrink-0"
        >
          {change === undefined ? 'changed' : CHANGE_LABEL[change]}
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
        <CollapsibleContent className="border-t border-border/60">
          <div className="flex items-center justify-between gap-2 border-b border-border/40 bg-muted/25 px-2.5 py-1">
            <span className="font-mono text-ui-2xs text-muted-foreground">{language}</span>
            <CopyButton
              text={unified}
              label="Copy diff"
              className="border border-border bg-card shadow-elev-1"
            />
          </div>
          <div className="p-2.5">
            <DiffLinesView lines={parsedLines} language={language} />
          </div>
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  );
}
