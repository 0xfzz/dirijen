import type { Block } from '../../shared/api.ts';
import { AttentionInline } from '../thread/attention-inline.tsx';

type AttentionBlock = Extract<Block, { type: 'attention' }>;

/**
 * The transcript's `attention` block delegates to the inline card. Keeping this
 * indirection means W4 can replace `attention-inline.tsx` without touching the
 * block dispatcher.
 */
export function AttentionBlockView({ block }: { block: AttentionBlock }) {
  return <AttentionInline block={block} />;
}
