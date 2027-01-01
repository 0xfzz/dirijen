import type { ToolFileChange } from '@dirijen/web-sdk';
import { Badge } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { useMemo } from 'react';
import { DiffStats, FileChangeSurface } from '../code-highlight.tsx';
import { resolveFileChangeDescriptor } from '../file-change-descriptors.ts';
import { fileChangeEntryFromToolChange } from '../file-change-parser.ts';

export function FileChangeBody({
  changes,
  namedByCard = false,
}: {
  changes: readonly ToolFileChange[];
  /** The surrounding card's header already shows the file, so one diff needs no name of its own. */
  namedByCard?: boolean;
}) {
  const items = useMemo(
    () =>
      changes.map((change, seq) => ({
        change,
        descriptor: resolveFileChangeDescriptor(change.change),
        entry: fileChangeEntryFromToolChange(change),
        key: `${change.change}-${change.path}-${seq}`,
      })),
    [changes],
  );
  if (items.length === 0) return null;
  return (
    <div className="min-w-0 space-y-2.5" data-block="tool-body-file-change">
      {items.map(({ change, descriptor, entry, key }) => {
        const ChangeIcon = descriptor.icon;
        return entry !== undefined ? (
          <FileChangeSurface key={key} entry={entry} showHeader={!namedByCard || items.length > 1} />
        ) : (
          <div
            key={key}
            className="flex min-w-0 items-center gap-2 rounded-md border border-border-subtle bg-muted/20 px-2.5 py-1.5"
          >
            <ChangeIcon size={13} className={cn('shrink-0', descriptor.iconClass)} aria-hidden />
            <span className="min-w-0 flex-1 truncate type-identifier text-ui-sm" title={change.path}>
              {change.previousPath !== undefined ? `${change.previousPath} → ${change.path}` : change.path}
            </span>
            <DiffStats added={change.addedLines ?? 0} removed={change.removedLines ?? 0} />
            <Badge variant="outline" size="sm" className="shrink-0">
              {change.change}
            </Badge>
          </div>
        );
      })}
    </div>
  );
}
