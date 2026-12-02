import { Separator } from '@/components/ui/separator.tsx';
import type { Block } from '../../shared/api.ts';
import { usageNumber } from './status.ts';

type CompactionBlock = Extract<Block, { type: 'compaction' }>;

const WORD: Record<CompactionBlock['status'], string> = {
  started: 'Compacting context',
  completed: 'Context compacted',
  failed: 'Compaction failed',
};

/** A context compaction: a quiet divider, not a message. */
export function CompactionBlockView({ block }: { block: CompactionBlock }) {
  const parts: string[] = [];
  if (block.tokensBefore !== undefined) parts.push(`${usageNumber(block.tokensBefore)} before`);
  if (block.tokensAfter !== undefined) parts.push(`${usageNumber(block.tokensAfter)} after`);
  return (
    <div data-block="compaction" className="flex items-center gap-2 py-1 text-muted-foreground">
      <Separator className="flex-1" />
      <span className="shrink-0 text-ui-2xs">
        {WORD[block.status]}
        {parts.length > 0 ? ` · ${parts.join(' · ')}` : ''}
      </span>
      <Separator className="flex-1" />
    </div>
  );
}
