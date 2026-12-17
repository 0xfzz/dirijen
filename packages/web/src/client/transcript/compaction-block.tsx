import type { Block } from '@dirijen/web-sdk';
import { Button, Separator } from '@dirijen/web-sdk/ui';
import { useState } from 'react';
import { useOptionalApp } from '../hooks/app-context.tsx';
import { usageNumber } from './status.ts';

type CompactionBlock = Extract<Block, { type: 'compaction' }>;

const WORD: Record<CompactionBlock['status'], string> = {
  started: 'Compacting context',
  completed: 'Context compacted',
  failed: 'Compaction failed',
};

/** A context compaction: a quiet divider, not a message. */
export function CompactionBlockView({
  block,
  sessionId,
}: {
  block: CompactionBlock;
  sessionId?: string | undefined;
}) {
  const app = useOptionalApp();
  const [recovered, setRecovered] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const parts: string[] = [];
  if (block.tokensBefore !== undefined) parts.push(`${usageNumber(block.tokensBefore)} before`);
  if (block.tokensAfter !== undefined) parts.push(`${usageNumber(block.tokensAfter)} after`);

  const recover = async (): Promise<void> => {
    if (app === null || sessionId === undefined) return;
    setBusy(true);
    try {
      const view = await app.client.view(sessionId, { view: 'brief', maxTokens: 700 });
      setRecovered(view.markdown);
    } catch (error) {
      setRecovered(error instanceof Error ? error.message : 'Could not recover details');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-block="compaction" className="space-y-1.5 py-1 text-muted-foreground">
      <div className="flex items-center gap-2">
        <Separator className="flex-1" />
        <span className="shrink-0 text-ui-2xs">
          {WORD[block.status]}
          {parts.length > 0 ? ` · ${parts.join(' · ')}` : ''}
        </span>
        {block.status === 'completed' && sessionId !== undefined && app !== null ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={() => void recover()}
            className="h-6 shrink-0 px-1.5 text-ui-2xs"
          >
            {busy ? 'Recovering…' : 'Recover original details'}
          </Button>
        ) : null}
        <Separator className="flex-1" />
      </div>
      {recovered !== null ? (
        <pre className="max-h-64 overflow-auto rounded-lg border border-border/60 bg-muted/40 p-2 font-mono text-ui-2xs whitespace-pre-wrap text-foreground">
          {recovered}
        </pre>
      ) : null}
    </div>
  );
}
