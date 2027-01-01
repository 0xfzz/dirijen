// biome-ignore-all lint/a11y/noNoninteractiveTabindex: scrollable code blocks are keyboard reachable

import type { Block } from '@dirijen/web-sdk';
import { COMPACTION_RECOVERY_MAX_TOKENS, describeError } from '@dirijen/web-sdk/client';
import { Button, LiveAppear, Separator } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { useState } from 'react';
import { useOptionalApp } from '../hooks/app-context.tsx';
import { formatTokens } from '../lib/context-usage.ts';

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
  live = false,
  appearKey,
}: {
  block: CompactionBlock;
  sessionId?: string | undefined;
  live?: boolean | undefined;
  appearKey?: string | undefined;
}) {
  const app = useOptionalApp();
  const [recovered, setRecovered] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const parts: string[] = [];
  if (block.tokensBefore !== undefined) parts.push(`${formatTokens(block.tokensBefore)} before`);
  if (block.tokensAfter !== undefined) parts.push(`${formatTokens(block.tokensAfter)} after`);

  const recover = async (): Promise<void> => {
    if (app === null || sessionId === undefined) return;
    setBusy(true);
    try {
      const view = await app.client.view(sessionId, {
        view: 'brief',
        maxTokens: COMPACTION_RECOVERY_MAX_TOKENS,
      });
      setRecovered(view.markdown);
    } catch (error) {
      setRecovered(describeError(error, 'Could not recover details'));
    } finally {
      setBusy(false);
    }
  };

  const resolvedAppearKey = appearKey ?? `${sessionId ?? ''}:compaction:${block.tokensBefore ?? ''}`;
  return (
    <LiveAppear live={live} appearKey={resolvedAppearKey} className="min-w-0">
      <div
        data-block="compaction"
        data-status={block.status}
        className={cn(
          'space-y-1.5 py-1',
          block.status === 'failed' ? 'text-destructive' : 'text-muted-foreground',
        )}
      >
        <div className="flex flex-wrap items-center gap-3">
          <Separator className="flex-1" />
          <span className="text-ui-xs">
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
              className="h-6 shrink-0 px-1.5 text-ui-xs"
            >
              {busy ? 'Recovering…' : 'Recover original details'}
            </Button>
          ) : null}
          <Separator className="flex-1" />
        </div>
        {recovered !== null ? (
          <pre
            role="alert"
            tabIndex={0}
            data-no-swipe="true"
            className="max-h-64 overflow-auto overscroll-contain rounded-lg border border-border bg-muted/40 p-2 type-caption whitespace-pre-wrap text-foreground wrap-anywhere"
          >
            {recovered}
          </pre>
        ) : null}
      </div>
    </LiveAppear>
  );
}
