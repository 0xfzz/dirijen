/**
 * Phone view of a settled run of tool calls: its steps as full-width rows with
 * no group summary. Loaded only on touch and compact viewports.
 */

import type { Block } from '@dirijen/web-sdk';
import { defineSurface } from '@dirijen/web-sdk/ui';
import { BlockView } from '../../transcript/block-view.tsx';
import type { DiffBlock } from '../transcript-segments.ts';

export default defineSurface('transcript.toolStepGroup', ToolStepGroup);

function ToolStepGroup({
  blocks,
  diffsByToolId,
  startedAt,
  sessionId,
  live,
  autoOpenFailed,
  appearKeyPrefix,
}: {
  readonly blocks: readonly Block[];
  readonly diffsByToolId: ReadonlyMap<string, readonly DiffBlock[]>;
  readonly startedAt: number | undefined;
  readonly sessionId: string | undefined;
  readonly live: boolean | undefined;
  readonly autoOpenFailed: boolean | undefined;
  readonly appearKeyPrefix?: string | undefined;
}) {
  return (
    <div className="min-w-0" data-block="activity_group_steps">
      {blocks.map((block, index) => (
        <BlockView
          // biome-ignore lint/suspicious/noArrayIndexKey: positional block identity, as in the expanded list
          key={index}
          block={block}
          linkedDiffs={block.type === 'tool_call' ? diffsByToolId.get(block.id) : undefined}
          startedAt={startedAt}
          sessionId={sessionId}
          live={live}
          autoOpenFailed={autoOpenFailed}
          appearKey={appearKeyPrefix !== undefined ? `${appearKeyPrefix}:blk:${index}` : undefined}
        />
      ))}
    </div>
  );
}
